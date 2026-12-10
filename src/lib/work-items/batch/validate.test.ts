import { describe, it, expect } from "vitest";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { INTERVAL_REQUIRED_MESSAGE } from "@/lib/work-items/interval-required";
import { TEAM_NOT_IN_PROJECT_MESSAGE } from "@/lib/teams/team-messages";
import {
  cleanTags,
  depthOrder,
  normalizeRowsForSave,
  resolveTypeName,
  validateBatch,
  type BatchRefs,
  type RefType,
} from "./validate";
import { reviewHash } from "./review-hash.server";

const T = {
  epic: { id: "00000000-0000-4000-8000-000000000001", key: "software.epic", name: "Epic", defaultParentTypeKey: null },
  feature: { id: "00000000-0000-4000-8000-000000000002", key: "feature", name: "Feature", defaultParentTypeKey: "software.epic" },
  story: { id: "00000000-0000-4000-8000-000000000003", key: "software.story", name: "Story", defaultParentTypeKey: "feature" },
  task: { id: "00000000-0000-4000-8000-000000000004", key: "software.task", name: "Task", defaultParentTypeKey: "software.story" },
} satisfies Record<string, RefType>;
const PI = "10000000-0000-4000-8000-000000000001";
const SPRINT = "10000000-0000-4000-8000-000000000002";
const OTHER_SPRINT = "10000000-0000-4000-8000-000000000003";
const DONE_SPRINT = "10000000-0000-4000-8000-000000000004";
const TEAM = "20000000-0000-4000-8000-000000000001";
const ANN = "30000000-0000-4000-8000-000000000001";
const BOB = "30000000-0000-4000-8000-000000000002";
const OUTSIDER = "30000000-0000-4000-8000-000000000003";
const CAROL = "30000000-0000-4000-8000-000000000004";
const EPIC_ITEM = "40000000-0000-4000-8000-000000000001";

const refs = (over: Partial<BatchRefs> = {}): BatchRefs => ({
  types: Object.values(T),
  teams: [{ id: TEAM, memberUserIds: [ANN] }],
  projectMemberIds: [ANN, BOB],
  orgMemberIds: [ANN, BOB, CAROL],
  intervals: [
    { id: PI, kind: "PROGRAM_INCREMENT", parentId: null, status: "ACTIVE", startDate: "2027-01-01", endDate: "2027-03-31" },
    { id: SPRINT, kind: "SPRINT", parentId: PI, status: "PLANNED", startDate: "2027-01-04", endDate: "2027-01-15" },
    { id: OTHER_SPRINT, kind: "SPRINT", parentId: null, status: "PLANNED", startDate: "2027-05-01", endDate: "2027-05-14" },
    { id: DONE_SPRINT, kind: "SPRINT", parentId: PI, status: "COMPLETED", startDate: "2027-01-01", endDate: "2027-01-03" },
  ],
  projectHasIntervals: true,
  labels: ["Security"],
  parents: [{ id: EPIC_ITEM, workItemTypeId: T.epic.id }],
  initialStatus: { [T.epic.id]: "backlog", [T.feature.id]: "backlog", [T.story.id]: "todo", [T.task.id]: "todo" },
  ...over,
});

/** A row that passes every check: an Epic in the sprint, no warnings. */
const ok = (tempId: string, over: Partial<BatchRowDraft> = {}): BatchRowDraft => ({
  tempId,
  workItemTypeId: T.epic.id,
  title: `Item ${tempId}`,
  intervalId: SPRINT,
  startDate: "2027-01-05",
  dueDate: "2027-01-10",
  ...over,
});

const run = (rows: BatchRowDraft[], over: Partial<BatchRefs> = {}, piIntervalId: string | null = PI) =>
  validateBatch({ piIntervalId, rows }, refs(over));
const codes = (rows: BatchRowDraft[], over: Partial<BatchRefs> = {}, pi: string | null = PI) =>
  run(rows, over, pi).findings.map((f) => `${f.level}:${f.code}`);

describe("validateBatch: a clean plan", () => {
  it("has no findings and plans every row as written", () => {
    const out = run([ok("a", { tags: ["security"], assigneeIds: [ANN], teamId: TEAM, estimateHours: 1.5, storyPoints: 2 })]);
    expect(out.findings).toEqual([]);
    expect(out.hasErrors).toBe(false);
    expect(out.plan).toEqual([
      expect.objectContaining({
        tempId: "a", workItemTypeId: T.epic.id, title: "Item a", tags: ["security"], assigneeIds: [ANN],
        teamId: TEAM, originalEstimate: 5400, storyPoints: 2, priority: "MEDIUM", columnKey: "backlog", parent: null,
      }),
    ]);
  });
});

