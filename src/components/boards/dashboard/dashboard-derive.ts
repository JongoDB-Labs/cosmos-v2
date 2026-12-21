/**
 * Every number a DASHBOARD-family board shows, derived in one place.
 *
 * `dashboard-view.tsx` used to compute these inline in its own `useMemo`s, and
 * then compute the bag its saved widgets read from the results. That made the
 * view the only thing that could produce a widget's input — so the only way to
 * test a widget against real data was to mount the whole board. Pulled out as
 * plain functions, the stock panels and the widget bag call the same code, and
 * a test can feed the bag from what the REAL work-items route returned (see
 * `widgets/all-widgets.db.test.tsx`).
 *
 * Client-safe: no Prisma, no server-only imports.
 */
import type { BoardColumn, Interval, OrgMember, WorkItem } from "@/types/models";
import { burndown } from "@/lib/intervals/burndown";
import { defaultCeremonyInterval } from "@/lib/intervals/ceremony-intervals";
import { isProgramIncrement } from "@/lib/intervals/pi-lifecycle";
import { sprintTrend } from "@/lib/intervals/sprint-trend";
import { workTypeMix } from "@/lib/dashboard/delivery-metrics";
import type { StatusColumn } from "@/lib/boards/project-statuses";
import type { IntervalPick } from "@/lib/query/interval-pick";
import { isWorkItemResolved } from "@/lib/work-items/done-state";
import {
  widgetMetricLabel,
  type BoardWidgetData,
  type WidgetIntervalSpan,
  type WidgetMetricKey,
  type WidgetSeriesPoint,
  type WidgetTimePoint,
  type WidgetVelocityPoint,
} from "@/lib/boards/widget-data";
import { assigneeLabel, workloadBuckets } from "./workload";
import { toDeliveryItems } from "./delivery-panels";
import { dayKey, localDayKey } from "./widgets/widget-parts";

export const CATEGORY_COLORS: Record<string, string> = {
  TODO: "#6b7280",
  IN_PROGRESS: "#3b82f6",
  DONE: "#22c55e",
  CANCELLED: "#ef4444",
};

export const PRIORITY_COLORS: Record<string, string> = {
  CRITICAL: "#ef4444",
  HIGH: "#f97316",
  MEDIUM: "#3b82f6",
  LOW: "#6b7280",
};

/** Status key → workflow category. */
export function categoryMapOf(columns: BoardColumn[]): Map<string, string> {
  return new Map(columns.map((c) => [c.key, c.category]));
}

/** User id → display name, falling back to the email, then "Unknown". */
export function memberNamesOf(members: OrgMember[]): Map<string, string> {
  return new Map(
    members.map((m) => [m.userId, m.user?.displayName ?? m.user?.email ?? "Unknown"]),
  );
}

// ── The Current sprint tab's scope (USMCPO-64, F1) ─────────────────────────

/**
 * One sprint's items. The same array when `sprintId` is null, so memos
 * downstream can reuse their work.
 */
export function inSprint(items: WorkItem[], sprintId: string | null): WorkItem[] {
  if (sprintId === null) return items;
  return items.filter((i) => i.intervalId === sprintId);
}

/**
 * What the Current sprint tab shows.
 *
 * - `noAccess`: the viewer can't read intervals; no sprint step, no burndown.
 * - `pick`: the filter picks one non-PI interval; the tab and the burndowns show it.
 * - `current`: the filter names no interval; the current sprint, by the
 *   ceremony rule (`defaultCeremonyInterval`).
 * - `none`: no interval named and the project has no non-PI interval: all items.
 * - `filter`: the filter names intervals in another way; no sprint step, and
 *   the burndowns show the current sprint within the filter.
 */
export type TabScopeKind = "noAccess" | "pick" | "current" | "none" | "filter";

export interface TabScope {
  kind: TabScopeKind;
  /** The interval every widget is narrowed to; null = no sprint step. */
  sprint: Interval | null;
  /** The interval the burndowns draw. */
  burndown: Interval | null;
}

