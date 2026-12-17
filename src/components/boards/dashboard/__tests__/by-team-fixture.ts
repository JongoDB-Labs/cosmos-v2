/**
 * Shared fixture for the Dashboard "By team" tests (USMCPO-58 1c) and the
 * switch-off HTML snapshot. Fixed dates only: every test that uses it freezes
 * `Date` at `FROZEN_NOW` and runs in UTC, so nothing depends on the machine.
 */

/** Thursday. S started three days before it (Monday). */
export const FROZEN_NOW = new Date("2026-03-12T12:00:00.000Z");
const iso = (s: string) => `${s}T00:00:00.000Z`;

export const COLUMNS = [
  { id: "c1", key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
  { id: "c2", key: "doing", name: "Doing", category: "IN_PROGRESS", sortOrder: 1 },
  { id: "c3", key: "done", name: "Done", category: "DONE", sortOrder: 2 },
];

export const mkBoard = (over: Record<string, unknown> = {}) => ({
  id: "b1",
  orgId: "o1",
  projectId: "p1",
  name: "Sprint Health",
  type: "DASHBOARD",
  config: {},
  sortOrder: 0,
  createdAt: iso("2026-01-01"),
  columns: COLUMNS,
  ...over,
});

export const TEAMS = [
  { id: "tA", name: "Alpha", members: [{ userId: "u1" }] },
  { id: "tB", name: "Bravo", members: [{ userId: "u1" }, { userId: "u2" }] },
];

export const MEMBERS = [
  { id: "m1", userId: "u1", role: "MEMBER", user: { id: "u1", displayName: "Uma One", email: "u1@x.test" } },
  { id: "m2", userId: "u2", role: "MEMBER", user: { id: "u2", displayName: "Ugo Two", email: "u2@x.test" } },
  { id: "m3", userId: "u3", role: "MEMBER", user: { id: "u3", displayName: "Ula Three", email: "u3@x.test" } },
];

const interval = (over: Record<string, unknown>) => ({
  orgId: "o1",
  projectId: "p1",
  intervalKind: "SPRINT",
  goal: "",
  parentId: null,
  report: null,
  ...over,
});

export const INTERVALS = [
  interval({
    id: "pi",
    number: 1,
    name: "PI One",
    intervalKind: "PROGRAM_INCREMENT",
    status: "ACTIVE",
    startDate: iso("2026-02-01"),
    endDate: iso("2026-04-30"),
  }),
  interval({
    id: "C",
    number: 2,
    name: "Sprint C",
    status: "COMPLETED",
    startDate: iso("2026-02-02"),
    endDate: iso("2026-02-13"),
  }),
  interval({
    id: "V",
    number: 3,
    name: "Sprint V",
    status: "COMPLETED",
    parentId: "pi",
    startDate: iso("2026-02-23"),
    endDate: iso("2026-03-06"),
    report: { velocity: 8, completedItems: 2, totalItems: 3 },
  }),
  interval({
    id: "S",
    number: 4,
    name: "Sprint S",
    status: "ACTIVE",
    parentId: "pi",
    startDate: iso("2026-03-09"),
    endDate: iso("2026-03-20"),
  }),
];

export const CHANGES = [
  // i9 carried over from V into S after V started.
  { workItemId: "i9", from: "V", to: "S", at: "2026-03-09T10:00:00.000Z" },
  // i10 added to S after S started.
  { workItemId: "i10", from: null, to: "S", at: "2026-03-10T10:00:00.000Z" },
];

export const OBJECTIVES = [
  { id: "o1", title: "Ship it", status: "IN_PROGRESS", progress: 40, intervalId: "pi", committed: true },
];

export const LINKS = [
  {
    id: "l1",
    type: "BLOCKS",
    sourceItemId: "i3",
    targetItemId: "i10",
    sourceTicketNumber: 3,
    sourceTitle: "Bravo late",
    targetTicketNumber: 10,
    targetTitle: "Alpha added",
    createdAt: "2026-03-10T09:00:00.000Z",
  },
];

const STORY = { id: "wt-story", key: "story", name: "Story", color: "#3b82f6" };
const BUG = { id: "wt-bug", key: "bug", name: "Bug", color: "#ef4444" };

export type FixtureItem = { id: string; teamId: string | null } & Record<string, unknown>;

export const mkItem = (over: { id: string } & Record<string, unknown>): FixtureItem => ({
  title: `Item ${String(over.id)}`,
  columnKey: "todo",
  priority: "MEDIUM",
  storyPoints: null,
  completedAt: null,
  actualStart: null,
  dueDate: null,
  intervalId: null,
  assigneeId: null,
  teamId: null,
  createdById: "u1",
  workCategory: "BUSINESS",
  workItemType: STORY,
  tags: [],
  customFields: {},
  createdAt: "2026-02-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
  ...over,
});

const NOW = FROZEN_NOW.toISOString();

export const ITEMS = [
  mkItem({ id: "i1", ticketNumber: 1, title: "Alpha done", teamId: "tA", assigneeId: "u1", columnKey: "done", priority: "HIGH", intervalId: "S", completedAt: NOW, updatedAt: "2026-03-11T08:00:00.000Z" }),
  mkItem({ id: "i2", ticketNumber: 2, title: "Alpha doing", teamId: "tA", assigneeId: "u1", columnKey: "doing", priority: "LOW", updatedAt: "2026-03-10T08:00:00.000Z" }),
  mkItem({ id: "i3", ticketNumber: 3, title: "Bravo late", teamId: "tB", columnKey: "todo", priority: "CRITICAL", intervalId: "S", dueDate: iso("2026-03-10"), workItemType: BUG, updatedAt: "2026-03-09T08:00:00.000Z" }),
  mkItem({ id: "i4", ticketNumber: 4, title: "Shared doing", assigneeId: "u1", columnKey: "doing", priority: "MEDIUM", intervalId: "S", updatedAt: "2026-03-08T08:00:00.000Z" }),
  mkItem({ id: "i5", ticketNumber: 5, title: "Bravo done late", assigneeId: "u2", columnKey: "done", priority: "LOW", intervalId: "S", dueDate: iso("2026-03-10"), completedAt: NOW, workItemType: BUG, updatedAt: "2026-03-07T08:00:00.000Z" }),
  mkItem({ id: "i6", ticketNumber: 6, title: "Nobody done", assigneeId: "u3", columnKey: "done", priority: "MEDIUM", completedAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-03-06T08:00:00.000Z" }),
  mkItem({ id: "i7", ticketNumber: 7, title: "Nobody todo", columnKey: "todo", priority: "HIGH", intervalId: "S", updatedAt: "2026-03-05T08:00:00.000Z" }),
  mkItem({ id: "i8", ticketNumber: 8, title: "Alpha in C", teamId: "tA", columnKey: "done", priority: "CRITICAL", intervalId: "C", completedAt: "2026-02-10T00:00:00.000Z", updatedAt: "2026-02-10T00:00:00.000Z" }),
  mkItem({ id: "i9", ticketNumber: 9, title: "Alpha carried", teamId: "tA", columnKey: "todo", priority: "MEDIUM", intervalId: "S", updatedAt: "2026-03-04T08:00:00.000Z" }),
  mkItem({ id: "i10", ticketNumber: 10, title: "Alpha added", teamId: "tA", columnKey: "todo", priority: "LOW", intervalId: "S", updatedAt: "2026-03-03T08:00:00.000Z" }),
];

/** Everything the board reads, by URL. Override any piece per test. */
export interface FixtureReplies {
  board: Record<string, unknown>;
  items: unknown[];
  teams: unknown;
  members: unknown[];
  intervals: unknown[];
  myLayout: unknown;
}

export const defaultReplies = (): FixtureReplies => ({
  board: mkBoard(),
  items: ITEMS,
  teams: TEAMS,
  members: MEMBERS,
  intervals: INTERVALS,
  myLayout: null,
});

/**
 * The body for one URL, or a Response for a forced status. Unknown URLs get
 * `[]`.
 */
export function replyFor(url: string, r: FixtureReplies): unknown {
  const path = url.split("?")[0];
  if (path.endsWith("/my-layout")) return { layout: r.myLayout };
  if (path.endsWith("/statuses")) return COLUMNS.map(({ key, name, category }) => ({ key, name, category }));
  if (path.endsWith("/teams")) return r.teams;
  if (path.endsWith("/members")) return r.members;
  if (path.endsWith("/interval-changes")) return { changes: CHANGES, truncated: false };
  if (path.endsWith("/work-item-links")) return LINKS;
  if (path.endsWith("/objectives")) return OBJECTIVES;
  if (path.endsWith("/intervals")) return r.intervals;
  if (path.endsWith("/work-items")) return r.items;
  if (/\/boards\/[^/]+$/.test(path)) return r.board;
  if (path.endsWith("/boards")) return [r.board];
  return [];
}

/** React 19 client ids, normalised so a snapshot does not depend on mount order. */
export const normaliseIds = (html: string) =>
  html.replace(/_[rR]_[0-9a-zA-Z]+_|[:«][rR][0-9a-zA-Z]+[:»]/g, "_ID_");
