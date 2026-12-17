import { describe, expect, it } from "vitest";
import {
  chunkIds,
  lastWorkingDayStart,
  msUntilLocalMidnight,
  personRowCounts,
  type StandupItem,
} from "./standup";

/** A local time, built from local parts (so it means the same in any zone). */
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe("lastWorkingDayStart", () => {
  it("Tuesday 09:00 → Monday 00:00", () => {
    expect(lastWorkingDayStart(local(2026, 12, 15, 9))).toEqual(local(2026, 12, 14));
  });

  it("Monday 09:00 → Friday 00:00", () => {
    expect(lastWorkingDayStart(local(2026, 12, 14, 9))).toEqual(local(2026, 12, 11));
  });

  it("Saturday and Sunday → Friday 00:00", () => {
    expect(lastWorkingDayStart(local(2026, 12, 12, 15))).toEqual(local(2026, 12, 11));
    expect(lastWorkingDayStart(local(2026, 12, 13, 23, 59))).toEqual(local(2026, 12, 11));
  });

  it("Monday 00:00 exactly → Friday 00:00", () => {
    expect(lastWorkingDayStart(local(2026, 12, 14))).toEqual(local(2026, 12, 11));
  });

  it("Wednesday to Friday → the day before", () => {
    expect(lastWorkingDayStart(local(2026, 12, 16, 12))).toEqual(local(2026, 12, 15));
    expect(lastWorkingDayStart(local(2026, 12, 18, 12))).toEqual(local(2026, 12, 17));
  });

  it("a DST-change Monday gives local midnight (America/New_York)", () => {
    // Node re-reads TZ when it is assigned.
    const prev = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      // Mon 9 March 2026, after the 8 March spring-forward → Fri 6 March 00:00 EST.
      const spring = lastWorkingDayStart(new Date(2026, 2, 9, 9));
      expect([spring.getDate(), spring.getHours(), spring.getMinutes()]).toEqual([6, 0, 0]);
      expect(spring.toISOString()).toBe("2026-03-06T05:00:00.000Z");
      // Mon 2 November 2026, after the 1 November fall-back → Fri 30 October 00:00 EDT.
      const fall = lastWorkingDayStart(new Date(2026, 10, 2, 9));
      expect(fall.toISOString()).toBe("2026-10-30T04:00:00.000Z");
      // Tuesday 10 March → Monday 9 March 00:00 EDT (the first day after the change).
      expect(lastWorkingDayStart(new Date(2026, 2, 10, 9)).toISOString()).toBe("2026-03-09T04:00:00.000Z");
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
});

describe("msUntilLocalMidnight", () => {
  it("counts to the next local midnight", () => {
    expect(msUntilLocalMidnight(local(2026, 12, 14, 23, 59))).toBe(60_000);
    expect(msUntilLocalMidnight(local(2026, 12, 14, 12))).toBe(12 * 3600_000);
  });
  it("at midnight exactly, a whole day", () => {
    expect(msUntilLocalMidnight(local(2026, 12, 14))).toBe(24 * 3600_000);
  });
});

describe("chunkIds", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`);
  it("0, 500, 501 and 2000 ids", () => {
    expect(chunkIds(ids(0))).toEqual([]);
    expect(chunkIds(ids(500)).map((c) => c.length)).toEqual([500]);
    expect(chunkIds(ids(501)).map((c) => c.length)).toEqual([500, 1]);
    expect(chunkIds(ids(2000)).map((c) => c.length)).toEqual([500, 500, 500, 500]);
    expect(chunkIds(ids(501)).flat()).toEqual(ids(501));
  });
});

describe("personRowCounts", () => {
  const entry = (id: string, p: Partial<StandupItem> = {}): StandupItem => ({
    id, changes: [], inProgress: false, movedToDone: false, newComments: null, blocked: false, ...p,
  });
  const map = (...e: StandupItem[]) => new Map(e.map((x) => [x.id, x]));

  it("counts follow the summary", () => {
    const s = map(
      entry("a", { inProgress: true, blocked: true }),
      entry("b", { movedToDone: true }),
      entry("c", { inProgress: true }),
      entry("other", { inProgress: true, movedToDone: true, blocked: true }),
    );
    expect(personRowCounts([{ id: "a" }, { id: "b" }, { id: "c" }], s)).toEqual({ inProgress: 2, doneSince: 1, blocked: 1 });
  });

  it("null without a summary", () => {
    expect(personRowCounts([{ id: "a" }], null)).toEqual({ inProgress: null, doneSince: null, blocked: null });
  });

  it("a card with no entry: none of the three, or loading while a newer summary is on its way", () => {
    const s = map(entry("a", { inProgress: true }));
    expect(personRowCounts([{ id: "a" }, { id: "gone" }], s)).toEqual({ inProgress: 1, doneSince: 0, blocked: 0 });
    expect(personRowCounts([{ id: "a" }, { id: "new" }], s, true)).toEqual({ inProgress: null, doneSince: null, blocked: null });
  });
});
