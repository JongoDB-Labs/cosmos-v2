/**
 * Pure helpers for the plan editor (client-safe: no Prisma, no server imports).
 *
 * The grid keeps rows in display order, and a row's parent is either another
 * row of the plan (`{ tempId }`), an existing item (`{ itemId }`) or none.
 * Indenting and outdenting only ever move a row's parent among rows ABOVE it,
 * so the display order always puts a parent before its children.
 */
import type { BatchFinding, BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import {
  BATCH_DESCRIPTION_MAX,
  BATCH_MAX_ASSIGNEES,
  BATCH_MAX_ROWS,
  BATCH_MAX_TAGS,
  BATCH_TAG_MAX,
  BATCH_TITLE_MAX,
} from "@/lib/openapi/schemas/work-item-batch";
import { matrixToObjects, parseDelimited } from "@/lib/import/parse-file";

export type Row = BatchRowDraft;

/** A new row key: short, random, and valid for the schema (letters, digits, "-", "_"). */
export function newTempId(): string {
  const bytes = new Uint8Array(9);
  globalThis.crypto.getRandomValues(bytes);
  return "r" + Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 15);
}

const parentTempId = (r: Row): string | null => (r.parent && "tempId" in r.parent ? r.parent.tempId : null);

/**
 * Each row's nesting depth for display. A row under an existing item, under a
 * row that is not in the plan, or in a loop is shown at depth 0 (the checks
 * report the loop or the unknown parent).
 */
export function rowDepths(rows: readonly Row[]): Map<string, number> {
  const byId = new Map(rows.map((r) => [r.tempId, r]));
  const out = new Map<string, number>();
  const depthOf = (r: Row, seen: Set<string>): number => {
    const known = out.get(r.tempId);
    if (known !== undefined) return known;
    const pid = parentTempId(r);
    const p = pid ? byId.get(pid) : undefined;
    const d = p && !seen.has(p.tempId) ? depthOf(p, new Set(seen).add(r.tempId)) + 1 : 0;
    out.set(r.tempId, d);
    return d;
  };
  for (const r of rows) depthOf(r, new Set());
  return out;
}

/** A blank row, under `parent` when given. */
export function blankRow(parent: Row["parent"] = null): Row {
  return { tempId: newTempId(), title: "", parent };
}

/**
 * Indent the row at `index` under the nearest row above it at the same depth
 * (its previous sibling). Nothing changes when there is none.
 */
export function indentRow(rows: readonly Row[], index: number): Row[] {
  const row = rows[index];
  if (!row) return [...rows];
  const depths = rowDepths(rows);
  const d = depths.get(row.tempId) ?? 0;
  for (let i = index - 1; i >= 0; i--) {
    const di = depths.get(rows[i].tempId) ?? 0;
    if (di < d) break; // reached the row's own parent: no sibling above
    if (di === d) {
      const next = [...rows];
      next[index] = { ...row, parent: { tempId: rows[i].tempId } };
      return next;
    }
  }
  return [...rows];
}

/**
 * Outdent the row at `index`: its parent becomes its parent's parent. A row
 * at the top, or under an existing item, does not move.
 */
