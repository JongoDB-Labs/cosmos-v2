#!/usr/bin/env node
/**
 * Guard for .gitlab-ci.yml: fails when a check is dropped, skipped, made optional or unpinned.
 *
 * GitHub requires named checks. GitLab only asks for a green pipeline, so a green pipeline has to mean that every
 * check ran. `required-checks` needs each of them by name; this script keeps that list, and the jobs on it, honest.
 * One edit can still remove both, so changes to this file and to .gitlab-ci.yml need a person's eye.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseDocument, visit } from "yaml";

export const REQUIRED = [
  "secrets", "check", "api-breaking", "build", "build-alt-product", "e2e-1", "e2e-2", "e2e-interaction", "mr-identity",
  "deps-scan", "image-build", "image-scan", "semgrep", "iac", "config-assertions",
];
const LAST = "required-checks";
const MAY_FAIL = ["e2e-interaction"];
const MAY_SIGN_IN = [".e2e", "e2e-1", "e2e-2", "e2e-interaction"];
// On a push to main only these run: everything else already passed on the merge request, or on GitHub.
const ON_MAIN_TOO = ["secrets", "mr-identity"];
const MR_ONLY = [{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }];
const CAN_SKIP = ["rules", "when", "only", "except", "allow_failure", "start_in", "trigger", "parallel"];
const NOT_JOBS = ["workflow", "stages", "default", "variables"];
const target = (b) => ({ if: `$CI_PIPELINE_SOURCE == "merge_request_event" && $CI_MERGE_REQUEST_TARGET_BRANCH_NAME == "${b}"` });
const WORKFLOW = {
  auto_cancel: { on_new_commit: "interruptible" },
  rules: [
    target("main"),
    target("ci/gitlab"), // only until the switch; then remove it here and in .gitlab-ci.yml
    // A later merge must not cancel this run: it is the only one that scans these commits' messages.
    { if: '$CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == "main"', auto_cancel: { on_new_commit: "none" } },
  ],
};
const PINNED = /@sha256:[0-9a-f]{64}$/;
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Every problem found in the text of a .gitlab-ci.yml; empty when it is fine. */
export function problems(text) {
  const out = [];
  const doc = parseDocument(text);
  if (doc.errors.length) return [`not valid YAML: ${doc.errors[0].message.split("\n")[0]}`];
  // Both can bring in a setting this script wouldn't see.
  visit(doc, {
    Node(_, node) {
      if (node.tag?.startsWith("!")) out.push(`uses the tag ${node.tag}`);
    },
    Pair(_, pair) {
      if (pair.key?.value === "<<") out.push("uses a << merge key");
      // Ruby can read :when as when.
      if (String(pair.key?.value).startsWith(":")) out.push(`uses the key ${pair.key.value}`);
    },
  });
  const ci = doc.toJS() ?? {};
  if ("include" in ci) out.push("has an include:");
  if (!isDeepStrictEqual(ci.workflow, WORKFLOW)) out.push("workflow: is not the expected one");

  /** The job and everything it extends. */
  const chain = (name, seen = new Set()) => {
    if (seen.has(name)) return [];
    seen.add(name);
    const job = ci[name];
    if (job === null || typeof job !== "object") return [];
    return [[name, job], ...list(job.extends).flatMap((p) => chain(p, seen))];
  };
  // A job's own value wins over what it extends; of several extended jobs the last wins.
  const setting = (name, key) => {
    const job = ci[name] ?? {};
    if (key in job) return job[key];
    for (const p of [...list(job.extends)].reverse()) {
      const v = setting(p, key);
      if (v !== undefined) return v;
    }
    return undefined;
  };

  for (const key of CAN_SKIP) if (key in (ci.default ?? {})) out.push(`default: has ${key}`);
  for (const name of [...REQUIRED, LAST]) {
    if (!ci[name]) { out.push(`${name} is missing`); continue; }
    for (const [from, job] of chain(name)) {
      for (const key of CAN_SKIP) {
        if (key === "rules") continue; // compared as a whole below
        if (!(key in job) || (key === "allow_failure" && from === name && MAY_FAIL.includes(name))) continue;
        out.push(`${name} has ${key}${from === name ? "" : ` (from ${from})`}`);
      }
      for (const p of list(job.extends)) if (!ci[p]) out.push(`${name} extends ${p}, which doesn't exist`);
    }
    if (!isDeepStrictEqual(setting(name, "rules"), ON_MAIN_TOO.includes(name) ? undefined : MR_ONLY)) out.push(`${name} doesn't have the expected rules`);
    if (!list(setting(name, "script")).length) out.push(`${name} has no script`);
    if (name !== LAST && name !== "secrets" && !list(setting(name, "needs")).includes("secrets")) out.push(`${name} doesn't need secrets`);
  }
  const needs = list(ci[LAST]?.needs);
  // An entry written as { job, optional } is never equal to a plain name, so optional can't hide here.
  if (!isDeepStrictEqual([...needs].map(String).sort(), [...REQUIRED].sort())) out.push(`the list in ${LAST} is not exactly the required checks`);

  const images = [];
  const at = (where, v) => {
    if (v.image != null) images.push([where, v.image.name ?? v.image]);
    for (const s of list(v.services)) images.push([where, s.name ?? s]);
  };
  at("the top level", ci);
  for (const [name, job] of Object.entries(ci)) {
    if (job === null || typeof job !== "object") continue;
    // Anywhere in the job or what it extends, so that an export in a script counts too.
    if (JSON.stringify([job, chain(name)]).includes("E2E_TEST_AUTH") && !MAY_SIGN_IN.includes(name)) out.push(`${name} sets E2E_TEST_AUTH`);
    if (Array.isArray(job)) continue;
    at(name, job);
    const vars = name === "variables" ? job : (job.variables ?? {});
    for (const v of ["CI_DEBUG_TRACE", "CI_DEBUG_SERVICES"]) if (v in vars) out.push(`${name} sets ${v}, which can print secrets`);
    if (!NOT_JOBS.includes(name) && !name.startsWith(".") && setting(name, "image") === undefined) out.push(`${name} has no image`);
  }
  for (const [where, image] of images) if (!PINNED.test(image)) out.push(`${where} uses an image not pinned by digest: ${image}`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = problems(readFileSync(".gitlab-ci.yml", "utf8"));
  for (const p of found) console.error(`FAIL: .gitlab-ci.yml: ${p}`);
  if (found.length) process.exit(1);
  console.log(`PASS: .gitlab-ci.yml runs all ${REQUIRED.length} required checks`);
}
