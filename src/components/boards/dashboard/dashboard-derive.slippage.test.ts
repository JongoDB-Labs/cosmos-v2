// Schedule Slippage: what counts as late, and how the list behind it groups.
import { afterEach, describe, expect, it } from "vitest";
import type { WorkItem } from "@/types/models";
import type { StatusColumn } from "@/lib/boards/project-statuses";
import { defaultCeremonyInterval } from "@/lib/intervals/ceremony-intervals";
import {
  categoryMapOf,
  dashboardMetrics,
  deriveBoardWidgetData,
  groupSlipped,
  slippageStatuses,
  slippedItems,
} from "./dashboard-derive";

const NOW = new Date(2026, 10, 12, 15, 0); // Nov 12, mid-afternoon, reader's zone
const PAST = "2026-11-10T00:00:00.000Z";

const STATUSES: StatusColumn[] = [
  { key: "backlog", name: "Backlog", category: "TODO", sortOrder: 0 },
  { key: "todo", name: "To Do", category: "TODO", sortOrder: 1 },
  { key: "in-progress", name: "In Progress", category: "IN_PROGRESS", sortOrder: 2 },
  { key: "shipped", name: "Shipped", category: "DONE", sortOrder: 3 },
  { key: "cancelled-2", name: "Cancelled", category: "CANCELLED", sortOrder: 4 },
];

let n = 0;
const item = (over: Partial<WorkItem>): WorkItem => {
  n += 1;
  return {
    id: `i${n}`,
    title: `Item ${n}`,
    ticketNumber: n,
    columnKey: "todo",
    priority: "MEDIUM",
    dueDate: PAST,
    completedAt: null,
    ...over,
  } as WorkItem;
};

const lookup = (columns: StatusColumn[] = []) => slippageStatuses(STATUSES, columns);
const isLate = (over: Partial<WorkItem>, map = lookup(), now = NOW) =>
  slippedItems([item(over)], map, now).length === 1;

describe("what counts as late", () => {
  it.each(["backlog", "todo", "in-progress"])("counts a past-due item in %s, with no column for it", (columnKey) => {
    expect(isLate({ columnKey })).toBe(true);
  });

  it.each(["shipped", "cancelled-2"])("does not count one in %s, with no column for it", (columnKey) => {
    expect(isLate({ columnKey })).toBe(false);
  });

  it("does not count an item with a finish date, whatever its status", () => {
    expect(isLate({ completedAt: "2026-11-11T09:00:00.000Z" })).toBe(false);
  });

  it("does not count an item with no due date, or one that cannot be read", () => {
    expect(isLate({ dueDate: null })).toBe(false);
    expect(isLate({ dueDate: "0000-not-a-date" })).toBe(false);
  });

  it("counts from the day AFTER the due day, at any stored time of day", () => {
    for (const time of ["00:00", "05:00", "12:00"]) {
      expect(isLate({ dueDate: `2026-11-11T${time}:00.000Z` }), `11th ${time}`).toBe(true);
      expect(isLate({ dueDate: `2026-11-12T${time}:00.000Z` }), `12th ${time}`).toBe(false);
      expect(isLate({ dueDate: `2026-11-13T${time}:00.000Z` }), `13th ${time}`).toBe(false);
    }
  });

  it("treats the seeded cancelled key as settled even when nothing describes it, and an unknown key as open", () => {
    expect(isLate({ columnKey: "cancelled" }, new Map())).toBe(false);
    expect(isLate({ columnKey: "done" }, new Map())).toBe(false);
    expect(isLate({ columnKey: "mystery" }, new Map())).toBe(true);
  });

  it("believes the column where it and the status disagree", () => {
    const done = [{ key: "todo", name: "Completed", category: "DONE", sortOrder: 0 }];
    expect(isLate({ columnKey: "todo" }, lookup(done))).toBe(false);
    const open = [{ key: "shipped", name: "Shipped", category: "IN_PROGRESS", sortOrder: 0 }];
    expect(isLate({ columnKey: "shipped" }, lookup(open))).toBe(true);
  });
});

describe("the reader's own day", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("is not late at 8pm US Eastern on the due day, and is the next local day", () => {
    process.env.TZ = "America/New_York";
    const due = { dueDate: "2026-11-12T00:00:00.000Z" };
    const evening = new Date("2026-11-13T01:00:00.000Z"); // 8pm on the 12th
    expect(evening.getHours()).toBe(20); // the zone took effect
    expect(isLate(due, lookup(), evening)).toBe(false);
    expect(isLate(due, lookup(), new Date("2026-11-13T05:30:00.000Z"))).toBe(true); // 12:30am, 13th
  });

  it("is late from local midnight east of UTC, where the UTC day is still the due day", () => {
    process.env.TZ = "Pacific/Kiritimati";
    const due = { dueDate: "2026-11-12T00:00:00.000Z" };
    const pastMidnight = new Date("2026-11-12T10:30:00.000Z"); // 12:30am on the 13th
    expect(pastMidnight.getHours()).toBe(0); // the zone took effect
    expect(isLate(due, lookup(), pastMidnight)).toBe(true);
    expect(isLate(due, lookup(), new Date("2026-11-12T09:30:00.000Z"))).toBe(false); // 11:30pm, 12th
  });
});

describe("the grouped list", () => {
  it("follows workflow order, oldest due first, ties by ticket number, unknown statuses last", () => {
    const rows = [
      item({ ticketNumber: 9, columnKey: "mystery" }),
      item({ ticketNumber: 8, columnKey: "in-progress" }),
      item({ ticketNumber: 7, columnKey: "backlog", dueDate: "2026-11-09T12:00:00.000Z" }),
      item({ ticketNumber: 3, columnKey: "backlog", dueDate: "2026-11-09T18:00:00.000Z" }),
      item({ ticketNumber: 5, columnKey: "backlog", dueDate: "2026-11-01T00:00:00.000Z" }),
    ];
    const groups = groupSlipped(slippedItems(rows, lookup(), NOW), lookup());
    expect(groups.map((g) => [g.name, g.rows.map((r) => r.ticketNumber)])).toEqual([
      ["Backlog", [5, 3, 7]],
      ["In Progress", [8]],
      ["Other", [9]],
    ]);
  });

  it("puts a column no status describes after the statuses, under its own name", () => {
    const map = lookup([{ key: "lab", name: "In the lab", category: "IN_PROGRESS", sortOrder: -5 }]);
    const groups = groupSlipped([item({ columnKey: "lab" }), item({ columnKey: "todo" })], map);
    expect(groups.map((g) => g.name)).toEqual(["To Do", "In the lab"]);
  });

  it("adds up to the card, and to the number a saved widget shows", () => {
    const items = [
      ...STATUSES.map((s) => item({ columnKey: s.key })),
      item({ columnKey: "mystery" }),
      item({ columnKey: "backlog", dueDate: null }),
    ];
    const map = lookup();
    const late = slippedItems(items, map, NOW);
    expect(late).toHaveLength(4);
    expect(groupSlipped(late, map).reduce((sum, g) => sum + g.rows.length, 0)).toBe(4);
    expect(dashboardMetrics(items, categoryMapOf([]), map, NOW).overdue).toBe(4);
    const bag = deriveBoardWidgetData({
      items, columns: [], statuses: STATUSES, members: [], intervals: [], burndownInterval: defaultCeremonyInterval([]), projectKey: "A", now: NOW,
    });
    expect(bag.metrics.overdue).toBe(4);
  });
});
