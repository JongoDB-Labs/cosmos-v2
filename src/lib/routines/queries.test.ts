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
  it("new items: from the day before the cursor, at most a year", () => {
    const now = new Date("2026-11-30T12:00:00Z");
    expect(newItemsCql(new Date("2026-11-29T12:00:00Z"), now)).toBe("statusCategory IN (TODO, IN_PROGRESS) AND created >= -2d");
    expect(newItemsCql(new Date("2020-01-01T00:00:00Z"), now)).toMatch(/-365d$/);
    parses(newItemsCql(new Date("2026-11-23T12:00:00Z"), now));
  });
  it("candidates parse", () => parses(CANDIDATES_CQL));
});