export function outdentRow(rows: readonly Row[], index: number): Row[] {
  const row = rows[index];
  const pid = row ? parentTempId(row) : null;
  if (!row || !pid) return [...rows];
  const parentIndex = rows.findIndex((r) => r.tempId === pid);
  const parent = rows[parentIndex];
  const moved = { ...row, parent: parent ? (parent.parent ?? null) : null };
  if (!parent) {
    const next = [...rows];
    next[index] = moved;
    return next;
  }
  // Move the row and its children to just after its old parent's other
  // children, so the rows that were below it don't look nested under it.
  const end = subtreeEnd(rows, index);
  const block = [moved, ...rows.slice(index + 1, end)];
  const rest = [...rows.slice(0, index), ...rows.slice(end)];
  const at = subtreeEnd(rest, rest.indexOf(parent));
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/** Remove a row. Its children move up to the removed row's own parent. */
export function removeRow(rows: readonly Row[], tempId: string): Row[] {
  const gone = rows.find((r) => r.tempId === tempId);
  if (!gone) return [...rows];
  return rows
    .filter((r) => r.tempId !== tempId)
    .map((r) => (parentTempId(r) === tempId ? { ...r, parent: gone.parent ?? null } : r));
}

/**
 * The index just past the row at `index` and everything nested under it.
 * New siblings go here, so they never land between a row and its children.
 */
export function subtreeEnd(rows: readonly Row[], index: number): number {
  const row = rows[index];
  if (!row) return index + 1;
  const depths = rowDepths(rows);
  const d = depths.get(row.tempId) ?? 0;
  let end = index + 1;
  while (end < rows.length && (depths.get(rows[end].tempId) ?? 0) > d) end++;
  return end;
}

/** Insert a blank row after the row at `index` and its children, at the same parent. */
export function insertRowAfter(rows: readonly Row[], index: number): Row[] {
  const at = rows[index];
  const next = [...rows];
  next.splice(subtreeEnd(rows, index), 0, blankRow(at ? (at.parent ?? null) : null));
  return next;
}

/** Findings grouped by row; batch-wide findings under "". */
export function findingsByRow(findings: readonly BatchFinding[]): Map<string, BatchFinding[]> {
  const out = new Map<string, BatchFinding[]>();
  for (const f of findings) {
    const k = f.tempId ?? "";
    out.set(k, [...(out.get(k) ?? []), f]);
  }
  return out;
}

export interface PasteRefs {
  types: readonly { id: string; key: string; name: string }[];
  teams: readonly { id: string; name: string }[];
  people: readonly { userId: string; displayName: string }[];
  intervals: readonly { id: string; name: string }[];
}

/** Header names a pasted sheet may use, folded to lower case without spaces. */
const HEADER: Record<string, keyof Row | "assignees" | "hours" | "points" | "sprint" | "type"> = {
  title: "title",
  summary: "title",
  name: "title",
  type: "type",
  issuetype: "type",
  description: "description",
  team: "teamId",
  assignee: "assignees",
  assignees: "assignees",
  tags: "tags",
  labels: "tags",
  sprint: "sprint",
  interval: "sprint",
  start: "startDate",
  startdate: "startDate",
  due: "dueDate",
  duedate: "dueDate",
  end: "dueDate",
  points: "points",
  storypoints: "points",
  estimate: "hours",
  hours: "hours",
  priority: "priority",
};

const fold = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, "");
const splitList = (s: string) => s.split(/[,;]/).map((x) => x.trim()).filter(Boolean);

/** True when YYYY-MM-DD names a day that exists (no month 13, no 31 June). */
function realDay(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

/** A pasted date as YYYY-MM-DD, or undefined when it is not one. */
function pastedDay(s: string): string | undefined {
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return realDay(t) ? t : undefined;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t); // US style, as spreadsheets copy it
  const iso = m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : undefined;
  return iso && realDay(iso) ? iso : undefined;
}

