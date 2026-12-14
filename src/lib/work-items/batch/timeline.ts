/**
 * The draft plan's timeline, as pure layout: which rows get a bar or a
 * diamond, the axis, the PI and sprint bands, and the marks. The Timeline tab
 * only draws what this returns, so every rule is unit-tested.
 *
 * All day math is in UTC calendar days. Row dates are `YYYY-MM-DD` (stored as
 * UTC midnight); interval dates are cut to their UTC day. A day is a whole
 * number (days since 1970-01-01), and a bar covers its start day through the
 * end of its due day.
 *
 * Nothing is invented: a row with one date is a diamond on that day, not a
 * bar with a made-up start or end (unlike `plannedSpan`).
 */
import { buildTimelineTree } from "@/lib/boards/timeline-tree";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { isDay } from "./validate";

export interface TimelineIntervalRef {
  id: string;
  name: string;
  kind: string;
  parentId: string | null;
  /** ISO date-time; cut to its UTC day. */
  startDate: string;
  endDate: string;
}

export type TimelineShape =
  | { kind: "bar"; start: number; end: number }
  | { kind: "diamond"; day: number }
  | { kind: "none"; reason: "no_dates" | "reversed" };

export interface TimelineLane {
  /** The row's index in the plan. */
  index: number;
  tempId: string;
  label: string;
  depth: number;
  shape: TimelineShape;
  /** The server's `dates_outside_interval` rule: start before the sprint starts, or due after it ends. */
  outsideSprint: boolean;
  /** Due after its parent row's due date. */
  dueAfterParent: boolean;
}

export interface TimelineBand {
  id: string;
  name: string;
  kind: "pi" | "sprint";
  /** Clipped to the axis. */
  start: number;
  end: number;
}

export interface TimelineModel {
  /** Inclusive day range, or null when no row is drawn. */
  axis: { start: number; end: number } | null;
  lanes: TimelineLane[];
  bands: TimelineBand[];
  noDates: TimelineLane[];
  datesToFix: TimelineLane[];
}

const MS_PER_DAY = 86_400_000;
/** Undrawn rows sort after every drawn one. */
const LAST = "9999-12-31";

/** A `YYYY-MM-DD` day as a day number, or null when it is not a real day. */
export function dayNumber(s: string | null | undefined): number | null {
  if (!s || !isDay(s)) return null;
  // Not Date.UTC: it reads years 0-99 as 1900-1999.
  return Date.parse(`${s}T00:00:00Z`) / MS_PER_DAY;
}

/** An interval date (ISO date-time) as its UTC day number. */
export function intervalDay(iso: string | null | undefined): number | null {
  return iso ? dayNumber(iso.slice(0, 10)) : null;
}

