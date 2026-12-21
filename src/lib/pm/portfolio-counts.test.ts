import { describe, expect, it } from "vitest";
import { classifyStatus, isOpenBucket } from "./portfolio-counts";

describe("classifyStatus (Portfolio cards, USMCPO-60)", () => {
  const cols = [
    { key: "todo", category: "TODO" },
    { key: "doing", category: "IN_PROGRESS" },
    { key: "shipped", category: "DONE" },
    { key: "Completed", category: "TODO" },
    { key: "withdrawn", category: "CANCELLED" },
  ];

  it("a TODO-category lane named Completed is done only: not open, so never overdue", () => {
    expect(classifyStatus("Completed", cols)).toBe("done");
    expect(isOpenBucket(classifyStatus("Completed", cols))).toBe(false);
  });

  it("a CANCELLED status is cancelled only", () => {
    expect(classifyStatus("withdrawn", cols)).toBe("cancelled");
    expect(isOpenBucket("cancelled")).toBe(false);
  });

  it("IN_PROGRESS is open and in progress", () => {
    expect(classifyStatus("doing", cols)).toBe("in_progress");
    expect(isOpenBucket("in_progress")).toBe(true);
  });

  it("a DONE category is done whatever it is called", () => {
    expect(classifyStatus("shipped", cols)).toBe("done");
  });

  it("TODO is open and not started", () => {
    expect(classifyStatus("todo", cols)).toBe("open_todo");
  });

  it("a status missing from the list falls back to its spelling", () => {
    expect(classifyStatus("done", [])).toBe("done");
    expect(classifyStatus("cancelled", [])).toBe("cancelled");
    expect(classifyStatus("backlog", [])).toBe("open_todo");
  });
});
