import { describe, expect, it } from "vitest";
import { sprintHealth } from "./portfolio-health";

// Sprint dates are stored at UTC midnight; the end date is a full day.
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const at = (s: string) => new Date(s);
const sprint = { start: d("2026-03-02"), end: d("2026-03-15") }; // 14 days

describe("sprintHealth (Portfolio cards, USMCPO-60)", () => {
  it("before the start: not started", () => {
    const h = sprintHealth({ ...sprint, total: 4, done: 0, now: at("2026-03-01T23:59:00Z") });
    expect(h.health).toBe("not_started");
    // USMCPO-91: no "Day 1 of 14" before day 1.
    expect(h.day).toBeNull();
    expect(h.days).toBe(14);
  });

  it("the last day at noon is not ended: Day 14 of 14", () => {
    const h = sprintHealth({ ...sprint, total: 4, done: 4, now: at("2026-03-15T12:00:00Z") });
    expect(h.health).toBe("on_track");
    expect([h.day, h.days]).toEqual([14, 14]);
  });

  it("the following midnight: ended", () => {
    const h = sprintHealth({ ...sprint, total: 4, done: 4, now: at("2026-03-16T00:00:00Z") });
    expect(h.health).toBe("ended");
  });

  it("a one-day sprint at noon is running: on track or behind", () => {
    const one = { start: d("2026-03-02"), end: d("2026-03-02") };
    expect(sprintHealth({ ...one, total: 2, done: 1, now: at("2026-03-02T12:00:00Z") })).toMatchObject({
      health: "on_track",
      day: 1,
      days: 1,
      timePct: 50,
      donePct: 50,
    });
    expect(sprintHealth({ ...one, total: 2, done: 0, now: at("2026-03-02T12:00:00Z") }).health).toBe("behind");
  });

  it("end before start: ended, with no Day label and no %s", () => {
    const h = sprintHealth({ start: d("2026-03-10"), end: d("2026-03-02"), total: 3, done: 1, now: at("2026-03-05T12:00:00Z") });
    expect(h).toEqual({ health: "ended", day: null, days: null, timePct: null, donePct: null });
  });

  it("no items: empty", () => {
    expect(sprintHealth({ ...sprint, total: 0, done: 0, now: at("2026-03-05T12:00:00Z") }).health).toBe("empty");
  });

  it("equal %s are on track; one item fewer is behind", () => {
    // Day 8 at midnight: 7 of 14 days gone = 50%.
    const now = at("2026-03-09T00:00:00Z");
    expect(sprintHealth({ ...sprint, total: 10, done: 5, now })).toMatchObject({ health: "on_track", timePct: 50, donePct: 50 });
    expect(sprintHealth({ ...sprint, total: 10, done: 4, now })).toMatchObject({ health: "behind", donePct: 40 });
  });
});
