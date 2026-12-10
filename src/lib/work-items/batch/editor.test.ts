import { describe, it, expect } from "vitest";
import { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import {
  blankRow,
  findingsByRow,
  indentRow,
  insertRowAfter,
  newTempId,
  outdentRow,
  removeRow,
  rowDepths,
  rowsFromPaste,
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
  it("blankRow keeps the parent given", () => {
    expect(blankRow({ tempId: "p" }).parent).toEqual({ tempId: "p" });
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

  it("puts pasted rows under the given parent", () => {
    const rows = rowsFromPaste("A\nB", refs, { tempId: "p" })!;
    expect(rows.every((x) => x.parent && "tempId" in x.parent && x.parent.tempId === "p")).toBe(true);
  });
});
