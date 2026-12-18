// The widget bag's sprint readers: velocity from each closed sprint's report,
// and the sprint spans the timeline draws.
import { describe, expect, it } from "vitest";
import type { BoardColumn, Interval, WorkItem } from "@/types/models";
import { teamsByUser, type TeamLike } from "@/lib/teams/item-teams";
import {
  categoryMapOf,
  dashboardMetrics,
  deriveBoardWidgetData,
  inSprint,
  slippageStatuses,
  sprintSpansOf,
  tabScope,
  velocityOf,
} from "./dashboard-derive";
import { splitByTeam, teamPanels } from "./team-split";
import { toDeliveryItems } from "./delivery-panels";

const interval = (over: Partial<Interval> & { id: string; number: number }): Interval => ({
  orgId: "o",
  projectId: "p",
  intervalKind: "SPRINT",
  name: `Sprint ${over.number}`,
  goal: "",
  startDate: "2026-01-01T00:00:00.000Z",
  endDate: "2026-01-14T00:00:00.000Z",
  status: "COMPLETED",
  parentId: null,
  report: null,
  ...over,
});

describe("velocityOf", () => {
  it("reads completed and committed points from each closed sprint, oldest first", () => {
    const points = velocityOf([
      interval({ id: "b", number: 2, report: { velocity: 12, totalStoryPoints: 15 } }),
      interval({ id: "a", number: 1, report: { velocity: 8, totalStoryPoints: 10 } }),
      // Still running: no report to read, so not on the chart.
      interval({ id: "c", number: 3, status: "ACTIVE", report: null }),
    ]);
    expect(points).toEqual([
      { id: "a", name: "Sprint 1", completed: 8, committed: 10 },
      { id: "b", name: "Sprint 2", completed: 12, committed: 15 },
    ]);
  });

  it("leaves committed EMPTY on a report that never recorded it, rather than zero", () => {
    const [p] = velocityOf([
      interval({ id: "a", number: 1, report: { velocity: 5 } }),
    ]);
    expect(p.completed).toBe(5);
    expect(p.committed).toBeNull();
  });

  it("skips a closed sprint whose report has no velocity at all", () => {
    expect(velocityOf([interval({ id: "a", number: 1, report: { notes: "x" } })])).toEqual([]);
  });
});

describe("sprintSpansOf", () => {
  it("keeps sprints and leaves out the increments that contain them", () => {
    const spans = sprintSpansOf([
      interval({
        id: "pi",
        number: 1,
        intervalKind: "PROGRAM_INCREMENT",
        startDate: "2026-01-01T00:00:00.000Z",
      }),
      interval({ id: "s2", number: 2, startDate: "2026-01-15T00:00:00.000Z" }),
      interval({ id: "s1", number: 1, startDate: "2026-01-01T00:00:00.000Z" }),
    ]);
    // Positive control: sprints DO come through, in start order.
    expect(spans.map((s) => s.id)).toEqual(["s1", "s2"]);
  });
});

// ── USMCPO-64 (F1): the Current sprint tab's scope ───────────────────────────
describe("inSprint", () => {
  const rows = [
    { id: "a", intervalId: "S" },
    { id: "b", intervalId: "C" },
    { id: "c", intervalId: null },
    { id: "d", intervalId: "S" },
  ] as WorkItem[];

  it("null returns the same array", () => {
    expect(inSprint(rows, null)).toBe(rows);
  });

  it("an id keeps exactly that sprint's items", () => {
    expect(inSprint(rows, "S").map((i) => i.id)).toEqual(["a", "d"]);
    expect(inSprint(rows, "Z")).toEqual([]);
  });
});

