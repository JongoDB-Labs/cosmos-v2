/**
 * Does a board's filter pick exactly one interval? (USMCPO-64, F1)
 *
 * Sprint Health's "Current sprint" tab shows one interval's items: the one the
 * filter picks, else the current sprint. `intervalPick` reads the predicate
 * reply's RESOLVED query (refs carry ids), the same reply that decides the
 * board's rows, so the pick and the rows always agree.
 *
 * Pure and client-safe.
 */
import { CQL_LIMITS, type CqlNode, type CqlValue } from "@/lib/query/ast";
import { isProgramIncrement } from "@/lib/intervals/pi-lifecycle";
import { FetchError } from "@/lib/query/json-fetcher";

export interface IntervalLike {
  id: string;
  status: string;
  intervalKind: string;
}

/**
 * - `none`: the filter names no interval.
 * - `pick`: it picks exactly one non-PI interval of this project.
 * - `filter`: it names intervals in any other way; the tab shows the filter's
 *   rows and adds no sprint step.
 */
export type IntervalPick = { kind: "none" } | { kind: "pick"; id: string } | { kind: "filter" };

/** The three CQL fields that filter on an item's interval. */
const INTERVAL_FIELDS = new Set(["sprint", "pi", "intervalKind"]);

const isIntervalLeaf = (n: CqlNode): boolean =>
  n.op !== "and" && n.op !== "or" && n.op !== "not" && n.field.kind === "sys" && INTERVAL_FIELDS.has(n.field.id);

/** Every interval leaf in the tree, at any depth. */
function intervalLeaves(n: CqlNode, out: CqlNode[]): CqlNode[] {
  if (n.op === "and" || n.op === "or") n.args.forEach((a) => intervalLeaves(a, out));
  else if (n.op === "not") intervalLeaves(n.arg, out);
  else if (isIntervalLeaf(n)) out.push(n);
  return out;
}

/** The top-level conjuncts: down through `and` nodes only, at any depth. */
function conjuncts(n: CqlNode, out: CqlNode[]): CqlNode[] {
  if (n.op === "and") n.args.forEach((a) => conjuncts(a, out));
  else out.push(n);
  return out;
}

/** The interval ids a positive `sprint` leaf names, or null for anything else. */
function sprintIds(n: CqlNode): string[] | null {
  if (n.op === "and" || n.op === "or" || n.op === "not") return null;
  if (n.field.kind !== "sys" || n.field.id !== "sprint") return null;
  let values: CqlValue[];
  if (n.op === "cmp") {
    if (n.cmp !== "eq") return null;
    values = [n.value];
  } else if (n.op === "in") {
    if (n.negate || n.all) return null;
    values = n.values;
  } else {
    return null;
  }
  const ids: string[] = [];
  for (const v of values) {
    if (v.t !== "ref" || v.entity !== "interval") return null;
    ids.push(v.id);
  }
  return ids;
}

/**
 * Which interval, if any, the filter picks.
 *
 * `where` is the resolved query; `intervals` are this project's loaded
 * intervals; `keptRows` are the rows the filter kept. Names resolve across every
 * readable project, so a shared sprint name gives `IN (local, foreign)`: the
 * foreign id is dropped, unless a kept row carries it (a legacy cross-project
 * row), in which case narrowing to the local one would remove a kept row.
 */
