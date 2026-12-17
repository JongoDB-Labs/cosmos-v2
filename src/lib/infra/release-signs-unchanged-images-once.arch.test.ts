// An image that did not change is not signed again.
//
// The postgres and proxy images come out byte-identical release after release,
// so signing them every time stacked one more signature on the same digest. By
// 2026-12-17 the postgres digest carried about 850. `cosign verify` downloads
// every one of them, and stops after three minutes: 17 of 26 releases went red
// at the signature gate, on an image that was signed 850 times over. The gate
// threw cosign's output away, so the log never said why.
//
// These tests run the two real scripts out of release.yml against a fake
// registry, because the mistakes that matter here are shell mistakes: an exit
// status read from the wrong command would make an unsigned image look signed.
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

type Step = { name?: string; env?: Record<string, string>; run?: string };
const steps = (
  parse(readFileSync(".github/workflows/release.yml", "utf8")) as {
    jobs: { merge: { steps: Step[] } };
  }
).jobs.merge.steps;
const step = (name: string) => {
  const found = steps.find((s) => s.name === name);
  if (!found?.run) throw new Error(`release.yml has no "${name}" step with a script`);
  return found;
};
const SIGN = step("cosign sign (keyless — always)");
const GATE = step("Verify signatures landed (gate)");

const IMAGES = {
  IMAGE: "ghcr.io/acme/app",
  MIGRATE_IMAGE: "ghcr.io/acme/migrate",
  POSTGRES_IMAGE: "ghcr.io/acme/postgres",
  PROXY_IMAGE: "ghcr.io/acme/proxy",
};
const APP = `${IMAGES.IMAGE}@sha256:app`;
const MIGRATE = `${IMAGES.MIGRATE_IMAGE}@sha256:migrate`;
const POSTGRES = `${IMAGES.POSTGRES_IMAGE}@sha256:postgres`;
const PROXY = `${IMAGES.PROXY_IMAGE}@sha256:proxy`;
const ALL = [APP, MIGRATE, POSTGRES, PROXY];

// `signed` holds one signed ref per line. `verify` looks a ref up there and
// `sign` adds it, unless the ref is listed in `lost` (cosign reports success,
// nothing lands) or `refused` (cosign fails). With `timeout` set, every `verify`
// fails, whatever is signed.
const COSIGN = `#!/bin/bash
echo "cosign $*" >> "$FAKE/calls"
ref="\${@: -1}"
if [ "$1" = verify ]; then
  [ -e "$FAKE/timeout" ] && { echo "Error: context deadline exceeded" >&2; exit 1; }
  if grep -qxF "$ref" "$FAKE/signed"; then echo '[{"critical":{}}]'; exit 0; fi
  for i in $(seq 1 30); do echo "detail $i" >&2; done
  echo "Error: no signatures found for $ref" >&2
  exit 1
fi
grep -qxF "$ref" "$FAKE/refused" && { echo "Error: signing refused" >&2; exit 1; }
grep -qxF "$ref" "$FAKE/lost" || echo "$ref" >> "$FAKE/signed"
`;
// imagetools inspect <image>:<version> --format …  ->  sha256:<last path part>
const DOCKER = `#!/bin/bash
echo "docker $*" >> "$FAKE/calls"
[ -e "$FAKE/registry-down" ] && { echo "registry is down" >&2; exit 1; }
name="\${4##*/}"; echo "sha256:\${name%%:*}"
`;

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type World = {
  signed?: string[];
  lost?: string[];
  refused?: string[];
  registryDown?: boolean;
  timeout?: boolean;
};
function run(target: Step, world: World = {}) {
  dir = mkdtempSync(join(tmpdir(), "release-sign-"));
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const lines = (refs: string[] = []) => refs.map((r) => `${r}\n`).join("");
  put("cosign", COSIGN);
  put("docker", DOCKER);
  put("sleep", "#!/bin/bash\n"); // the gate's real waits add up to 30 seconds
  for (const bin of ["cosign", "docker", "sleep"]) chmodSync(join(dir, bin), 0o755);
  put("signed", lines(world.signed));
  put("lost", lines(world.lost));
  put("refused", lines(world.refused));
  if (world.registryDown) put("registry-down", "");
  if (world.timeout) put("timeout", "");

  // How GitHub runs a `run:` step that names no `shell:`: no pipefail.
  const r = spawnSync("bash", ["-e", "-c", target.run ?? ""], {
    env: {
      ...process.env,
      ...IMAGES,
      PATH: `${dir}:${process.env.PATH}`,
      FAKE: dir,
      REPO: "acme/cosmos",
      VERSION: "9.9.9",
      RUNTIME_DIGEST: "sha256:app",
      MIGRATE_DIGEST: "sha256:migrate",
      POSTGRES_DIGEST: "sha256:postgres",
      PROXY_DIGEST: "sha256:proxy",
    },
    encoding: "utf8",
  });
  const calls = existsSync(join(dir, "calls"))
    ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n")
    : [];
  return {
    status: r.status,
    log: r.stdout + r.stderr,
    calls,
    signs: calls.filter((c) => c.startsWith("cosign sign ")),
    verifies: calls.filter((c) => c.startsWith("cosign verify ")),
  };
}
const sign = (ref: string) => `cosign sign --yes ${ref}`;
const verify = (ref: string) =>
  "cosign verify --certificate-identity-regexp ^https://github.com/acme/cosmos/ " +
  `--certificate-oidc-issuer https://token.actions.githubusercontent.com ${ref}`;

