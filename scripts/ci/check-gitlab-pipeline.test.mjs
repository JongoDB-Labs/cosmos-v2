// The guard must catch every way a check could quietly stop protecting us. Each case breaks the real file.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { problems, REQUIRED } from "./check-gitlab-pipeline.mjs";

const good = readFileSync(".gitlab-ci.yml", "utf8");
/** The real file with one edit. The edit must apply, or the case would prove nothing. */
const edit = (from, to) => {
  expect(good.split(from).length, `"${from}" is in the file`).toBeGreaterThan(1);
  return good.replace(from, to);
};
/** The real file with another rules line for one job. */
const rules = (job, line) => edit(`\n${job}:\n  rules: [{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }]\n`, `\n${job}:\n${line}`);
const inJob = (job, line) => edit(`\n${job}:\n`, `\n${job}:\n  ${line}\n`);

describe("the pipeline guard", () => {
  it("accepts the real file", () => expect(problems(good)).toEqual([]));

  it.each(REQUIRED)("notices that %s is gone", (job) => {
    expect(problems(edit(`\n${job}:\n`, `\n${job}-old:\n`))).toContain(`${job} is missing`);
  });

  it.each([
    ["a check off the list", () => edit("\n    - semgrep\n", "\n"), "the list in required-checks"],
    ["a check made optional on the list", () => edit("\n    - semgrep\n", "\n    - { job: semgrep, optional: true }\n"), "the list in required-checks"],
    ["no last job", () => edit("\nrequired-checks:\n", "\nother:\n"), "required-checks is missing"],
    ["a rule on the last job", () => rules("required-checks", "  rules: [{ if: $X }]\n"), "required-checks doesn't have the expected rules"],
    ["another rule on a check", () => rules("check", "  rules: [{ when: always }]\n"), "check doesn't have the expected rules"],
    ["a check that may skip a merge request", () => rules("semgrep", "  rules: [{ if: $X, when: manual }]\n"), "semgrep doesn't have the expected rules"],
    ["another rule, inherited", () => rules(".e2e", "  rules: [{ if: $X }]\n"), "e2e-1 doesn't have the expected rules"],
    ["the full checks on main again", () => rules("check", ""), "check doesn't have the expected rules"],
    ["the secret scan kept off main", () => inJob("secrets", `rules: [{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }]`), "secrets doesn't have the expected rules"],
    ["the name check kept off main", () => inJob("mr-identity", `rules: [{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }]`), "mr-identity doesn't have the expected rules"],
    ["a manual check", () => inJob("semgrep", "when: manual"), "semgrep has when"],
    ["only", () => inJob("build", "only: [main]"), "build has only"],
    ["except", () => inJob("build", "except: [main]"), "build has except"],
    ["a check that may fail", () => inJob("e2e-1", "allow_failure: true"), "e2e-1 has allow_failure"],
    ["may fail, inherited", () => inJob(".e2e", "allow_failure: true"), "e2e-1 has allow_failure (from .e2e)"],
    ["a rule in default", () => inJob("default", "when: manual"), "default: has when"],
    ["a check that doesn't wait for secrets", () => edit("  stage: checks\n  needs: [secrets]", "  stage: checks\n  needs: []"), "check doesn't need secrets"],
    ["a merge key", () => inJob("check", "<<: { when: manual }"), "uses a << merge key"],
    ["a !reference", () => inJob("check", "before_script: !reference [.node, script]"), "uses the tag !reference"],
    ["an include", () => `include: [{ local: x.yml }]\n${good}`, "has an include:"],
    ["another workflow rule", () => edit("  rules:\n", "  rules:\n    - if: $CI_COMMIT_TAG\n"), "workflow: is not the expected one"],
    ["an unpinned image", () => edit(/@sha256:2eff[0-9a-f]+/.exec(good)[0], ""), "not pinned by digest"],
    ["an unpinned service", () => edit(/@sha256:e6d8[0-9a-f]+/.exec(good)[0], ""), "not pinned by digest"],
    ["test sign-in in another job", () => inJob("image-build", "before_script: [export E2E_TEST_AUTH=1]"), "image-build sets E2E_TEST_AUTH"],
    ["test sign-in for all jobs", () => edit("\nvariables:\n", '\nvariables:\n  E2E_TEST_AUTH: "1"\n'), "variables sets E2E_TEST_AUTH"],
    ["test sign-in in a script for all jobs", () => `before_script: [export E2E_TEST_AUTH=1]\n${good}`, "before_script sets E2E_TEST_AUTH"],
    ["test sign-in, inherited", () => `${good}\nextra:\n  extends: .e2e\n`, "extra sets E2E_TEST_AUTH"],
    ["not waiting for secrets, inherited last", () => edit("\ne2e-1:\n  extends: .e2e\n", "\n.late: { needs: [] }\ne2e-1:\n  extends: [.e2e, .late]\n"), "e2e-1 doesn't need secrets"],
    ["a key GitLab may read differently", () => inJob("check", "':when': manual"), "uses the key :when"],
    ["debug tracing", () => edit("\nvariables:\n", '\nvariables:\n  CI_DEBUG_TRACE: "true"\n'), "variables sets CI_DEBUG_TRACE"],
    ["broken YAML", () => `${good}\n  - [`, "not valid YAML"],
  ])("catches %s", (_, make, want) => {
    expect(problems(make()).join("\n")).toContain(want);
  });
});