/** A day number as `YYYY-MM-DD`. */
export function dayString(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

function span(start: number | null, end: number | null): { start: number; end: number } | null {
  return start !== null && end !== null && start <= end ? { start, end } : null;
}

function shapeOf(row: BatchRowDraft): TimelineShape {
  const start = dayNumber(row.startDate);
  const due = dayNumber(row.dueDate);
  if (start !== null && due !== null) {
    return start <= due ? { kind: "bar", start, end: due } : { kind: "none", reason: "reversed" };
  }
  if (start !== null) return { kind: "diamond", day: start };
  if (due !== null) return { kind: "diamond", day: due };
  return { kind: "none", reason: "no_dates" };
}

const drawnDays = (s: TimelineShape): number[] =>
  s.kind === "bar" ? [s.start, s.end] : s.kind === "diamond" ? [s.day] : [];

/**
 * The PI a preview uses: `piIntervalId` only when it is an interval of this
 * project (in the refs) of kind PROGRAM_INCREMENT; otherwise none.
 */
export function validPi(intervals: readonly TimelineIntervalRef[], piIntervalId: string | null): TimelineIntervalRef | null {
  if (!piIntervalId) return null;
  return intervals.find((i) => i.id === piIntervalId && i.kind === "PROGRAM_INCREMENT") ?? null;
}

export function timelineModel(
  rows: readonly BatchRowDraft[],
  intervals: readonly TimelineIntervalRef[],
  piIntervalId: string | null,
): TimelineModel {
  const shapes = rows.map(shapeOf);

  // Parent links only through a tempId that names exactly one other row.
  const indexByTemp = new Map<string, number[]>();
  rows.forEach((r, i) => indexByTemp.set(r.tempId, [...(indexByTemp.get(r.tempId) ?? []), i]));
  const parentIndex = rows.map((r, i) => {
    if (!r.parent || !("tempId" in r.parent)) return null;
    const hits = indexByTemp.get(r.parent.tempId) ?? [];
    return hits.length === 1 && hits[0] !== i ? hits[0] : null;
  });

  // Tree order: ids are row indexes, since a draft may repeat a tempId.
  const nodes = rows.map((_, i) => {
    const s = shapes[i];
    const first = s.kind === "bar" ? s.start : s.kind === "diamond" ? s.day : null;
    return {
      id: String(i),
      parentId: parentIndex[i] === null ? null : String(parentIndex[i]),
      startDate: first === null ? null : dayString(first),
      createdAt: LAST,
      sortOrder: i,
    };
  });
  const { treeRows } = buildTimelineTree(nodes, new Set());
  const order = treeRows.map((t) => ({ index: Number(t.item.id), depth: t.depth }));
  // Rows the tree never reached (a parent loop) follow as roots, in row order.
  const reached = new Set(order.map((o) => o.index));
  rows.forEach((_, i) => {
    if (!reached.has(i)) order.push({ index: i, depth: 0 });
  });

  const byId = new Map(intervals.map((i) => [i.id, i]));
  const lanes: TimelineLane[] = order.map(({ index, depth }) => {
    const row = rows[index];
    const shape = shapes[index];
    const sprint = row.intervalId ? byId.get(row.intervalId) : undefined;
    const start = dayNumber(row.startDate);
    const due = dayNumber(row.dueDate);
    const sprintStart = sprint ? intervalDay(sprint.startDate) : null;
    const sprintEnd = sprint ? intervalDay(sprint.endDate) : null;
    // As validate.ts: only the start is checked against the sprint's start,
    // only the due date against its end.
    const outsideSprint =
      (start !== null && sprintStart !== null && start < sprintStart) || (due !== null && sprintEnd !== null && due > sprintEnd);
    const p = parentIndex[index];
    const parentDue = p === null ? null : dayNumber(rows[p].dueDate);
    return {
      index,
      tempId: row.tempId,
      label: (row.title ?? "").trim() || `Untitled row ${index + 1}`,
      depth,
      shape,
      outsideSprint,
      dueAfterParent: due !== null && parentDue !== null && due > parentDue,
    };
  });

  // Axis: the PI's dates widened to every drawn row, else the rows' span.
  const drawn = shapes.flatMap(drawnDays);
  const pi = validPi(intervals, piIntervalId);
  const piSpan = pi ? span(intervalDay(pi.startDate), intervalDay(pi.endDate)) : null;
  let axis: TimelineModel["axis"] = null;
  if (drawn.length > 0) {
    const lo = Math.min(...drawn);
    const hi = Math.max(...drawn);
    axis = piSpan ? { start: Math.min(piSpan.start, lo), end: Math.max(piSpan.end, hi) } : { start: lo, end: hi };
  }

  // Bands: the PI and its sprints, or with no PI the intervals the rows name.
  const bands: TimelineBand[] = [];
  if (axis) {
    const candidates: { i: TimelineIntervalRef; kind: "pi" | "sprint" }[] = pi
      ? [{ i: pi, kind: "pi" }, ...intervals.filter((i) => i.parentId === pi.id).map((i) => ({ i, kind: "sprint" as const }))]
      : [...new Set(rows.map((r) => r.intervalId).filter((id): id is string => !!id))]
          .map((id) => byId.get(id))
          .filter((i): i is TimelineIntervalRef => !!i)
          .map((i) => ({ i, kind: "sprint" as const }));
    for (const { i, kind } of candidates) {
      const s = span(intervalDay(i.startDate), intervalDay(i.endDate));
      if (!s || s.end < axis.start || s.start > axis.end) continue;
      bands.push({ id: i.id, name: i.name, kind, start: Math.max(s.start, axis.start), end: Math.min(s.end, axis.end) });
    }
    bands.sort((a, b) => (a.kind === b.kind ? a.start - b.start : a.kind === "pi" ? -1 : 1));
  }

  const inRowOrder = [...lanes].sort((a, b) => a.index - b.index);
  return {
    axis,
    lanes,
    bands,
    noDates: inRowOrder.filter((l) => l.shape.kind === "none" && l.shape.reason === "no_dates"),
    datesToFix: inRowOrder.filter((l) => l.shape.kind === "none" && l.shape.reason === "reversed"),
  };
}
