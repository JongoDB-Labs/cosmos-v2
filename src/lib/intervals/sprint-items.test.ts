import { describe, expect, it } from "vitest";
import { countsInSprint } from "./sprint-items";

const CLOSE = "2026-11-13T17:00:00.000Z";
const BEFORE = new Date("2026-11-13T16:59:59.000Z");
const AFTER = new Date("2026-11-13T17:00:01.000Z");
const closed = { status: "COMPLETED", report: { completedAt: CLOSE } };

describe("countsInSprint", () => {
  it.each(["PLANNED", "ACTIVE", "COMPLETED"])("counts an item that isn't archived (%s)", (status) => {
    expect(countsInSprint({ archivedAt: null }, { status, report: { completedAt: CLOSE } })).toBe(true);
  });

  it.each(["PLANNED", "ACTIVE"])("leaves out an archived item while the sprint is %s", (status) => {
    expect(countsInSprint({ archivedAt: AFTER }, { status, report: null })).toBe(false);
  });

  it("leaves out an archived item in a reopened sprint, whatever its old report says", () => {
    expect(countsInSprint({ archivedAt: AFTER }, { status: "ACTIVE", report: { completedAt: CLOSE } })).toBe(false);
  });

  it("leaves out an item archived before, or exactly when, the sprint closed", () => {
    expect(countsInSprint({ archivedAt: BEFORE }, closed)).toBe(false);
    expect(countsInSprint({ archivedAt: CLOSE }, closed)).toBe(false);
  });

  it("counts an item archived after the sprint closed, as a Date or a string", () => {
    expect(countsInSprint({ archivedAt: AFTER }, closed)).toBe(true);
    expect(countsInSprint({ archivedAt: AFTER.toISOString() }, closed)).toBe(true);
  });

  it.each([
    ["no report", null],
    ["a report that isn't an object", "done"],
    ["no completedAt", {}],
    ["a completedAt that isn't a string", { completedAt: 5 }],
    ["a completedAt that isn't a date", { completedAt: "last Friday" }],
  ])("counts an archived item in a finished sprint with %s", (_why, report) => {
    expect(countsInSprint({ archivedAt: BEFORE }, { status: "COMPLETED", report })).toBe(true);
  });

  it("does not read a number as a completion time", () => {
    // Date.parse("5") is a date in 2001, so without the type check this item
    // would read as archived before the close.
    expect(countsInSprint({ archivedAt: new Date("1990-01-01") }, { status: "COMPLETED", report: { completedAt: 5 } })).toBe(true);
  });
});