describe("tabScope", () => {
  const pi = interval({ id: "pi", number: 100, intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE" });
  const s1 = interval({ id: "s1", number: 6, status: "ACTIVE" });
  const s0 = interval({ id: "s0", number: 5, status: "COMPLETED" });
  const none = { kind: "none" } as const;

  it("pick(X): the tab and the burndowns show X", () => {
    expect(tabScope({ pick: { kind: "pick", id: "s0" }, intervals: [pi, s1, s0], noAccess: false })).toEqual({
      kind: "pick",
      sprint: s0,
      burndown: s0,
    });
  });

  it("current: the ACTIVE sprint, skipping an ACTIVE PI numbered above it", () => {
    expect(tabScope({ pick: none, intervals: [pi, s1, s0], noAccess: false })).toEqual({
      kind: "current",
      sprint: s1,
      burndown: s1,
    });
  });

  it("current: with no ACTIVE interval, the newest COMPLETED one", () => {
    const s2 = interval({ id: "s2", number: 7, status: "COMPLETED" });
    const p3 = interval({ id: "p3", number: 8, status: "PLANNED" });
    expect(tabScope({ pick: none, intervals: [p3, s2, s0], noAccess: false }).sprint).toBe(s2);
  });

  it("current: with only PLANNED intervals, the newest", () => {
    const a = interval({ id: "a", number: 11, status: "PLANNED" });
    const b = interval({ id: "b", number: 12, status: "PLANNED" });
    expect(tabScope({ pick: none, intervals: [a, b], noAccess: false })).toMatchObject({ kind: "current", sprint: b });
  });

  it("two ACTIVE non-PI intervals, in API order (number DESC): the first, 7 over 6", () => {
    const seven = interval({ id: "seven", number: 7, status: "ACTIVE" });
    const six = interval({ id: "six", number: 6, status: "ACTIVE" });
    expect(tabScope({ pick: none, intervals: [seven, six], noAccess: false }).sprint).toBe(seven);
  });

  it("none: no non-PI interval at all", () => {
    expect(tabScope({ pick: none, intervals: [pi], noAccess: false })).toEqual({ kind: "none", sprint: null, burndown: null });
    expect(tabScope({ pick: none, intervals: [], noAccess: false })).toEqual({ kind: "none", sprint: null, burndown: null });
  });

  it("filter: no sprint step; the burndown is the current sprint", () => {
    expect(tabScope({ pick: { kind: "filter" }, intervals: [pi, s1, s0], noAccess: false })).toEqual({
      kind: "filter",
      sprint: null,
      burndown: s1,
    });
  });

  it("noAccess: both null, even with a pick passed in", () => {
    expect(tabScope({ pick: { kind: "pick", id: "s0" }, intervals: [pi, s1, s0], noAccess: true })).toEqual({
      kind: "noAccess",
      sprint: null,
      burndown: null,
    });
  });
});

describe("Current sprint tab timing (2,000 items)", () => {
  // Extends 1c's check: the narrowing adds one or two O(n) passes, never a
  // pass per item.
  const COLUMNS = [
    { key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
    { key: "doing", name: "Doing", category: "IN_PROGRESS", sortOrder: 1 },
    { key: "done", name: "Done", category: "DONE", sortOrder: 2 },
  ] as never as BoardColumn[];
  const teams: TeamLike[] = Array.from({ length: 30 }, (_, t) => ({
    id: `t${t}`,
    name: `Team ${String(t).padStart(2, "0")}`,
    members: Array.from({ length: 5 }, (_, k) => ({ userId: `u${(t * 2 + k) % 60}` })),
  }));
  const items = Array.from({ length: 2000 }, (_, k) => ({
    id: `i${k}`,
    title: `Item ${k}`,
    ticketNumber: k,
    columnKey: ["todo", "doing", "done"][k % 3],
    priority: "MEDIUM",
    dueDate: k % 7 === 0 ? "2026-01-01T00:00:00.000Z" : null,
    completedAt: null,
    assigneeId: k % 5 === 0 ? null : `u${k % 60}`,
    teamId: k % 4 === 0 ? `t${k % 30}` : null,
    intervalId: k % 2 === 0 ? "S" : null,
  })) as unknown as WorkItem[];
  const sprint = interval({ id: "S", number: 1, status: "ACTIVE", endDate: "2027-04-14T00:00:00.000Z" });

  it("inSprint, splitByTeam, teamPanels, metrics and delivery items under 100 ms", () => {
    const categories = categoryMapOf(COLUMNS);
    const lookup = slippageStatuses([], COLUMNS);
    const t0 = performance.now();
    const narrowed = inSprint(items, "S");
    const split = splitByTeam(narrowed, teams, teamsByUser(teams));
    teamPanels(split.buckets, { categories, lookup, active: sprint, memberMap: new Map(), now: new Date("2026-03-12") });
    dashboardMetrics(narrowed, categories, lookup, new Date("2026-03-12"));
    toDeliveryItems(narrowed, COLUMNS);
    const ms = performance.now() - t0;
    expect(narrowed).toHaveLength(1000);
    expect(ms).toBeLessThan(100);
  });

  it("inSprint is one pass: at most one field read per item (like 1c's counting checks)", () => {
    // 2,000 items run even a quadratic pass in a few ms, so wall time alone
    // can't tell; the read count can.
    let reads = 0;
    const counted = items.map(
      (i) =>
        new Proxy(i, {
          get(target, key, recv) {
            if (key === "id" || key === "intervalId") reads += 1;
            return Reflect.get(target, key, recv);
          },
        }),
    );
    expect(inSprint(counted, "S")).toHaveLength(1000);
    expect(reads).toBeLessThanOrEqual(counted.length);
  });
});

describe("deriveBoardWidgetData on the tab's scope", () => {
  const COLUMNS = [
    { key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
    { key: "done", name: "Done", category: "DONE", sortOrder: 1 },
  ] as never as BoardColumn[];
  const S = interval({ id: "S", number: 2, status: "ACTIVE", startDate: "2026-03-01T00:00:00.000Z", endDate: "2026-03-14T00:00:00.000Z" });
  const X = interval({
    id: "X",
    number: 1,
    status: "COMPLETED",
    startDate: "2026-02-01T00:00:00.000Z",
    endDate: "2026-02-14T00:00:00.000Z",
    report: { velocity: 3, totalStoryPoints: 5 },
  });
  const row = (id: string, intervalId: string | null, done = false, completedAt: string | null = null) =>
    ({
      id,
      title: id,
      ticketNumber: 1,
      columnKey: done ? "done" : "todo",
      priority: "HIGH",
      dueDate: null,
      completedAt,
      assigneeId: null,
      intervalId,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }) as unknown as WorkItem;
  const items = [
    row("s-a", "S", true, "2026-03-03T10:00:00.000Z"),
    row("s-b", "S"),
    row("x-a", "X", true, "2026-02-05T10:00:00.000Z"),
    row("x-b", "X"),
    row("x-c", "X"),
    row("none", null),
  ];
  const base = { columns: COLUMNS, statuses: [], members: [], intervals: [S, X], projectKey: "P", now: new Date("2026-03-10T12:00:00.000Z") };

  it("metrics, series, rows and burndown cover S; velocity and intervals equal the unnarrowed call", () => {
    const bag = deriveBoardWidgetData({ ...base, items: inSprint(items, "S"), burndownInterval: S });
    const whole = deriveBoardWidgetData({ ...base, items, burndownInterval: S });
    expect(bag.metrics.total).toBe(2);
    expect(bag.metrics.completed).toBe(1);
    expect(bag.series.status.reduce((s, p) => s + p.value, 0)).toBe(2);
    expect(bag.series.priority.find((p) => p.name === "High")?.value).toBe(2);
    expect(bag.rows.map((r) => r.id)).toEqual(["s-a", "s-b"]);
    expect(bag.burndown.length).toBeGreaterThan(0);
    expect(bag.burndown[0]).toMatchObject({ actual: 2 });
    expect(bag.velocity).toEqual(whole.velocity);
    expect(bag.intervals).toEqual(whole.intervals);
  });

  it("burndownInterval = a COMPLETED X gives X's series", () => {
    const bag = deriveBoardWidgetData({ ...base, items: inSprint(items, "X"), burndownInterval: X });
    expect(bag.burndown.length).toBeGreaterThan(0);
    // X starts with 3 items; one is done on Feb 5.
    expect(bag.burndown[0]).toMatchObject({ actual: 3 });
    expect(bag.burndown[bag.burndown.length - 1]).toMatchObject({ actual: 2 });
    expect(deriveBoardWidgetData({ ...base, items, burndownInterval: null }).burndown).toEqual([]);
  });
});
