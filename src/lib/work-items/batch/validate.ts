/**
 * The checks on a batch of planned work items: one pure function, used by the
 * server (which decides what blocks a commit) and by the browser (hints while
 * typing only). No database, no Node APIs: the server loads `refs` and passes
 * them in (refs.server.ts).
 *
 * Errors block a commit. Warnings need one tick from the person reviewing;
 * the server's `reviewHash` (review-hash.server.ts) covers them, so a warning
 * that appears after the review sends the person back to review.
 */
import {
  BATCH_HOURS_MAX,
  BATCH_MAX_ROWS,
  BATCH_POINTS_MAX,
  BATCH_TITLE_MAX,
  type BatchFinding,
  type BatchRowDraft,
} from "@/lib/openapi/schemas/work-item-batch";
import { requiresInterval, INTERVAL_REQUIRED_MESSAGE } from "@/lib/work-items/interval-required";
import { TEAM_NOT_IN_PROJECT_MESSAGE } from "@/lib/teams/team-messages";
import { isProgramIncrement } from "@/lib/intervals/pi-lifecycle";

export type Priority = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export interface RefType {
  id: string;
  key: string;
  name: string;
  defaultParentTypeKey: string | null;
  /** False for a type valid by id only (a built-in of another sector): never matched by name. */
  nameable?: boolean;
}

export interface RefInterval {
  id: string;
  kind: string;
  parentId: string | null;
  status: string;
  /** YYYY-MM-DD */
  startDate: string;
  /** YYYY-MM-DD */
  endDate: string;
}

/** What the checks compare rows against. Everything is this project's. */
export interface BatchRefs {
  /** The org's own types and the built-ins of the project's sector. */
  types: readonly RefType[];
  /** The project's teams, with the user ids on each. */
  teams: readonly { id: string; memberUserIds: readonly string[] }[];
  /** User ids of the project's current members. */
  projectMemberIds: readonly string[];
  /** Of the user ids the rows name, those that are assignable members of the org. */
  orgMemberIds: readonly string[];
  /** The project's intervals the caller may read (none without sprint access). */
  intervals: readonly RefInterval[];
  /** Whether the project has any interval (the Story/Feature rule applies only then). */
  projectHasIntervals: boolean;
  /** Existing label names among the rows' tags (any spelling). */
  labels: readonly string[];
  /** Existing items the rows name as parents, that the caller can read in this project. */
  parents: readonly { id: string; workItemTypeId: string }[];
  /**
   * Type id -> the status a new item of that type starts in, or null when the
   * project has no live status for it. Server only; the browser leaves it out.
   */
  initialStatus?: Readonly<Record<string, string | null>>;
}

export interface BatchInput {
  piIntervalId: string | null;
  rows: readonly BatchRowDraft[];
}

/** One row exactly as a commit writes it. Only rows with no error get one. */
export interface PlannedRow {
  tempId: string;
  workItemTypeId: string;
  title: string;
  description: string;
  parent: { tempId: string } | { itemId: string } | null;
  teamId: string | null;
  assigneeIds: string[];
  tags: string[];
  intervalId: string | null;
  startDate: string | null;
  dueDate: string | null;
  storyPoints: number | null;
  /** Seconds. */
  originalEstimate: number | null;
  priority: Priority;
  /** The starting status; null when the browser checks (no refs.initialStatus). */
  columnKey: string | null;
}

export interface BatchCheck {
  findings: BatchFinding[];
  /** Every row, in input order, when there is no error; otherwise the rows that had none. */
  plan: PlannedRow[];
  hasErrors: boolean;
}

/** A tag's identity: labels are unique by lower-cased, trimmed name. */
export const tagFold = (name: string) => name.trim().toLowerCase();

/** Tags as written: trimmed, empty dropped, one per spelling-insensitive name, first spelling kept. */
export function cleanTags(tags: readonly string[] | undefined): string[] {
  const byFold = new Map<string, string>();
  for (const raw of tags ?? []) {
    const name = raw.trim();
    if (name && !byFold.has(name.toLowerCase())) byFold.set(name.toLowerCase(), name);
  }
  return [...byFold.values()];
}

export type TypeMatch =
  | { kind: "one"; type: RefType }
  | { kind: "none" }
  | { kind: "many"; matches: RefType[] };

/**
 * A type by name or key, ignoring case and spaces at either end. "Feature"
 * finds the org's custom Feature and the sector's built-in feature alike; when
 * both exist the name is ambiguous and the person picks one.
 */
export function resolveTypeName(name: string, types: readonly RefType[]): TypeMatch {
  const want = name.trim().toLowerCase();
  if (!want) return { kind: "none" };
  const matches = types.filter((t) => t.nameable !== false && (t.name.toLowerCase() === want || t.key.toLowerCase() === want));
  if (matches.length === 1) return { kind: "one", type: matches[0] };
  if (matches.length === 0) return { kind: "none" };
  return { kind: "many", matches };
}