describe("the signing step", () => {
  it("gets every value it uses from the workflow", () => {
    // The runs below supply these themselves, so a missing one would go unseen.
    const digest = (name: string) => `\${{ steps.manifest.outputs.${name}_digest }}`;
    expect(SIGN.env).toMatchObject({
      REPO: "${{ github.repository }}",
      RUNTIME_DIGEST: digest("runtime"),
      MIGRATE_DIGEST: digest("migrate"),
      POSTGRES_DIGEST: digest("postgres"),
      PROXY_DIGEST: digest("proxy"),
    });
  });

  it("does not sign postgres or proxy again when they are already signed", () => {
    const r = run(SIGN, { signed: [POSTGRES, PROXY] });
    expect(r.status, r.log).toBe(0);
    expect(r.signs).toEqual([sign(APP), sign(MIGRATE)]);
    expect(r.verifies).toEqual([verify(POSTGRES), verify(PROXY)]);
    expect(r.log).toContain(`already signed: ${POSTGRES}`);
  });

  it("signs all four once when none is signed, and prints why", () => {
    const r = run(SIGN);
    expect(r.status, r.log).toBe(0);
    expect(r.signs).toEqual(ALL.map(sign));
    expect(r.log).toContain(`no signatures found for ${POSTGRES}`);
    expect(r.log).not.toContain("already signed");
  });

  it("signs once more when the check itself fails, and says so", () => {
    const r = run(SIGN, { signed: ALL, timeout: true });
    expect(r.status, r.log).toBe(0);
    expect(r.signs).toEqual(ALL.map(sign));
    expect(r.log).toMatch(/could not verify a signature: \S+postgres@sha256:postgres \(\d+s\)/);
    expect(r.log).toContain("context deadline exceeded");
  });

  it("signs app and migrate even when they are already signed", () => {
    const r = run(SIGN, { signed: ALL });
    expect(r.signs).toEqual([sign(APP), sign(MIGRATE)]);
  });

  it.each(ALL)("fails when signing %s fails", (ref) => {
    expect(run(SIGN, { refused: [ref] }).status).not.toBe(0);
  });
});

describe("the signature gate", () => {
  it("passes without signing when every image is signed", () => {
    const r = run(GATE, { signed: ALL });
    expect(r.status, r.log).toBe(0);
    expect(r.signs).toEqual([]);
    expect(r.verifies).toEqual(ALL.map(verify));
  });

  it.each(ALL)("signs %s again when its signature is missing, then passes", (ref) => {
    const r = run(GATE, { signed: ALL.filter((i) => i !== ref) });
    expect(r.status, r.log).toBe(0);
    expect(r.signs).toEqual([sign(ref)]);
  });

  it.each(ALL)("fails after three tries when %s cannot be verified, and prints why", (ref) => {
    const r = run(GATE, { signed: ALL.filter((i) => i !== ref), lost: [ref] });
    expect(r.status).not.toBe(0);
    expect(r.verifies.filter((c) => c === verify(ref))).toHaveLength(3);
    expect(r.log).toContain(`no signatures found for ${ref}`);
    // Only the end of a long error, not all of it: 31 lines, the last 20 kept.
    expect(r.log).toContain("detail 12\n");
    expect(r.log).not.toContain("detail 11\n");
  });

  it("stops before cosign when the digest cannot be read", () => {
    const r = run(GATE, { registryDown: true });
    expect(r.status).not.toBe(0);
    expect(r.calls.filter((c) => c.startsWith("cosign"))).toEqual([]);
  });
});

describe("the postgres image", () => {
  it("keeps the label that gave it a digest without the old signatures", () => {
    // Without this line the build produces sha256:ea10e3b9… again, with its 850.
    expect(readFileSync("compose/postgres/Dockerfile", "utf8")).toMatch(
      /^LABEL dev\.cosmos\.signature-list="2"$/m,
    );
  });
});