export function intervalPick(
  where: CqlNode | null,
  intervals: IntervalLike[],
  keptRows: { intervalId: string | null }[],
): IntervalPick {
  if (!where) return { kind: "none" };
  const leaves = intervalLeaves(where, []);
  if (leaves.length === 0) return { kind: "none" };
  const top = new Set(conjuncts(where, []));
  const byId = new Map(intervals.map((i) => [i.id, i]));
  let picked: string | null = null;
  let carried: Set<string> | null = null;
  for (const leaf of leaves) {
    if (!top.has(leaf)) return { kind: "filter" };
    const ids = sprintIds(leaf);
    if (!ids) return { kind: "filter" };
    const local: string[] = [];
    for (const id of new Set(ids)) {
      if (byId.has(id)) {
        local.push(id);
        continue;
      }
      carried ??= new Set(keptRows.map((r) => r.intervalId).filter((x): x is string => x !== null));
      if (carried.has(id)) return { kind: "filter" };
    }
    if (local.length !== 1) return { kind: "filter" };
    if (picked !== null && picked !== local[0]) return { kind: "filter" };
    picked = local[0];
  }
  const iv = picked ? byId.get(picked) : undefined;
  if (!iv || isProgramIncrement(iv.intervalKind)) return { kind: "filter" };
  return { kind: "pick", id: iv.id };
}

/** This project's ACTIVE intervals, any kind (PIs included), sorted: what `currentSprint()` means. */
export function activeIntervalIds(intervals: IntervalLike[]): string[] {
  return intervals
    .filter((i) => i.status === "ACTIVE")
    .map((i) => i.id)
    .sort();
}

const isCurrentSprintCall = (v: CqlValue): boolean => v.t === "fn" && v.name === "currentSprint" && v.args.length === 0;

/**
 * `currentSprint()` replaced by the ids the board itself reads, so the rows the
 * server returns and the pick the board reads back come from one list.
 *
 * The server's rule (lib/query/resolve.server.ts:553-554): every ACTIVE
 * interval of the context project, of any kind, PIs included. `ids` must be
 * that set (`activeIntervalIds`). Only a call with no arguments is replaced (a
 * call with arguments is invalid; the server says so). A node is left as it is
 * when the result would pass the IN-list cap. Returns the same object when
 * nothing changed, so the query's hash does not move.
 */
export function withCurrentSprint(where: CqlNode | null, ids: string[]): CqlNode | null {
  if (!where || ids.length === 0) return where;
  const refs: CqlValue[] = ids.map((id) => ({ t: "ref", entity: "interval", id }));
  const walk = (n: CqlNode): CqlNode => {
    if (n.op === "and" || n.op === "or") {
      const args = n.args.map(walk);
      return args.every((a, i) => a === n.args[i]) ? n : { ...n, args };
    }
    if (n.op === "not") {
      const arg = walk(n.arg);
      return arg === n.arg ? n : { ...n, arg };
    }
    if (n.op === "in") {
      if (!n.values.some(isCurrentSprintCall)) return n;
      const values = n.values.flatMap((v) => (isCurrentSprintCall(v) ? refs : [v]));
      if (values.length > CQL_LIMITS.inValues) return n;
      return { ...n, values };
    }
    if (n.op === "cmp" && (n.cmp === "eq" || n.cmp === "neq") && isCurrentSprintCall(n.value)) {
      if (refs.length > CQL_LIMITS.inValues) return n;
      return {
        op: "in",
        field: n.field,
        ...(n.cmp === "neq" ? { negate: true } : {}),
        values: refs,
      };
    }
    return n;
  };
  return walk(where);
}

/**
 * The one retry rule for the intervals cache key: a 403 is never retried (the
 * viewer can't read sprints; a retry that failed differently would hide that),
 * anything else once, as the app's default.
 */
export const intervalsRetry = (n: number, e: unknown): boolean =>
  !(e instanceof FetchError && e.status === 403) && n < 1;

/** Does the query still hold a `currentSprint()` call (one the board did not replace)? */
export function holdsCurrentSprint(where: CqlNode | null): boolean {
  if (!where) return false;
  if (where.op === "and" || where.op === "or") return where.args.some(holdsCurrentSprint);
  if (where.op === "not") return holdsCurrentSprint(where.arg);
  if (where.op === "in" || where.op === "was") return where.values.some((v) => v.t === "fn" && v.name === "currentSprint");
  if (where.op === "cmp") return where.value.t === "fn" && where.value.name === "currentSprint";
  return false;
}