/**
 * What a save stores: repeated assignees removed, and a `typeName` that names
 * exactly one type replaced by that type's id, so a commit never resolves
 * names again. A name that matches none or several stays, and the checks
 * report it.
 */
export function normalizeRowsForSave(rows: readonly BatchRowDraft[], types: readonly RefType[]): BatchRowDraft[] {
  return rows.map((row) => {
    const out: BatchRowDraft = { ...row };
    if (out.assigneeIds) out.assigneeIds = [...new Set(out.assigneeIds)];
    if (!out.workItemTypeId && out.typeName) {
      const m = resolveTypeName(out.typeName, types);
      if (m.kind === "one") {
        out.workItemTypeId = m.type.id;
        delete out.typeName;
      }
    } else if (out.workItemTypeId && out.typeName !== undefined) {
      delete out.typeName;
    }
    return out;
  });
}

/**
 * Rows ordered so every parent comes before its children (depth first by
 * level, input order within a level). Rows in a loop or under an unknown
 * parent are never passed here: the checks reject them first.
 */
export function depthOrder<R extends { tempId: string; parent: { tempId: string } | { itemId: string } | null }>(rows: readonly R[]): R[] {
  const byId = new Map(rows.map((r) => [r.tempId, r]));
  const depth = new Map<string, number>();
  const depthOf = (r: R, seen: Set<string>): number => {
    const known = depth.get(r.tempId);
    if (known !== undefined) return known;
    let d = 0;
    if (r.parent && "tempId" in r.parent) {
      const p = byId.get(r.parent.tempId);
      if (p && !seen.has(p.tempId)) d = depthOf(p, new Set(seen).add(r.tempId)) + 1;
    }
    depth.set(r.tempId, d);
    return d;
  };
  for (const r of rows) depthOf(r, new Set());
  return rows
    .map((r, i) => ({ r, i, d: depth.get(r.tempId)! }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.r);
}

/** A real calendar day in `YYYY-MM-DD` form (the schema checks only the pattern). */
export const isDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const typeLabel = (t: RefType) => t.name;

export function validateBatch(batch: BatchInput, refs: BatchRefs): BatchCheck {
  const findings: BatchFinding[] = [];
  const err = (f: Omit<BatchFinding, "level">) => findings.push({ ...f, level: "error" });
  const warn = (f: Omit<BatchFinding, "level">) => findings.push({ ...f, level: "warning" });

  const rows = batch.rows;
  if (rows.length === 0) err({ field: "rows", code: "empty", message: "Add at least one item." });
  if (rows.length > BATCH_MAX_ROWS) {
    err({ field: "rows", code: "too_many_rows", message: `A plan can hold at most ${BATCH_MAX_ROWS} items. Split it into smaller plans.` });
  }

  const typeById = new Map(refs.types.map((t) => [t.id, t]));
  const typeByKey = new Map(refs.types.map((t) => [t.key, t]));
  const intervalById = new Map(refs.intervals.map((i) => [i.id, i]));
  const teamById = new Map(refs.teams.map((t) => [t.id, t]));
  const projectMembers = new Set(refs.projectMemberIds);
  const orgMembers = new Set(refs.orgMemberIds);
  const knownTags = new Set(refs.labels.map(tagFold));
  const parentById = new Map(refs.parents.map((p) => [p.id, p]));

  // The chosen PI.
  let pi: RefInterval | null = null;
  if (batch.piIntervalId) {
    const found = intervalById.get(batch.piIntervalId);
    if (!found) {
      err({ field: "piIntervalId", code: "pi_not_found", message: "The PI was deleted or isn't in this project. Pick another." });
    } else if (!isProgramIncrement(found.kind)) {
      err({ field: "piIntervalId", code: "pi_not_a_pi", message: "That interval isn't a Program Increment. Pick a PI." });
    } else {
      pi = found;
    }
  }

  // tempIds: unique.
  const count = new Map<string, number>();
  for (const r of rows) count.set(r.tempId, (count.get(r.tempId) ?? 0) + 1);
  const reportedDup = new Set<string>();
  for (const r of rows) {
    if (count.get(r.tempId)! > 1 && !reportedDup.has(r.tempId)) {
      reportedDup.add(r.tempId);
      err({ tempId: r.tempId, field: "tempId", code: "duplicate_temp_id", message: "Two rows have the same id. Remove one." });
    }
  }
  const rowById = new Map(rows.map((r) => [r.tempId, r]));

  // Loops among the batch's own rows (an existing item can't be under a new one).
  const inLoop = new Set<string>();
  for (const r of rows) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: BatchRowDraft | undefined = r;
    while (cur && cur.parent && "tempId" in cur.parent) {
      if (onPath.has(cur.tempId)) break;
      onPath.add(cur.tempId);
      path.push(cur.tempId);
      const next = rowById.get(cur.parent.tempId);
      if (!next) break;
      if (next.tempId === r.tempId) {
        for (const id of path) inLoop.add(id);
        break;
      }
      cur = next;
    }
  }

  const rowErrors = new Set<string>();
  const nestingPairs = new Set<string>();
  const titleKeys = new Set<string>();
  const plan: PlannedRow[] = [];

  for (const r of rows) {
    const before = findings.filter((f) => f.level === "error").length;
    const at = { tempId: r.tempId };

    // Title.
    const title = (r.title ?? "").trim();
    if (!title) err({ ...at, field: "title", code: "title_required", message: "Give this item a title." });
    else if (title.length > BATCH_TITLE_MAX) {
      err({ ...at, field: "title", code: "title_too_long", message: `Titles can be at most ${BATCH_TITLE_MAX} characters.` });
    }

    // Type.
    let type: RefType | undefined;
    if (r.workItemTypeId) {
      type = typeById.get(r.workItemTypeId);
      if (!type) err({ ...at, field: "workItemTypeId", code: "type_unknown", message: "That type isn't available in this project. Pick another." });
    } else if (r.typeName) {
      const m = resolveTypeName(r.typeName, refs.types);
      if (m.kind === "one") type = m.type;
      else {
        const choices = (m.kind === "many" ? m.matches : refs.types.filter((t) => t.nameable !== false)).map(typeLabel).join(", ");
        err({
          ...at,
          field: "typeName",
          code: m.kind === "many" ? "type_name_ambiguous" : "type_name_unknown",
          message: m.kind === "many"
            ? `"${r.typeName}" matches more than one type: ${choices}. Pick one.`
            : `No type is called "${r.typeName}". Choose from: ${choices}.`,
          detail: r.typeName,
        });
      }
    } else {
      err({ ...at, field: "workItemTypeId", code: "type_required", message: "Pick a type." });
    }

    // Interval.
    const intervalId = r.intervalId ?? null;
    let interval: RefInterval | undefined;
    if (intervalId) {
      interval = intervalById.get(intervalId);
      if (!interval) {
        err({ ...at, field: "intervalId", code: "interval_not_found", message: "That sprint isn't in this project, or you can't see sprints here." });
      } else if (pi && interval.id !== pi.id && interval.parentId !== pi.id) {
        err({ ...at, field: "intervalId", code: "interval_outside_pi", message: "That sprint isn't part of the chosen PI." });
      }
    } else if (type && refs.projectHasIntervals && requiresInterval(type.key)) {
      err({ ...at, field: "intervalId", code: "interval_required", message: INTERVAL_REQUIRED_MESSAGE });
    }

    // Team and people.
    const teamId = r.teamId ?? null;
    const team = teamId ? teamById.get(teamId) : undefined;
    if (teamId && !team) err({ ...at, field: "teamId", code: "team_not_in_project", message: TEAM_NOT_IN_PROJECT_MESSAGE });
    const assigneeIds = [...new Set(r.assigneeIds ?? [])];
    for (const id of assigneeIds) {
      if (!orgMembers.has(id)) {
        err({ ...at, field: "assigneeIds", code: "assignee_not_in_org", message: "Someone assigned here isn't a member of this organization.", detail: id });
      } else if (team && !team.memberUserIds.includes(id)) {
        warn({ ...at, field: "assigneeIds", code: "assignee_not_in_team", message: "Someone assigned here isn't on the chosen team.", detail: id });
      } else if (!projectMembers.has(id)) {
        warn({ ...at, field: "assigneeIds", code: "assignee_not_in_project", message: "Someone assigned here isn't a member of this project.", detail: id });
      }
    }

    // Dates.
    const startDate = r.startDate ?? null;
    const dueDate = r.dueDate ?? null;
    const startOk = !startDate || isDay(startDate);
    const dueOk = !dueDate || isDay(dueDate);
    if (!startOk) err({ ...at, field: "startDate", code: "date_invalid", message: "That start date isn't a real day." });
    if (!dueOk) err({ ...at, field: "dueDate", code: "date_invalid", message: "That due date isn't a real day." });
    if (startDate && dueDate && startOk && dueOk && startDate > dueDate) {
      err({ ...at, field: "startDate", code: "dates_reversed", message: "The start date is after the due date." });
    }
    if (interval) {
      if ((startDate && startOk && startDate < interval.startDate) || (dueDate && dueOk && dueDate > interval.endDate)) {
        warn({ ...at, field: "dueDate", code: "dates_outside_interval", message: "The dates fall outside the sprint's dates.", detail: `${interval.startDate}..${interval.endDate}` });
      }
      if (interval.status === "COMPLETED") {
        warn({ ...at, field: "intervalId", code: "interval_completed", message: "That sprint is already completed.", detail: interval.id });
      }
    }

    // Estimates.
    const points = r.storyPoints ?? null;
    if (points !== null && (!Number.isInteger(points) || points < 0 || points > BATCH_POINTS_MAX)) {
      err({ ...at, field: "storyPoints", code: "points_out_of_range", message: `Story points must be a whole number from 0 to ${BATCH_POINTS_MAX}.` });
    }
    const hours = r.estimateHours ?? null;
    if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > BATCH_HOURS_MAX)) {
      err({ ...at, field: "estimateHours", code: "hours_out_of_range", message: `Hours must be from 0 to ${BATCH_HOURS_MAX}.` });
    }
    if (type && /(^|\.)story$/i.test(type.key) && points === null && hours === null) {
      warn({ ...at, field: "storyPoints", code: "story_without_estimate", message: "This Story has no estimate." });
    }

    // Parent.
    const parent = r.parent ?? null;
    let parentType: RefType | undefined;
    if (parent && "tempId" in parent) {
      const p = rowById.get(parent.tempId);
      if (parent.tempId === r.tempId) {
        err({ ...at, field: "parent", code: "parent_self", message: "An item can't be its own parent." });
      } else if (!p) {
        err({ ...at, field: "parent", code: "parent_unknown", message: "The parent row isn't in this plan." });
      } else if (inLoop.has(r.tempId)) {
        err({ ...at, field: "parent", code: "parent_loop", message: "These items are each other's parents. Break the loop." });
      } else {
        parentType = p.workItemTypeId ? typeById.get(p.workItemTypeId) : p.typeName ? oneType(p.typeName, refs.types) : undefined;
      }
    } else if (parent && "itemId" in parent) {
      const p = parentById.get(parent.itemId);
      if (!p) err({ ...at, field: "parent", code: "parent_not_found", message: "The parent item wasn't found in this project." });
      else parentType = typeById.get(p.workItemTypeId);
    }
    if (type?.defaultParentTypeKey && parentType && parentType.key !== type.defaultParentTypeKey) {
      const pair = `${type.id}>${parentType.id}`;
      if (!nestingPairs.has(pair)) {
        nestingPairs.add(pair);
        const usual = typeByKey.get(type.defaultParentTypeKey);
        warn({
          ...at,
          field: "parent",
          code: "unusual_nesting",
          message: `${type.name} items usually sit under ${usual?.name ?? type.defaultParentTypeKey} items, not ${parentType.name} items.`,
          detail: pair,
        });
      }
    }

    // Same title twice under the same parent.
    if (title) {
      const under = !parent ? "-" : "tempId" in parent ? `t:${parent.tempId}` : `i:${parent.itemId}`;
      const key = `${under}|${title.toLowerCase()}`;
      if (titleKeys.has(key)) {
        warn({ ...at, field: "title", code: "duplicate_title", message: "Another item with this title has the same parent.", detail: title.toLowerCase() });
      }
      titleKeys.add(key);
    }

    // Tags that don't exist yet.
    const tags = cleanTags(r.tags);
    for (const t of tags) {
      if (!knownTags.has(tagFold(t))) {
        warn({ ...at, field: "tags", code: "new_tag", message: `Will create a new tag "${t}".`, detail: tagFold(t) });
      }
    }

    // Starting status (server only).
    let columnKey: string | null = null;
    if (type && refs.initialStatus) {
      columnKey = refs.initialStatus[type.id] ?? null;
      if (!columnKey) {
        err({ ...at, field: "workItemTypeId", code: "no_initial_status", message: "This project has no status a new item of this type can start in." });
      }
    }

    const after = findings.filter((f) => f.level === "error").length;
    if (after > before || count.get(r.tempId)! > 1) {
      rowErrors.add(r.tempId);
      continue;
    }
    plan.push({
      tempId: r.tempId,
      workItemTypeId: type!.id,
      title,
      description: r.description ?? "",
      parent,
      teamId,
      assigneeIds,
      tags,
      intervalId,
      startDate,
      dueDate,
      storyPoints: points,
      originalEstimate: hours === null ? null : Math.round(hours * 3600),
      priority: r.priority ?? "MEDIUM",
      columnKey,
    });
  }

  const hasErrors = findings.some((f) => f.level === "error");
  return { findings, plan, hasErrors };
}

function oneType(name: string, types: readonly RefType[]): RefType | undefined {
  const m = resolveTypeName(name, types);
  return m.kind === "one" ? m.type : undefined;
}
