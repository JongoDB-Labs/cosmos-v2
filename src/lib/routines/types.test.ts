import { describe, it, expect } from "vitest";
import { countNew, notificationText, parseParams, readFindings, routineInput, routinesEnabled, scheduleProblem, type Finding } from "./types";

describe("routine input", () => {
  it("accepts a stale routine and fills defaults", () => {
    const r = routineInput.parse({ name: " Stale ", check: "STALE", params: { days: 7 }, cron: "0 8 * * 1-5", timezone: "UTC" });
    expect(r).toMatchObject({ name: "Stale", projectIds: [], notifyWhenUnchanged: false });
    expect(parseParams("STALE", r.params)).toEqual({ days: 7, onlyMine: false });
  });
  it("refuses unknown keys, bad checks and non-uuid projects", () => {
    expect(() => routineInput.parse({ name: "x", check: "PROMPT", cron: "0 8 * * *", timezone: "UTC" })).toThrow();
    expect(() => routineInput.parse({ name: "x", check: "STALE", cron: "0 8 * * *", timezone: "UTC", ownerId: "someone" })).toThrow();
    expect(() => routineInput.parse({ name: "x", check: "STALE", cron: "0 8 * * *", timezone: "UTC", projectIds: ["nope"] })).toThrow();
  });
  it("params are checked per kind", () => {
    expect(() => parseParams("STALE", { days: 0 })).toThrow();
    expect(() => parseParams("STALE", { days: 400 })).toThrow();
    expect(() => parseParams("DUPLICATES", { days: 3 })).toThrow();
    expect(parseParams("DUPLICATES", {})).toEqual({});
  });
});

describe("scheduleProblem", () => {
  it("at most once a day", () => {
    expect(scheduleProblem("0 8 * * *", "UTC")).toBeNull();
    expect(scheduleProblem("0 8,20 * * *", "UTC")).toMatch(/at most once a day/);
    expect(scheduleProblem("0 8 * * *", "Mars/Olympus")).toMatch(/time zone/);
  });
});

describe("notifications", () => {
  const d = (a: string, b: string): Finding => ({ kind: "duplicate", a, b, score: 1 });
  it("counts what's new against the last good run, order-free", () => {
    expect(countNew([d("1", "2"), d("3", "4")], [d("2", "1")])).toBe(1);
    expect(countNew([d("1", "2")], null)).toBe(1);
    expect(countNew([{ kind: "stale", id: "x" }], [{ kind: "stale", id: "x" }])).toBe(0);
  });
  it("text carries counts only", () => {
    expect(notificationText("Cosmo", "DUPLICATES", 3, 2)).toEqual({ title: "Cosmo found 3 possible duplicates", message: "2 new since the last run. Open Routines to see them." });
    expect(notificationText("Cosmo", "STALE", 1, 0).title).toBe("Cosmo found 1 stale item");
  });
  it("reads stored findings defensively", () => {
    expect(readFindings([{ kind: "duplicate", a: "x", b: "y", score: 0.7 }, { kind: "stale" }, null, "z"])).toEqual([{ kind: "duplicate", a: "x", b: "y", score: 0.7 }]);
    expect(readFindings("nope")).toEqual([]);
  });
});

describe("the org switch", () => {
  it("is on unless turned off", () => {
    expect(routinesEnabled(null)).toBe(true);
    expect(routinesEnabled({ routines: {} })).toBe(true);
    expect(routinesEnabled({ routines: { enabled: false } })).toBe(false);
  });
});
