import { describe, it, expect } from "vitest";
import { parseCql } from "@/lib/query/parser";
import { CANDIDATES_CQL, newItemsCql, staleCql } from "./queries";

const parses = (cql: string) => expect(parseCql(cql).diagnostics.filter((d) => d.severity === "error")).toEqual([]);

describe("staleCql", () => {
  it("open items with no status change in N days, stalest first", () => {
    const cql = staleCql({ days: 14, onlyMine: false });
    expect(cql).toBe("statusCategory IN (TODO, IN_PROGRESS) AND statusChanged < -14d ORDER BY statusChanged ASC");
    parses(cql);
  });
  it("only mine adds the current user", () => {
    const cql = staleCql({ days: 3, onlyMine: true });
    expect(cql).toContain("AND assignee = currentUser()");
    parses(cql);
  });
  it.each([0, 366, 1.5, Number.NaN, -1])("refuses days = %s", (days) => {
    expect(() => staleCql({ days, onlyMine: false })).toThrow(RangeError);
  });
  it("never carries text: a string smuggled in as days is refused", () => {
    expect(() => staleCql({ days: "7d OR 1=1" as unknown as number, onlyMine: false })).toThrow(RangeError);
  });
});

describe("duplicate windows", () => {
  it("new items: an exact window, to the millisecond, open-ended or bounded", () => {
    const from = new Date("2026-11-29T12:00:00.123Z");
    const to = new Date("2026-11-30T00:00:00.000Z");
    expect(newItemsCql(from, null)).toBe("statusCategory IN (TODO, IN_PROGRESS) AND created >= 2026-11-29T12:00:00.123Z");
    expect(newItemsCql(from, to)).toBe("statusCategory IN (TODO, IN_PROGRESS) AND created >= 2026-11-29T12:00:00.123Z AND created < 2026-11-30T00:00:00.000Z");
    parses(newItemsCql(from, null));
    parses(newItemsCql(from, to));
  });
  it("candidates parse", () => parses(CANDIDATES_CQL));
});