describe("validateBatch: errors", () => {
  it("an empty batch", () => expect(codes([])).toEqual(["error:empty"]));

  it("more rows than the limit", () => {
    const rows = Array.from({ length: 251 }, (_, i) => ok(`r${i}`));
    expect(codes(rows)).toContain("error:too_many_rows");
    expect(codes(rows.slice(0, 250))).not.toContain("error:too_many_rows");
  });

  it("two rows with the same tempId", () => {
    expect(codes([ok("a"), ok("a", { title: "other" })])).toEqual(["error:duplicate_temp_id"]);
  });

  it("an unfinished row saves but can't commit: title and type missing", () => {
    const out = run([{ tempId: "a" }], { projectHasIntervals: false });
    expect(out.findings.map((f) => f.code).sort()).toEqual(["title_required", "type_required"]);
    expect(out.plan).toEqual([]);
  });

  it("a title too long, and one of only spaces", () => {
    expect(codes([ok("a", { title: "x".repeat(501) })])).toEqual(["error:title_too_long"]);
    expect(codes([ok("a", { title: "   " })])).toEqual(["error:title_required"]);
  });

  it("a type that isn't this project's", () => {
    expect(codes([ok("a", { workItemTypeId: "99999999-0000-4000-8000-000000000000" })])).toEqual(["error:type_unknown"]);
  });

  it("a type name that matches none, or several, lists the choices", () => {
    const none = run([ok("a", { workItemTypeId: undefined, typeName: "Saga" })]).findings;
    expect(none.map((f) => f.code)).toEqual(["type_name_unknown"]);
    expect(none[0].message).toContain("Epic, Feature, Story, Task");
    const twins = { ...T.feature, id: "00000000-0000-4000-8000-000000000009", key: "software.feature" };
    const many = run([ok("a", { workItemTypeId: undefined, typeName: "feature" })], { types: [...Object.values(T), twins] }).findings;
    expect(many.map((f) => f.code)).toEqual(["type_name_ambiguous"]);
  });

  it("a PI that isn't an interval of this project, or isn't a PI", () => {
    expect(codes([ok("a", { intervalId: null })], {}, "10000000-0000-4000-8000-0000000000ff")).toContain("error:pi_not_found");
    expect(codes([ok("a")], {}, SPRINT)).toContain("error:pi_not_a_pi");
  });

  it("a sprint not in this project (or not readable), and one outside the chosen PI", () => {
    expect(codes([ok("a", { intervalId: "10000000-0000-4000-8000-0000000000ee" })])).toEqual(["error:interval_not_found"]);
    expect(codes([ok("a", { intervalId: OTHER_SPRINT, startDate: null, dueDate: null })])).toEqual(["error:interval_outside_pi"]);
    // The PI itself is fine, and with no PI chosen any sprint of the project is.
    expect(codes([ok("a", { intervalId: PI })])).toEqual([]);
    expect(codes([ok("a", { intervalId: OTHER_SPRINT, startDate: null, dueDate: null })], {}, null)).toEqual([]);
  });

  it("a Story or Feature without an interval, only when the project has intervals", () => {
    const story = ok("a", { workItemTypeId: T.story.id, intervalId: null, storyPoints: 1 });
    const out = run([story]).findings;
    expect(out.map((f) => f.code)).toEqual(["interval_required"]);
    expect(out[0].message).toBe(INTERVAL_REQUIRED_MESSAGE);
    expect(codes([story], { projectHasIntervals: false })).toEqual([]);
    expect(codes([ok("a", { intervalId: null, startDate: null, dueDate: null })])).toEqual([]);
  });

  it("a team not in this project", () => {
    const out = run([ok("a", { teamId: "20000000-0000-4000-8000-0000000000ff" })]).findings;
    expect(out.map((f) => f.code)).toEqual(["team_not_in_project"]);
    expect(out[0].message).toBe(TEAM_NOT_IN_PROJECT_MESSAGE);
  });

  it("an assignee who isn't a member of the org", () => {
    expect(codes([ok("a", { assigneeIds: [OUTSIDER] })])).toEqual(["error:assignee_not_in_org"]);
  });

  it("start after due, and a day that doesn't exist", () => {
    expect(codes([ok("a", { startDate: "2027-01-10", dueDate: "2027-01-05" })])).toEqual(["error:dates_reversed"]);
    expect(codes([ok("a", { startDate: "2027-02-30" })])).toEqual(["error:date_invalid"]);
  });

  it("points and hours out of range", () => {
    expect(codes([ok("a", { storyPoints: 1001 })])).toEqual(["error:points_out_of_range"]);
    expect(codes([ok("a", { storyPoints: 1.5 })])).toEqual(["error:points_out_of_range"]);
    expect(codes([ok("a", { storyPoints: -1 })])).toEqual(["error:points_out_of_range"]);
    expect(codes([ok("a", { estimateHours: 10_001 })])).toEqual(["error:hours_out_of_range"]);
    expect(codes([ok("a", { estimateHours: -0.5 })])).toEqual(["error:hours_out_of_range"]);
    expect(codes([ok("a", { storyPoints: 1000, estimateHours: 10_000 })])).toEqual([]);
  });

  it("a parent: unknown tempId, unreadable item, itself, and loops of 2 and 3", () => {
    expect(codes([ok("a", { parent: { tempId: "zz" } })])).toEqual(["error:parent_unknown"]);
    expect(codes([ok("a", { parent: { itemId: "40000000-0000-4000-8000-0000000000ff" } })])).toEqual(["error:parent_not_found"]);
    expect(codes([ok("a", { parent: { tempId: "a" } })])).toEqual(["error:parent_self"]);
    expect(codes([ok("a", { parent: { tempId: "b" } }), ok("b", { parent: { tempId: "a" } })])).toEqual([
      "error:parent_loop",
      "error:parent_loop",
    ]);
    const three = [ok("a", { parent: { tempId: "c" } }), ok("b", { parent: { tempId: "a" } }), ok("c", { parent: { tempId: "b" } })];
    expect(codes(three)).toEqual(["error:parent_loop", "error:parent_loop", "error:parent_loop"]);
  });

  it("a parent by tempId and by an existing readable item", () => {
    const out = run([
      ok("f", { workItemTypeId: T.feature.id, parent: { itemId: EPIC_ITEM } }),
      ok("s", { workItemTypeId: T.story.id, parent: { tempId: "f" }, storyPoints: 3 }),
    ]);
    expect(out.findings).toEqual([]);
    expect(out.plan.map((p) => p.parent)).toEqual([{ itemId: EPIC_ITEM }, { tempId: "f" }]);
  });

  it("a type with no live starting status (server checks only)", () => {
    expect(codes([ok("a")], { initialStatus: { [T.epic.id]: null } })).toEqual(["error:no_initial_status"]);
    // The browser has no statuses, and doesn't check this.
    expect(codes([ok("a")], { initialStatus: undefined })).toEqual([]);
  });
});

