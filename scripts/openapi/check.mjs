// scripts/openapi/check.mjs  (npm run check:openapi)
//
// CI gate for the contract pipeline:
//   1. regenerate contracts.generated.ts + openapi/cosmos-v1.json and fail if
//      either differs from what is committed (a stale spec documents an API
//      that isn't the one running);
//   2. with OPENAPI_BASE set (a git ref: CI passes the PR base), fail if
//      openapi/internal-routes.txt GREW. It is a ratchet; see routes.mjs.
//      With OPENAPI_BASE_REQUIRED=1 (GitLab), a base that can't be read fails.
// The structural rules (every operation covered, contracts pure, spec lint)
// are vitest specs: src/lib/openapi/coverage.arch.test.ts and
// __tests__/spec-lint.test.ts. Breaking changes are oasdiff's job, in CI.
import { execFileSync } from "node:child_process";
import { INTERNAL_ROUTES_FILE, readInternalRoutes } from "./routes.mjs";

const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });

run("node", ["scripts/openapi/collect.mjs"]);
run("npx", ["tsx", "scripts/openapi/build.mts"]);

try {
  run("git", ["diff", "--exit-code", "--stat", "--", "openapi/cosmos-v1.json", "src/lib/openapi/contracts.generated.ts", "src/lib/openapi/schemas/enums.generated.ts"]);
} catch {
  console.error("\ncheck:openapi: the committed spec is stale. Run `npm run openapi` and commit the result.");
  process.exit(1);
}

const base = process.env.OPENAPI_BASE;
if (base) {
  let before = null;
  try {
    const text = execFileSync("git", ["show", `${base}:${INTERNAL_ROUTES_FILE}`], { encoding: "utf8" });
    before = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).length;
  } catch {
    if (process.env.OPENAPI_BASE_REQUIRED === "1") {
      console.error(`\ncheck:openapi: can't read ${INTERNAL_ROUTES_FILE} on ${base}, so there is nothing to compare with.`);
      process.exit(1);
    }
    console.log(`check:openapi: no ${INTERNAL_ROUTES_FILE} on ${base} yet; ratchet starts here.`);
  }
  const now = readInternalRoutes().length;
  if (before !== null && now > before) {
    console.error(
      `\ncheck:openapi: ${INTERNAL_ROUTES_FILE} grew from ${before} to ${now} line(s).\n` +
      "A new v1 route needs a route.contract.ts (stability \"internal\" keeps it out of the public spec)\n" +
      "instead of a line on the list. See scripts/openapi/routes.mjs.",
    );
    process.exit(1);
  }
  if (before !== null) console.log(`check:openapi: internal-routes ${before} -> ${now}.`);
}
console.log("check:openapi: OK");
