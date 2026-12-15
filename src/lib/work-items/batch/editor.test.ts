import { describe, it, expect } from "vitest";
import { BATCH_DESCRIPTION_MAX, BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import {
  blankRow,
  findingsByRow,
  indentRow,
  insertRowAfter,
  subtreeEnd,
  treeOrder,
  limitTags,
  parseClipboard,
  newTempId,
  outdentRow,
  removeRow,
  rowDepths,
  rowsFromPaste,
  rowChecks,
  refillDates,
  fillMissingTeam,
  type Row,
} from "./editor";

const r = (tempId: string, parent: string | null = null, extra: Partial<Row> = {}): Row => ({
  tempId,
  title: tempId,
  parent: parent ? { tempId: parent } : null,
  ...extra,
});
const parents = (rows: Row[]) => rows.map((x) => (x.parent && "tempId" in x.parent ? x.parent.tempId : null));

describe("newTempId", () => {
  it("is valid for the row schema and unique", () => {
    const ids = new Set(Array.from({ length: 200 }, newTempId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(BatchRowDraft.safeParse({ tempId: id }).success).toBe(true);
  });
});

describe("rowDepths", () => {
  it("counts parents within the plan", () => {
    const d = rowDepths([r("e"), r("f", "e"), r("s", "f"), r("x")]);
    expect([...d.values()]).toEqual([0, 1, 2, 0]);
  });
  it("puts a loop, an unknown parent and an existing item's child at 0", () => {
    const d = rowDepths([r("a", "b"), r("b", "a"), r("c", "nope"), { tempId: "d", parent: { itemId: "00000000-0000-4000-8000-000000000000" } }]);
    expect(d.get("c")).toBe(0);
    expect(d.get("d")).toBe(0);
    // In a loop each row stops at the first repeat: finite, never thrown.
    expect(Number.isFinite(d.get("a")!)).toBe(true);
  });
});

describe("indentRow", () => {
  it("moves a row under its previous sibling", () => {
    expect(parents(indentRow([r("a"), r("b")], 1))).toEqual([null, "a"]);
  });
  it("skips the sibling's children to find the sibling", () => {
    expect(parents(indentRow([r("a"), r("a1", "a"), r("b")], 2))).toEqual([null, "a", "a"]);
  });
  it("does nothing for a first child (no sibling above)", () => {
    const rows = [r("a"), r("a1", "a")];
    expect(parents(indentRow(rows, 1))).toEqual([null, "a"]);
    expect(parents(indentRow(rows, 0))).toEqual([null, "a"]);
  });
});

describe("outdentRow", () => {
  it("moves a row to its grandparent", () => {
    expect(parents(outdentRow([r("e"), r("f", "e"), r("s", "f")], 2))).toEqual([null, "e", "e"]);
  });
  it("moves a top child to the top", () => {
    expect(parents(outdentRow([r("e"), r("f", "e")], 1))).toEqual([null, null]);
  });
  it("moves an outdented row below its old siblings, so they stay under their parent", () => {
    // e > f1 > s, e > f2  — outdent f1 (with its child s)
    const next = outdentRow([r("e"), r("f1", "e"), r("s", "f1"), r("f2", "e"), r("g")], 1);
    expect(next.map((x) => x.tempId)).toEqual(["e", "f2", "f1", "s", "g"]);
    expect(next[2].parent).toBeNull();
    const d = rowDepths(next);
    expect([d.get("e"), d.get("f2"), d.get("f1"), d.get("s"), d.get("g")]).toEqual([0, 1, 0, 1, 0]);
  });
  it("leaves a row under an existing item alone", () => {
    const rows: Row[] = [{ tempId: "a", parent: { itemId: "00000000-0000-4000-8000-000000000000" } }];
    expect(outdentRow(rows, 0)[0].parent).toEqual(rows[0].parent);
  });
});

describe("removeRow", () => {
  it("lifts the removed row's children to its parent", () => {
    const next = removeRow([r("e"), r("f", "e"), r("s1", "f"), r("s2", "f")], "f");
    expect(next.map((x) => x.tempId)).toEqual(["e", "s1", "s2"]);
    expect(parents(next)).toEqual([null, "e", "e"]);
  });
});

describe("insertRowAfter", () => {
  it("adds a blank sibling right below", () => {
    const next = insertRowAfter([r("e"), r("f", "e"), r("g")], 1);
    expect(next).toHaveLength(4);
    expect(next[2].title).toBe("");
    expect(parents(next)).toEqual([null, "e", "e", null]);
  });
  it("adds a sibling of a parent after the parent's children, not between them", () => {
    const rows = [r("e"), r("f", "e"), r("s", "f"), r("g")];
    const next = insertRowAfter(rows, 0);
    expect(next.map((x) => x.tempId).slice(0, 3)).toEqual(["e", "f", "s"]);
    expect(next[3].parent).toBeNull();
    expect(next[4].tempId).toBe("g");
    expect(subtreeEnd(rows, 1)).toBe(3);
    expect(subtreeEnd(rows, 3)).toBe(4);
  });
  it("blankRow keeps the parent given", () => {
    expect(blankRow({ tempId: "p" }).parent).toEqual({ tempId: "p" });
  });
});

describe("treeOrder", () => {
  it("brings a child next to its parent, keeping the order otherwise", () => {
    const out = treeOrder([r("a"), r("b"), r("c", "a"), r("d", "c")]);
    expect(out.map((x) => x.tempId)).toEqual(["a", "c", "d", "b"]);
  });
  it("keeps a row under a missing parent in place, and orders a loop as the grid shows it", () => {
    // rowDepths shows q at the top and p under it, so q comes first.
    const rows = [r("x", "gone"), r("p", "q"), r("q", "p"), r("z")];
    expect(treeOrder(rows).map((x) => x.tempId)).toEqual(["x", "q", "p", "z"]);
  });
  it("keeps a row that names itself as parent in its place", () => {
    expect(treeOrder([r("a", "a"), r("b"), r("c", "d"), r("d")]).map((x) => x.tempId)).toEqual(["a", "b", "d", "c"]);
  });
  it("leaves the order alone when two rows share an id, so neither is lost", () => {
    const rows = [r("a"), r("b"), r("c", "a"), { ...r("a"), title: "Distinct" }];
    expect(treeOrder(rows)).toEqual(rows);
  });
  it("never loses or repeats a row", () => {
    const rows = [r("a", "b"), r("b", "c"), r("c"), r("d", "a")];
    const out = treeOrder(rows);
    expect(out.map((x) => x.tempId).sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("parseClipboard", () => {
  it("splits tabs and lines, keeping a quoted cell with a line break whole", () => {
    expect(parseClipboard('A\t"one\ntwo"\r\nB\tx\n')).toEqual([["A", "one\ntwo"], ["B", "x"]]);
  });
  it("reads \"\" inside a quoted cell as one quote", () => {
    expect(parseClipboard('"say ""hi"""\tx')).toEqual([['say "hi"', "x"]]);
  });
  it("treats a lone leading quote as text, so the next line stays a row", () => {
    expect(parseClipboard('"quoted start\nsecond line')).toEqual([['"quoted start'], ["second line"]]);
  });
  it("keeps a quote inside a value as typed", () => {
    expect(parseClipboard('Fix 5" screen\tx')).toEqual([['Fix 5" screen', "x"]]);
  });
  it("ignores a byte-order mark before a quoted header", () => {
    expect(parseClipboard('\uFEFF"Title"\t"Description"\nA\td')).toEqual([["Title", "Description"], ["A", "d"]]);
  });
  it("keeps empty cells", () => {
    expect(parseClipboard("a\t\tc")).toEqual([["a", "", "c"]]);
  });
});

describe("limitTags", () => {
  it("drops tags that differ only in case, keeping the first spelling", () => {
    // 20 spellings of "alpha" (one per mix of upper and lower case), then "beta".
    const alphas = Array.from({ length: 20 }, (_, n) => [..."alpha"].map((c, i) => (n >> i) & 1 ? c.toUpperCase() : c).join(""));
    expect(limitTags([...alphas, "beta"])).toEqual(["alpha", "beta"]);
  });
});

describe("findingsByRow", () => {
  it("groups by row, batch-wide under the empty key", () => {
    const m = findingsByRow([
      { tempId: "a", field: "title", level: "error", code: "x", message: "m" },
      { field: "rows", level: "error", code: "y", message: "n" },
      { tempId: "a", field: "tags", level: "warning", code: "z", message: "o" },
    ]);
    expect(m.get("a")).toHaveLength(2);
    expect(m.get("")).toHaveLength(1);
  });
});

describe("rowsFromPaste", () => {
  const U = {
    epic: "10000000-0000-4000-8000-000000000001",
    story: "10000000-0000-4000-8000-000000000002",
    team: "10000000-0000-4000-8000-000000000003",
    ada: "10000000-0000-4000-8000-000000000004",
    alan: "10000000-0000-4000-8000-000000000005",
    sprint: "10000000-0000-4000-8000-000000000006",
  };
  const refs = {
    types: [{ id: U.epic, key: "software.epic", name: "Epic" }, { id: U.story, key: "software.story", name: "Story" }],
    teams: [{ id: U.team, name: "Platform" }],
    people: [{ userId: U.ada, displayName: "Ada Lovelace" }, { userId: U.alan, displayName: "Alan Turing" }],
    intervals: [{ id: U.sprint, name: "Sprint 1" }],
  };

  it("returns null for a single cell (a normal paste)", () => {
    expect(rowsFromPaste("just text", refs)).toBeNull();
  });

  it("takes one title per line without a header", () => {
    const rows = rowsFromPaste("First\nSecond\n\nThird\n", refs)!;
    expect(rows.map((x) => x.title)).toEqual(["First", "Second", "Third"]);
  });

  it("maps headed columns to fields, matching names to ids", () => {
    const text = [
      "Title\tType\tTeam\tAssignees\tTags\tSprint\tStart\tDue\tPoints\tPriority",
      "Login\tstory\tplatform\tAda Lovelace, alan turing\tUI; Auth\tSprint 1\t2026-01-05\t1/16/2026\t3\thigh",
    ].join("\n");
    const [row] = rowsFromPaste(text, refs)!;
    expect(row).toMatchObject({
      title: "Login",
      workItemTypeId: U.story,
      teamId: U.team,
      assigneeIds: [U.ada, U.alan],
      tags: ["UI", "Auth"],
      intervalId: U.sprint,
      startDate: "2026-01-05",
      dueDate: "2026-01-16",
      storyPoints: 3,
      priority: "HIGH",
    });
    expect(BatchRowDraft.safeParse(row).success).toBe(true);
  });

  it("keeps an unknown type by name so the checks list the choices; drops unknown people", () => {
    const [row] = rowsFromPaste("Title\tType\tAssignee\nX\tFeature\tNobody", refs)!;
    expect(row.typeName).toBe("Feature");
    expect(row.workItemTypeId).toBeUndefined();
    expect(row.assigneeIds).toBeUndefined();
  });

  it("ignores headers that name object built-ins instead of crashing", () => {
    const rows = rowsFromPaste("Title\t__proto__\tconstructor\ttoString\nA\tx\ty\tz", refs)!;
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("A");
    expect(Object.keys(rows[0]).sort()).toEqual(["parent", "tempId", "title"]);
  });

  it("keeps a quoted cell with a line break as one cell, and a quote inside a value as typed", () => {
    const rows = rowsFromPaste('Title\tDescription\nLogin\t"first\nsecond"\nFix 5" screen\tx', refs)!;
    expect(rows).toHaveLength(2);
    expect(rows[0].description).toBe("first\nsecond");
    expect(rows[1].title).toBe('Fix 5" screen');
  });

  it("does not guess between two types with the same name", () => {
    const twoStories = { ...refs, types: [...refs.types, { id: "10000000-0000-4000-8000-000000000009", key: "custom.story", name: "Story" }] };
    const [row] = rowsFromPaste("Title\tType\nX\tStory", twoStories)!;
    expect(row.workItemTypeId).toBeUndefined();
    expect(row.typeName).toBe("Story");
    // The key still names one type.
    const [byKey] = rowsFromPaste("Title\tType\nX\tcustom.story", twoStories)!;
    expect(byKey.workItemTypeId).toBe("10000000-0000-4000-8000-000000000009");
  });

  it("clips long cells to what a save accepts", () => {
    const long = "x".repeat(BATCH_DESCRIPTION_MAX + 5);
    const tags = Array.from({ length: 30 }, (_, i) => `t${i}`).join(",");
    const [row] = rowsFromPaste(`Title\tDescription\tTags\n${"y".repeat(600)}\t${long}\t${tags}`, refs)!;
    expect(BatchRowDraft.safeParse(row).success).toBe(true);
  });

  it("does not cap the rows (the grid adds what fits and says how many did not)", () => {
    const text = Array.from({ length: 260 }, (_, i) => `Item ${i}`).join("\n");
    expect(rowsFromPaste(text, refs)!).toHaveLength(260);
  });

  it("leaves out a type name too long to be any type, rather than clipping it", () => {
    const [row] = rowsFromPaste(`Title\tType\nX\tEpic${"x".repeat(120)}`, refs)!;
    expect(row.typeName).toBeUndefined();
    expect(row.workItemTypeId).toBeUndefined();
  });

  it("drops dates that do not exist", () => {
    const rows = rowsFromPaste("Title\tStart\tDue\nA\t13/45/2026\t2026-02-30\nB\t2/3/2026\t2026-03-31", refs)!;
    expect(rows[0].startDate).toBeUndefined();
    expect(rows[0].dueDate).toBeUndefined();
    expect(rows[1].startDate).toBe("2026-02-03");
    expect(rows[1].dueDate).toBe("2026-03-31");
  });

  it("puts pasted rows under the given parent", () => {
    const rows = rowsFromPaste("A\nB", refs, { tempId: "p" })!;
    expect(rows.every((x) => x.parent && "tempId" in x.parent && x.parent.tempId === "p")).toBe(true);
  });
});

describe("rowChecks", () => {
  const ok: Row = { tempId: "a", title: "Fine", workItemTypeId: "t" };
  const fields = (row: Row) => rowChecks(row).map((c) => c.field);

  it("a complete row has none", () => {
    expect(rowChecks(ok)).toEqual([]);
    expect(rowChecks({ ...ok, workItemTypeId: undefined, typeName: "Feature" })).toEqual([]);
  });
  it("title missing, blank or over 500", () => {
    expect(fields({ ...ok, title: undefined })).toEqual(["title"]);
    expect(fields({ ...ok, title: "   " })).toEqual(["title"]);
    expect(fields({ ...ok, title: "x".repeat(501) })).toEqual(["title"]);
    expect(fields({ ...ok, title: "x".repeat(500) })).toEqual([]);
  });
  it("type missing (no type and no type name)", () => {
    expect(fields({ ...ok, workItemTypeId: undefined })).toEqual(["workItemTypeId"]);
  });
  it("start after due", () => {
    expect(fields({ ...ok, startDate: "2027-02-02", dueDate: "2027-02-01" })).toEqual(["startDate"]);
    expect(fields({ ...ok, startDate: "2027-02-01", dueDate: "2027-02-01" })).toEqual([]);
    expect(fields({ ...ok, startDate: "2027-02-02" })).toEqual([]);
  });
  it("points and hours out of range", () => {
    expect(fields({ ...ok, storyPoints: -1 })).toEqual(["storyPoints"]);
    expect(fields({ ...ok, storyPoints: 1.5 })).toEqual(["storyPoints"]);
    expect(fields({ ...ok, storyPoints: 1001 })).toEqual(["storyPoints"]);
    expect(fields({ ...ok, storyPoints: 1000 })).toEqual([]);
    expect(fields({ ...ok, estimateHours: -0.5 })).toEqual(["estimateHours"]);
    expect(fields({ ...ok, estimateHours: 10_001 })).toEqual(["estimateHours"]);
    expect(fields({ ...ok, estimateHours: 1.5 })).toEqual([]);
  });
  it("never the checks only the server can make (sprint, team, people, parents, tags)", () => {
    expect(
      rowChecks({
        ...ok,
        intervalId: "00000000-0000-4000-8000-000000000001",
        teamId: "00000000-0000-4000-8000-000000000002",
        assigneeIds: ["00000000-0000-4000-8000-000000000003"],
        parent: { tempId: "missing" },
        tags: ["Brand new"],
      }),
    ).toEqual([]);
  });
});

describe("refillDates", () => {
  const sprint = { startDate: "2027-03-01T00:00:00.000Z", endDate: "2027-03-12T00:00:00.000Z" };
  const rows: Row[] = [
    { tempId: "a", title: "A" },
    { tempId: "b", title: "B", intervalId: "s2", startDate: "2027-01-01", dueDate: "2027-01-10" },
  ];
  const offer = { tempId: "b", intervalId: "s2", startDate: "2027-01-01", dueDate: "2027-01-10" };

  it("replaces both dates with the sprint's", () => {
    expect(refillDates(rows, offer, sprint)![1]).toMatchObject({ startDate: "2027-03-01", dueDate: "2027-03-12" });
  });
  it("a row that only moved is still refilled", () => {
    const moved = [rows[1], rows[0]];
    expect(refillDates(moved, offer, sprint)![0]).toMatchObject({ tempId: "b", startDate: "2027-03-01", dueDate: "2027-03-12" });
  });
  it("does nothing after the row's sprint or dates changed, or after it was removed", () => {
    expect(refillDates([rows[0], { ...rows[1], intervalId: "s3" }], offer, sprint)).toBeNull();
    expect(refillDates([rows[0], { ...rows[1], startDate: "2027-01-02" }], offer, sprint)).toBeNull();
    expect(refillDates([rows[0], { ...rows[1], dueDate: null }], offer, sprint)).toBeNull();
    expect(refillDates([rows[0]], offer, sprint)).toBeNull();
  });
});

describe("fillMissingTeam", () => {
  it("fills only rows with no team", () => {
    const next = fillMissingTeam([{ tempId: "a" }, { tempId: "b", teamId: "t1" }, { tempId: "c", teamId: null }], "t2")!;
    expect(next.map((r) => r.teamId)).toEqual(["t2", "t1", "t2"]);
  });
  it("nothing to do when every row has one", () => {
    expect(fillMissingTeam([{ tempId: "a", teamId: "t1" }], "t2")).toBeNull();
  });
});

describe("rowsFromPaste with a sprint", () => {
  const refs = {
    types: [],
    teams: [],
    people: [],
    intervals: [{ id: "s1", name: "Sprint 1", startDate: "2027-03-01T00:00:00.000Z", endDate: "2027-03-12T00:00:00.000Z" }],
  };
  it("a row naming a sprint keeps its pasted dates and fills only the empty ones from the sprint", () => {
    const rows = rowsFromPaste("Title\tSprint\tStart\tDue\nOne\tSprint 1\t2027-03-03\t\nTwo\tSprint 1\t\t\nThree\t\t\t", refs)!;
    expect(rows.map((r) => [r.title, r.startDate ?? null, r.dueDate ?? null])).toEqual([
      ["One", "2027-03-03", "2027-03-12"],
      ["Two", "2027-03-01", "2027-03-12"],
      ["Three", null, null],
    ]);
  });
});