export function tabScope(input: {
  pick: IntervalPick;
  intervals: Interval[];
  noAccess: boolean;
}): TabScope {
  const { pick, intervals, noAccess } = input;
  if (noAccess) return { kind: "noAccess", sprint: null, burndown: null };
  if (pick.kind === "pick") {
    const x = intervals.find((i) => i.id === pick.id) ?? null;
    if (x) return { kind: "pick", sprint: x, burndown: x };
  }
  const current = defaultCeremonyInterval(intervals);
  if (pick.kind !== "none") return { kind: "filter", sprint: null, burndown: current };
  if (!current) return { kind: "none", sprint: null, burndown: null };
  return { kind: "current", sprint: current, burndown: current };
}

// ── Schedule Slippage ────────────────────────────────────────────────────────

/** What the slippage rule and its list need to know about one status. */
export interface SlippageStatus {
  key: string;
  name: string;
  category?: string;
  /** Position in the workflow. */
  order: number;
}

/**
 * Status key → name, category and place in the workflow, for EVERY status an
 * item can be in.
 *
 * The board's columns alone are not enough: deleting a column keeps its status
 * and the items in it, and those items would have no category. The project's
 * statuses supply what the columns lack, and the name and order. Where both know
 * a key the COLUMN's category wins, as it does for every other number on this
 * board, so an item in "Completed" is never also late. Both lists must arrive in
 * workflow order, as the server sends them.
 */
export function slippageStatuses(
  statuses: readonly StatusColumn[],
  columns: readonly StatusColumn[],
): Map<string, SlippageStatus> {
  const lookup = new Map<string, SlippageStatus>();
  for (const s of [...statuses, ...columns]) {
    const known = lookup.get(s.key);
    if (known) known.category = s.category ?? known.category;
    else {
      lookup.set(s.key, {
        key: s.key,
        name: s.name,
        category: s.category,
        order: lookup.size,
      });
    }
  }
  return lookup;
}

/**
 * The items behind "Schedule Slippage": past their due day and still open.
 *
 * Days, not instants: a due date is a calendar day, so an item is late from the
 * reader's NEXT day on. Done and cancelled work is never late, whether or not
 * anyone recorded a finish date.
 */
export function slippedItems(
  items: WorkItem[],
  lookup: ReadonlyMap<string, SlippageStatus>,
  now: Date,
): WorkItem[] {
  const today = localDayKey(now);
  return items.filter((i) => {
    if (!i.dueDate || Number.isNaN(Date.parse(i.dueDate))) return false;
    if (dayKey(i.dueDate) >= today) return false;
    const status = lookup.get(i.columnKey);
    return !isWorkItemResolved(i, status ? [status] : []);
  });
}

export interface SlippageGroup {
  /** The status key, or null for the group of items whose status is unknown. */
  key: string | null;
  name: string;
  rows: WorkItem[];
}

/**
 * Slipped items by status, in workflow order, the longest overdue first in
 * each. Items in a status nothing describes go last, under "Other", so the
 * groups always add up to the card.
 */
export function groupSlipped(
  rows: WorkItem[],
  lookup: ReadonlyMap<string, SlippageStatus>,
): SlippageGroup[] {
  const byKey = new Map<string | null, WorkItem[]>();
  for (const row of rows) {
    const key = lookup.has(row.columnKey) ? row.columnKey : null;
    const group = byKey.get(key);
    if (group) group.push(row);
    else byKey.set(key, [row]);
  }
  const orderOf = (key: string | null) =>
    key === null ? Infinity : lookup.get(key)!.order;
  return [...byKey]
    .sort(([a], [b]) => orderOf(a) - orderOf(b))
    .map(([key, group]) => ({
      key,
      name: key === null ? "Other" : lookup.get(key)!.name,
      rows: group.sort(
        (a, b) =>
          dayKey(a.dueDate!).localeCompare(dayKey(b.dueDate!)) ||
          a.ticketNumber - b.ticketNumber,
      ),
    }));
}

/**
 * The rows behind the four headline counts — the ONE place their rules live.
 * Combined's Overview and each By team panel (USMCPO-58 1c) both read it, so
 * a count and the list it opens cannot disagree. `overdue` keeps the metric
 * key's name (saved in widget configs); its label is "Schedule Slippage".
 */
export interface OverviewRows {
  all: WorkItem[];
  completed: WorkItem[];
  inProgress: WorkItem[];
  overdue: WorkItem[];
}