/** A pasted number, or undefined when the cell is blank or not a number. */
function pastedNumber(s: string): number | undefined {
  const t = s.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

const PRIORITIES = new Set(["CRITICAL", "HIGH", "MEDIUM", "LOW"]);

/**
 * Rows from text pasted out of a spreadsheet (tab-separated, one item per
 * line). With a header row naming the columns (Title, Type, Team, Assignee,
 * Tags, Sprint, Start, Due, Points, Hours, Priority, Description), each column
 * fills its field; names are matched to this project's types, teams, people
 * and sprints, ignoring case. A name that matches nothing is left out of the
 * row, except a type, which is kept as `typeName` so the checks list the
 * choices. Without a header, each line's first cell is a title.
 *
 * Returns null when the text is a single cell (an ordinary paste into a field).
 */
export function rowsFromPaste(text: string, refs: PasteRefs, parent: Row["parent"] = null): Row[] | null {
  // Quote-aware: a spreadsheet copies a cell with a line break as "first\nsecond".
  const matrix = parseDelimited(text.replace(/[\r\n]+$/, ""), "\t");
  if (matrix.length === 0) return null;
  if (matrix.length === 1 && matrix[0].length === 1) return null;

  // Own keys only: a header such as "__proto__" or "constructor" maps to nothing.
  const headerFields = matrix[0].map((h) => (Object.hasOwn(HEADER, fold(h)) ? HEADER[fold(h)] : undefined));
  const hasHeader = headerFields.includes("title");
  const byName = <T>(list: readonly T[], name: (t: T) => string) => {
    const m = new Map<string, T>();
    for (const t of list) if (!m.has(fold(name(t)))) m.set(fold(name(t)), t);
    return m;
  };
  const teams = byName(refs.teams, (t) => t.name);
  const people = byName(refs.people, (p) => p.displayName);
  const sprints = byName(refs.intervals, (i) => i.name);
  // A name two types share is not matched: it is kept as `typeName`, and the
  // checks ask which one is meant.
  const types = new Map<string, { id: string } | null>();
  for (const t of refs.types) {
    for (const n of new Set([fold(t.name), fold(t.key)])) {
      const had = types.get(n);
      types.set(n, had === undefined || had?.id === t.id ? t : null);
    }
  }

  const out: Row[] = [];
  if (!hasHeader) {
    for (const cells of matrix) {
      const title = (cells[0] ?? "").trim().slice(0, BATCH_TITLE_MAX);
      if (title) out.push({ tempId: newTempId(), title, parent });
    }
    return out.slice(0, BATCH_MAX_ROWS);
  }

  const { headers, rows } = matrixToObjects(matrix, 0);
  for (const obj of rows) {
    const row: Row = { tempId: newTempId(), parent };
    headers.forEach((h, i) => {
      const field = headerFields[i];
      if (!field) return;
      const v = (Object.hasOwn(obj, h) ? obj[h] : "").trim();
      if (!v) return;
      switch (field) {
        // Clipped to the limits a save accepts, so one long cell can't make the whole plan unsavable.
        case "title":
          row.title = v.slice(0, BATCH_TITLE_MAX);
          break;
        case "description":
          row.description = v.slice(0, BATCH_DESCRIPTION_MAX);
          break;
        case "type": {
          const t = types.get(fold(v));
          if (t) row.workItemTypeId = t.id;
          else row.typeName = v.slice(0, 100);
          break;
        }
        case "teamId": {
          const t = teams.get(fold(v));
          if (t) row.teamId = t.id;
          break;
        }
        case "assignees": {
          const ids = splitList(v).map((n) => people.get(fold(n))?.userId).filter((id): id is string => !!id);
          if (ids.length) row.assigneeIds = [...new Set(ids)].slice(0, BATCH_MAX_ASSIGNEES);
          break;
        }
        case "tags":
          row.tags = [...new Set(splitList(v).map((t) => t.slice(0, BATCH_TAG_MAX)))].slice(0, BATCH_MAX_TAGS);
          break;
        case "sprint": {
          const s = sprints.get(fold(v));
          if (s) row.intervalId = s.id;
          break;
        }
        case "startDate":
        case "dueDate": {
          const d = pastedDay(v);
          if (d) row[field] = d;
          break;
        }
        case "points": {
          const n = pastedNumber(v);
          if (n !== undefined) row.storyPoints = n;
          break;
        }
        case "hours": {
          const n = pastedNumber(v);
          if (n !== undefined) row.estimateHours = n;
          break;
        }
        case "priority": {
          const p = v.toUpperCase();
          if (PRIORITIES.has(p)) row.priority = p as Row["priority"];
          break;
        }
      }
    });
    if (Object.keys(row).length > 2) out.push(row);
  }
  return out.slice(0, BATCH_MAX_ROWS);
}
