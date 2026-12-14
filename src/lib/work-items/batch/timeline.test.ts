import { describe, expect, it } from "vitest";
import { dayNumber, timelineModel, type TimelineIntervalRef } from "./timeline";

const PI = "00000000-0000-4000-8000-0000000000aa";
const S1 = "00000000-0000-4000-8000-000000000001";
const S2 = "00000000-0000-4000-8000-000000000002";

const iv = (id: string, kind: string, start: string, end: string, parentId: string | null = null, name = id): TimelineIntervalRef => ({
  id,
  name,
  kind,
  parentId,
  startDate: `${start}T00:00:00.000Z`,
  endDate: `${end}T00:00:00.000Z`,
});

const intervals = [
  iv(PI, "PROGRAM_INCREMENT", "2027-01-01", "2027-03-31", null, "PI 1"),
  iv(S1, "SPRINT", "2027-01-11", "2027-01-24", PI, "Sprint 1"),
  iv(S2, "SPRINT", "2027-02-01", "2027-02-14", PI, "Sprint 2"),
];

const d = (s: string) => dayNumber(s)!;

describe("timelineModel", () => {
  it("both dates: a bar; one date: a diamond on that day; none: listed; start after due: dates to fix", () => {
    const m = timelineModel(
      [
        { tempId: "bar", title: "Bar", startDate: "2027-01-11", dueDate: "2027-01-24" },
        { tempId: "start", title: "Start only", startDate: "2027-01-15" },
        { tempId: "due", title: "Due only", dueDate: "2027-01-20" },
        { tempId: "none", title: "No dates" },
        { tempId: "rev", title: "Reversed", startDate: "2027-01-20", dueDate: "2027-01-10" },
      ],
      [],
      null,
    );
    const by = new Map(m.lanes.map((l) => [l.tempId, l]));
    expect(by.get("bar")!.shape).toEqual({ kind: "bar", start: d("2027-01-11"), end: d("2027-01-24") });
    expect(by.get("start")!.shape).toEqual({ kind: "diamond", day: d("2027-01-15") });
    expect(by.get("due")!.shape).toEqual({ kind: "diamond", day: d("2027-01-20") });
    expect(m.noDates.map((l) => l.tempId)).toEqual(["none"]);
    expect(m.datesToFix.map((l) => l.tempId)).toEqual(["rev"]);
    // Undrawn rows keep a lane.
    expect(m.lanes).toHaveLength(5);
  });

  it("a date that is not a real day counts as missing", () => {
    const m = timelineModel([{ tempId: "a", startDate: "2026-02-31", dueDate: "2026-03-05" }], [], null);
    expect(m.lanes[0].shape).toEqual({ kind: "diamond", day: d("2026-03-05") });
  });

  it("no PI: the axis is the rows' span; one dated row gives a one-day axis; none gives no axis", () => {
    const m = timelineModel(
      [
        { tempId: "a", startDate: "2027-01-05", dueDate: "2027-01-07" },
        { tempId: "b", dueDate: "2027-01-12" },
      ],
      intervals,
      null,
    );
    expect(m.axis).toEqual({ start: d("2027-01-05"), end: d("2027-01-12") });
    expect(timelineModel([{ tempId: "a", dueDate: "2027-01-12" }], [], null).axis).toEqual({ start: d("2027-01-12"), end: d("2027-01-12") });
    expect(timelineModel([{ tempId: "a" }], intervals, PI).axis).toBeNull();
  });

  it("a valid PI sets the axis, widened to cover every drawn row; its sprints are bands", () => {
    const m = timelineModel([{ tempId: "a", startDate: "2026-12-20", dueDate: "2027-01-02" }], intervals, PI);
    expect(m.axis).toEqual({ start: d("2026-12-20"), end: d("2027-03-31") });
    expect(m.bands.map((b) => [b.name, b.kind])).toEqual([["PI 1", "pi"], ["Sprint 1", "sprint"], ["Sprint 2", "sprint"]]);
    expect(m.bands[1]).toMatchObject({ start: d("2027-01-11"), end: d("2027-01-24") });
  });

  it("a PI id that is a sprint, or not in the refs: as with no PI", () => {
    const rows = [{ tempId: "a", intervalId: S1, startDate: "2027-01-12", dueDate: "2027-01-13" }];
    for (const pi of [S1, "00000000-0000-4000-8000-0000000000ff"]) {
      const m = timelineModel(rows, intervals, pi);
      expect(m.axis).toEqual({ start: d("2027-01-12"), end: d("2027-01-13") });
      // Bands for the sprints the rows name, clipped to the axis.
      expect(m.bands).toEqual([{ id: S1, name: "Sprint 1", kind: "sprint", start: d("2027-01-12"), end: d("2027-01-13") }]);
    }
  });

  it("a band with reversed dates, or fully outside the axis, is not drawn", () => {
    const bad = [
      iv(PI, "PROGRAM_INCREMENT", "2027-01-01", "2027-01-31", null, "PI 1"),
      iv(S1, "SPRINT", "2027-01-20", "2027-01-10", PI, "Reversed"),
      iv(S2, "SPRINT", "2027-06-01", "2027-06-14", PI, "Later"),
    ];
    const m = timelineModel([{ tempId: "a", startDate: "2027-01-05", dueDate: "2027-01-06" }], bad, PI);
    expect(m.bands.map((b) => b.name)).toEqual(["PI 1"]);
  });

  it("two rows with one tempId: both drawn, neither is anyone's parent", () => {
    const m = timelineModel(
      [
        { tempId: "x", title: "One", startDate: "2027-01-02", dueDate: "2027-01-03" },
        { tempId: "x", title: "Two", startDate: "2027-01-01", dueDate: "2027-01-03" },
        { tempId: "c", title: "Child", parent: { tempId: "x" }, startDate: "2027-01-04", dueDate: "2027-01-05" },
      ],
      [],
      null,
    );
    expect(m.lanes.map((l) => [l.label, l.depth])).toEqual([["Two", 0], ["One", 0], ["Child", 0]]);
  });

  it("a parent loop: every row is still drawn", () => {
    const m = timelineModel(
      [
        { tempId: "a", parent: { tempId: "b" }, startDate: "2027-01-01", dueDate: "2027-01-02" },
        { tempId: "b", parent: { tempId: "a" }, startDate: "2027-01-01", dueDate: "2027-01-02" },
        { tempId: "c", parent: { tempId: "c" }, dueDate: "2027-01-02" },
      ],
      [],
      null,
    );
    expect(m.lanes.map((l) => l.tempId).sort()).toEqual(["a", "b", "c"]);
  });

  it("children nest under their parent; rows with no start keep row order after drawn ones", () => {
    const m = timelineModel(
      [
        { tempId: "u1", title: "Undated 1" },
        { tempId: "e", title: "Epic", startDate: "2027-01-10", dueDate: "2027-02-10" },
        { tempId: "u2", title: "Undated 2" },
        { tempId: "s", title: "Story", parent: { tempId: "e" }, startDate: "2027-01-12", dueDate: "2027-01-14" },
      ],
      [],
      null,
    );
    expect(m.lanes.map((l) => [l.tempId, l.depth])).toEqual([["e", 0], ["s", 1], ["u1", 0], ["u2", 0]]);
    expect(m.lanes.find((l) => l.tempId === "u1")!.label).toBe("Undated 1");
    expect(timelineModel([{ tempId: "z" }], [], null).lanes[0].label).toBe("Untitled row 1");
  });

  it("marks: outside its sprint exactly as the server warns (start before the sprint, or due after it)", () => {
    const m = timelineModel(
      [
        { tempId: "in", intervalId: S1, startDate: "2027-01-11", dueDate: "2027-01-24" },
        { tempId: "early", intervalId: S1, startDate: "2027-01-10", dueDate: "2027-01-20" },
        { tempId: "late", intervalId: S1, startDate: "2027-01-12", dueDate: "2027-01-25" },
        // The server checks a due date only against the sprint's end.
        { tempId: "dueBefore", intervalId: S1, dueDate: "2027-01-05" },
        { tempId: "dueAfter", intervalId: S1, dueDate: "2027-01-30" },
        // And a start date only against the sprint's start.
        { tempId: "startAfter", intervalId: S1, startDate: "2027-01-30" },
        { tempId: "startBefore", intervalId: S1, startDate: "2027-01-05" },
      ],
      intervals,
      PI,
    );
    const by = new Map(m.lanes.map((l) => [l.tempId, l.outsideSprint]));
    expect(Object.fromEntries(by)).toEqual({
      in: false,
      early: true,
      late: true,
      dueBefore: false,
      dueAfter: true,
      startAfter: false,
      startBefore: true,
    });
  });

  it("day math keeps years below 100 (no 1900 shift)", () => {
    expect(d("0100-01-02") - d("0099-12-30")).toBe(3);
    const m = timelineModel([{ tempId: "old", startDate: "0099-12-30", dueDate: "0100-01-02" }], [], null);
    expect(m.lanes[0].shape).toEqual({ kind: "bar", start: d("0099-12-30"), end: d("0100-01-02") });
    expect(m.datesToFix).toEqual([]);
  });

  it("marks: a child due after its parent's due date", () => {
    const m = timelineModel(
      [
        { tempId: "p", dueDate: "2027-01-10" },
        { tempId: "ok", parent: { tempId: "p" }, dueDate: "2027-01-10" },
        { tempId: "late", parent: { tempId: "p" }, dueDate: "2027-01-11" },
        { tempId: "nodue", parent: { tempId: "p" }, startDate: "2027-01-20" },
      ],
      [],
      null,
    );
    const by = Object.fromEntries(m.lanes.map((l) => [l.tempId, l.dueAfterParent]));
    expect(by).toEqual({ p: false, ok: false, late: true, nodue: false });
  });

  it("day math does not depend on the machine's time zone", () => {
    const before = process.env.TZ;
    const rows = [{ tempId: "a", intervalId: S1, startDate: "2027-01-11", dueDate: "2027-01-24" }];
    try {
      process.env.TZ = "UTC";
      const utc = timelineModel(rows, intervals, PI);
      process.env.TZ = "America/New_York";
      const ny = timelineModel(rows, intervals, PI);
      expect(ny).toEqual(utc);
      expect(ny.lanes[0].shape).toEqual({ kind: "bar", start: d("2027-01-11"), end: d("2027-01-24") });
    } finally {
      process.env.TZ = before;
    }
  });
});