/** The `overdue` card's label. */
export const SLIPPAGE_LABEL = widgetMetricLabel("overdue");

/** A drill-down's title per list: its card's words, in Combined and By team. */
export const OVERVIEW_LIST_LABEL: Record<keyof OverviewRows, string> = {
  all: "All items",
  completed: "Completed",
  inProgress: "In Progress",
  overdue: SLIPPAGE_LABEL,
};

export function overviewRows(
  items: WorkItem[],
  categories: Map<string, string>,
  lookup: ReadonlyMap<string, SlippageStatus>,
  now: Date,
): OverviewRows {
  const completed: WorkItem[] = [];
  const inProgress: WorkItem[] = [];
  for (const i of items) {
    const cat = categories.get(i.columnKey);
    if (cat === "DONE") completed.push(i);
    if (cat === "IN_PROGRESS") inProgress.push(i);
  }
  return { all: items, completed, inProgress, overdue: slippedItems(items, lookup, now) };
}

/** The four headline counts. `now` is passed in so one pass uses one instant. */
export function dashboardMetrics(
  items: WorkItem[],
  categories: Map<string, string>,
  lookup: ReadonlyMap<string, SlippageStatus>,
  now: Date,
): Record<WidgetMetricKey, number> {
  return metricsOf(overviewRows(items, categories, lookup, now));
}

/** The four headline counts of rows already built: each count is its list's length. */
export function metricsOf(rows: OverviewRows): Record<WidgetMetricKey, number> {
  return {
    total: rows.all.length,
    completed: rows.completed.length,
    inProgress: rows.inProgress.length,
    // The key is saved in widget configs, so it keeps its old name.
    overdue: rows.overdue.length,
  };
}

/** Items per workflow category, in first-seen order. */
export function statusSeries(
  items: WorkItem[],
  categories: Map<string, string>,
): Array<Required<WidgetSeriesPoint>> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const cat = categories.get(item.columnKey) ?? "TODO";
    counts[cat] = (counts[cat] ?? 0) + 1;
  }
  return Object.entries(counts).map(([name, value]) => ({
    name: name.replace("_", " "),
    value,
    color: CATEGORY_COLORS[name] ?? "#6b7280",
  }));
}

/** Items per priority, always all four buckets, most urgent first. */
export function prioritySeries(items: WorkItem[]): Array<Required<WidgetSeriesPoint>> {
  const counts: Record<string, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const item of items) {
    counts[item.priority] = (counts[item.priority] ?? 0) + 1;
  }
  return Object.entries(counts).map(([name, value]) => ({
    name: titleCase(name),
    value,
    color: PRIORITY_COLORS[name] ?? "#6b7280",
  }));
}

/**
 * The burndown of the sprint in flight, via the SHARED computation.
 *
 * NOT `.find(s => s.status === "ACTIVE")`: a Program Increment is ACTIVE for as
 * long as any sprint inside it runs, and the API orders it above its sprints,
 * so that find returns the PI — which holds no work of its own. Same picker as
 * the ceremony boards.
 */
export function activeBurndown(
  items: WorkItem[],
  intervals: Interval[],
  categories: Map<string, string>,
  today: Date,
): WidgetTimePoint[] {
  const active = defaultCeremonyInterval(intervals);
  if (!active) return [];

  const series = burndown({
    start: new Date(active.startDate),
    end: new Date(active.endDate),
    today,
    unit: "count",
    items: items
      .filter((i) => i.intervalId === active.id)
      .map((i) => ({
        id: i.id,
        storyPoints: i.storyPoints ?? null,
        completedAt: i.completedAt ?? null,
        done: categories.get(i.columnKey) === "DONE",
      })),
  });

  // An interval with nothing in it has no burndown to draw — empty, so the
  // chart shows its "no data" state rather than a misleading flat zero line.
  if (series.scope === 0) return [];

  // Only observed days; the module returns nulls past today precisely so no
  // caller can chart the future.
  return series.points
    .filter((p) => !p.isFuture)
    .map((p) => ({
      date: new Date(`${p.date}T00:00:00`).toLocaleDateString("default", {
        month: "short",
        day: "numeric",
      }),
      ideal: Math.round(p.ideal),
      actual: p.remaining ?? 0,
    }));
}