describe("validateBatch: warnings", () => {
  it("dates outside the sprint, and a completed sprint", () => {
    expect(codes([ok("a", { dueDate: "2027-01-20" })])).toEqual(["warning:dates_outside_interval"]);
    expect(codes([ok("a", { startDate: "2027-01-01" })])).toEqual(["warning:dates_outside_interval"]);
    expect(codes([ok("a", { intervalId: DONE_SPRINT, startDate: null, dueDate: null })])).toEqual(["warning:interval_completed"]);
  });

  it("a tag that doesn't exist yet, case ignored for existing ones", () => {
    const out = run([ok("a", { tags: ["SECURITY", "Secuirty"] })]).findings;
    expect(out.map((f) => [f.code, f.detail])).toEqual([["new_tag", "secuirty"]]);
  });

  it("unusual nesting: one warning per (child type, parent type) pair", () => {
    const rows = [
      ok("e"),
      ok("t1", { workItemTypeId: T.task.id, parent: { tempId: "e" } }),
      ok("t2", { workItemTypeId: T.task.id, parent: { tempId: "e" } }),
      ok("t3", { workItemTypeId: T.task.id, parent: { itemId: EPIC_ITEM } }),
    ];
    const out = run(rows).findings;
    expect(out.map((f) => [f.code, f.tempId])).toEqual([["unusual_nesting", "t1"]]);
    expect(out[0].message).toBe("Task items usually sit under Story items, not Epic items.");
    // The usual nesting gives none.
    expect(codes([ok("e"), ok("f", { workItemTypeId: T.feature.id, parent: { tempId: "e" } })])).toEqual([]);
  });

  it("an assignee not on the chosen team, or not in the project", () => {
    expect(codes([ok("a", { teamId: TEAM, assigneeIds: [BOB] })])).toEqual(["warning:assignee_not_in_team"]);
    expect(codes([ok("a", { assigneeIds: [CAROL] })])).toEqual(["warning:assignee_not_in_project"]);
  });

  it("a Story with no estimate", () => {
    expect(codes([ok("a", { workItemTypeId: T.story.id })])).toEqual(["warning:story_without_estimate"]);
    expect(codes([ok("a", { workItemTypeId: T.story.id, estimateHours: 0 })])).toEqual([]);
  });

  it("the same title twice under the same parent, among the batch's rows", () => {
    expect(codes([ok("a", { title: "Login" }), ok("b", { title: " login " })])).toEqual(["warning:duplicate_title"]);
    expect(
      codes([ok("e"), ok("a", { title: "Login", parent: { tempId: "e" } }), ok("b", { title: "Login" })]),
    ).toEqual([]);
  });
});

describe("resolveTypeName", () => {
  it("matches a custom Feature by name or key, ignoring case", () => {
    expect(resolveTypeName(" FEATURE ", Object.values(T))).toEqual({ kind: "one", type: T.feature });
    expect(resolveTypeName("software.story", Object.values(T))).toEqual({ kind: "one", type: T.story });
  });
  it("none, and two matches", () => {
    expect(resolveTypeName("Saga", Object.values(T))).toEqual({ kind: "none" });
    const twin = { ...T.feature, id: "x", key: "software.feature" };
    expect(resolveTypeName("Feature", [...Object.values(T), twin])).toMatchObject({ kind: "many", matches: [T.feature, twin] });
  });
  it("never offers a type that is valid only by id", () => {
    expect(resolveTypeName("Bug", [{ id: "b", key: "hardware.bug", name: "Bug", defaultParentTypeKey: null, nameable: false }])).toEqual({ kind: "none" });
  });
});

describe("normalizeRowsForSave", () => {
  it("removes repeated assignees and stores a resolved type name as its id", () => {
    const [row] = normalizeRowsForSave([{ tempId: "a", typeName: "feature", assigneeIds: [ANN, BOB, ANN] }], Object.values(T));
    expect(row).toEqual({ tempId: "a", workItemTypeId: T.feature.id, assigneeIds: [ANN, BOB] });
  });
  it("keeps a name that matches nothing, and drops the name when an id is given", () => {
    expect(normalizeRowsForSave([{ tempId: "a", typeName: "Saga" }], Object.values(T))).toEqual([{ tempId: "a", typeName: "Saga" }]);
    expect(normalizeRowsForSave([{ tempId: "a", typeName: "Saga", workItemTypeId: T.epic.id }], Object.values(T))).toEqual([
      { tempId: "a", workItemTypeId: T.epic.id },
    ]);
  });
});

describe("cleanTags", () => {
  it("trims, drops empties and keeps the first spelling", () => {
    expect(cleanTags([" UI ", "ui", "", "Api"])).toEqual(["UI", "Api"]);
  });
});

describe("depthOrder", () => {
  it("puts parents before children, input order within a level", () => {
    const rows = [
      { tempId: "s", parent: { tempId: "f" } },
      { tempId: "x", parent: { itemId: EPIC_ITEM } },
      { tempId: "f", parent: { tempId: "e" } },
      { tempId: "e", parent: null },
    ];
    expect(depthOrder(rows).map((r) => r.tempId)).toEqual(["x", "e", "f", "s"]);
  });
});

describe("reviewHash", () => {
  const rows = [ok("a", { tags: ["new-one"] })];
  const base = reviewHash(3, run(rows));
  it("is stable for the same input", () => expect(reviewHash(3, run(rows))).toBe(base));
  it("changes with the revision", () => expect(reviewHash(4, run(rows))).not.toBe(base));
  it("changes with a new warning", () => {
    expect(reviewHash(3, run([ok("a", { tags: ["new-one"], dueDate: "2027-01-20" })]))).not.toBe(base);
  });
  it("changes with a sprint's dates behind a warning", () => {
    const late = [ok("a", { tags: ["new-one"], dueDate: "2027-01-20" })];
    const moved = refs().intervals.map((i) => (i.id === SPRINT ? { ...i, endDate: "2027-01-16" } : i));
    expect(reviewHash(3, run(late, { intervals: moved }))).not.toBe(reviewHash(3, run(late)));
  });
  it("changes with the starting status", () => {
    expect(reviewHash(3, run(rows, { initialStatus: { [T.epic.id]: "todo" } }))).not.toBe(base);
  });
});

describe("BatchRowDraft ids", () => {
  it("refuses a tempId an object has by default, or with other characters", async () => {
    const { BatchRowDraft } = await import("@/lib/openapi/schemas/work-item-batch");
    for (const tempId of ["__proto__", "constructor", "prototype", "a b", ""]) {
      expect(BatchRowDraft.safeParse({ tempId }).success).toBe(false);
      expect(BatchRowDraft.safeParse({ tempId: "ok", parent: { tempId } }).success).toBe(false);
    }
    expect(BatchRowDraft.safeParse({ tempId: "row-1_a" }).success).toBe(true);
  });
});