/**
 * Committed points as the sprint report recorded them at close.
 *
 * `report` is a JSON column, so nothing below the application guarantees its
 * shape; a sprint closed before `totalStoryPoints` was recorded has none, and
 * "not recorded" must not be drawn as zero.
 */
function committedPointsOf(report: unknown): number | null {
  if (report === null || typeof report !== "object") return null;
  const v = (report as Record<string, unknown>).totalStoryPoints;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Finished sprints, oldest first, through the same reader "Across time" uses. */
export function velocityOf(intervals: Interval[]): WidgetVelocityPoint[] {
  const reportOf = new Map(intervals.map((i) => [i.id, i.report]));
  return sprintTrend(intervals).map((p) => ({
    id: p.id,
    name: p.name,
    completed: p.velocity,
    committed: committedPointsOf(reportOf.get(p.id)),
  }));
}

/**
 * The project's sprints for the timeline: every interval except a Program
 * Increment, which CONTAINS sprints and would draw over them.
 */
export function sprintSpansOf(intervals: Interval[]): WidgetIntervalSpan[] {
  return intervals
    .filter((i) => !isProgramIncrement(i.intervalKind))
    .map((i) => ({
      id: i.id,
      name: i.name,
      startDate: i.startDate,
      endDate: i.endDate,
      status: i.status,
    }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

function titleCase(upper: string): string {
  return upper.charAt(0) + upper.slice(1).toLowerCase();
}

export interface WidgetDataInput {
  /** The board's FILTERED items — what the filter bar left on screen. */
  items: WorkItem[];
  /** The workflow that describes them (the board's own, else the project's). */
  columns: BoardColumn[];
  /** Every status of the project, archived ones included. */
  statuses: StatusColumn[];
  members: OrgMember[];
  intervals: Interval[];
  /** The interval the burndown draws (the tab's scope; see `tabScope`). */
  burndownInterval: Interval | null;
  projectKey: string;
  now: Date;
}

/**
 * Everything a saved widget may read, from the SAME filtered set the stock
 * panels use — so the filter bar narrows a custom layout exactly as it narrows
 * the default one, and every number comes from a route that already gated it.
 */
export function deriveBoardWidgetData(input: WidgetDataInput): BoardWidgetData {
  const { items, columns, statuses, members, intervals, burndownInterval, projectKey, now } = input;
  const categories = categoryMapOf(columns);
  const names = memberNamesOf(members);
  const columnName = new Map(columns.map((c) => [c.key, c.name]));

  return {
    projectKey,
    metrics: dashboardMetrics(items, categories, slippageStatuses(statuses, columns), now),
    series: {
      status: statusSeries(items, categories),
      priority: prioritySeries(items),
      assignee: workloadBuckets(items, names).map((w) => ({
        name: w.name,
        value: w.items,
      })),
      // The SHARED work-type aggregation the stock "Work Type Mix" panel uses —
      // not a second count, which is how two numbers on one screen disagree.
      type: workTypeMix(toDeliveryItems(items, columns)).byType.map((t) => ({
        name: t.name,
        value: t.count,
        color: t.color ?? undefined,
      })),
    },
    // A one-item list: `defaultCeremonyInterval` returns that item whatever its status.
    burndown: activeBurndown(items, burndownInterval ? [burndownInterval] : [], categories, now),
    rows: items.map((i) => ({
      id: i.id,
      key: `${projectKey}-${i.ticketNumber}`,
      title: i.title,
      // The column's display NAME, not its category: "In Review" is what the
      // project calls it, and the category would collapse three columns into
      // one word.
      status: columnName.get(i.columnKey) ?? i.columnKey,
      columnKey: i.columnKey,
      statusCategory: categories.get(i.columnKey) ?? "TODO",
      priority: titleCase(i.priority),
      assignee: assigneeLabel(i, names) ?? "Unassigned",
      dueDate: i.dueDate,
      startDate: i.startDate ?? null,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      completedAt: i.completedAt ?? null,
      typeKey: i.workItemType?.key ?? null,
      typeName: i.workItemType?.name ?? null,
      customFields:
        i.customFields && typeof i.customFields === "object" ? i.customFields : {},
    })),
    velocity: velocityOf(intervals),
    intervals: sprintSpansOf(intervals),
  };
}
