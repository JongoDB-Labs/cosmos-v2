/**
 * A board's filters as the structured ids the assistant may be sent.
 *
 * Only four kinds, and only as ids (status as its key): assignee user ids,
 * status keys, work-item type ids, label ids. The search box, custom fields,
 * dates and the query text itself are never included — the server resolves
 * these ids to names through the egress gate and its own permission checks.
 *
 * Two sources, one result:
 *  - the classic filter bar (`BoardFilters`), when the org has the query
 *    language off;
 *  - the board's query, when it is on: the RESOLVED query the server already
 *    returned (`POST cql/validate`), whose values are refs carrying ids. Only
 *    simple AND-ed `field = x` / `field IN (…)` clauses are read; anything else
 *    (OR, NOT, negation, functions like `me`) is left out rather than guessed.
 *
 * Pure and client-safe.
 */
import type { CqlNode, CqlQuery, CqlValue, RefEntity } from "@/lib/query/ast";
import type { FilterIds } from "./page-context-store";

/** Matches the server's per-kind cap (`MAX_FILTER_VALUES` in lib/ai/page-context.ts). */
export const MAX_FILTER_VALUES = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Uppercase last dot-segment, as the filter bar compares type keys (`filter-bar.tsx` `bareTypeKey`). */
function bareKey(key: string | null | undefined): string {
  return (key ?? "").split(".").pop()?.toUpperCase() ?? "";
}

function finish(ids: FilterIds, others: boolean): FilterIds | null {
  const out: FilterIds = {};
  const take = (xs: string[]) => [...new Set(xs)];
  for (const k of ["assigneeIds", "statusKeys", "typeIds", "labelIds"] as const) {
    const xs = take(ids[k] ?? []);
    // Over the cap the server drops the whole kind; leave it out here instead.
    if (xs.length > 0 && xs.length <= MAX_FILTER_VALUES) out[k] = xs;
  }
  const dropped = (["assigneeIds", "statusKeys", "typeIds", "labelIds"] as const).some((k) => (ids[k]?.length ?? 0) > 0 && !out[k]);
  // `others` alone is still sent: Cosmo is told the board is filtered.
  if (others || dropped) out.others = true;
  return Object.keys(out).length === 0 ? null : out;
}

/** The classic filter bar's state (`BoardFilters`); only the four kinds are read as values. */
export interface ClassicFilters {
  assigneeId: string | null;
  columnKeys: string[];
  types: string[];
  labels: string[];
  search?: string;
  priorities?: string[];
  intervalId?: string | null;
  workCategories?: string[];
  createdById?: string | null;
  due?: string;
  milestoneId?: string | null;
  blocked?: string;
  storyPoints?: string[];
  estimate?: string;
  teamId?: string | null;
  customFields?: Record<string, string>;
}

/** Is any filter on that is not one of the four kinds sent? */
function classicOthers(f: ClassicFilters): boolean {
  return Boolean(
    f.search?.trim() ||
      f.priorities?.length ||
      f.intervalId ||
      f.workCategories?.length ||
      f.createdById ||
      (f.due && f.due !== "any") ||
      f.milestoneId ||
      (f.blocked && f.blocked !== "any") ||
      f.storyPoints?.length ||
      (f.estimate && f.estimate !== "any") ||
      f.teamId ||
      Object.values(f.customFields ?? {}).some((v) => v !== ""),
  );
}

/**
 * From the classic filter bar. Types are held as bare keys and labels as names
 * there, so they are mapped to ids with the catalogues the bar loads; a key or
 * name with no match is left out.
 */
export function filterIdsFromClassic(
  f: ClassicFilters,
  types: readonly { id: string; key: string }[],
  labels: readonly { id: string; name: string }[],
): FilterIds | null {
  const typeKeys = new Set(f.types);
  const labelNames = new Set(f.labels);
  const typeIds = types.filter((t) => typeKeys.has(bareKey(t.key)));
  const labelIds = labels.filter((l) => labelNames.has(l.name));
  const statusKeys = f.columnKeys.filter((k) => k.length > 0 && k.length <= 100);
  const assigneeOk = !f.assigneeId || UUID.test(f.assigneeId);
  // A value that could not be mapped to an id is a filter Cosmo is not told about.
  const unmapped =
    !assigneeOk ||
    statusKeys.length < f.columnKeys.length ||
    [...typeKeys].some((k) => !typeIds.some((t) => bareKey(t.key) === k)) ||
    labelIds.length < labelNames.size;
  return finish(
    {
      assigneeIds: f.assigneeId && assigneeOk ? [f.assigneeId] : [],
      statusKeys,
      typeIds: typeIds.map((t) => t.id),
      labelIds: labelIds.map((l) => l.id),
    },
    classicOthers(f) || unmapped,
  );
}

type IdKind = "assigneeIds" | "statusKeys" | "typeIds" | "labelIds";

const FIELDS: Record<string, { entity: RefEntity; into: IdKind }> = {
  assignee: { entity: "user", into: "assigneeIds" },
  status: { entity: "status", into: "statusKeys" },
  type: { entity: "type", into: "typeIds" },
  label: { entity: "label", into: "labelIds" },
};

/** The refs of one positive leaf, or null when it is anything else. */
function refsOfLeaf(n: CqlNode): { into: IdKind; ids: string[] } | null {
  if (n.op !== "cmp" && n.op !== "in") return null;
  if (n.field.kind !== "sys") return null;
  const f = FIELDS[n.field.id];
  if (!f) return null;
  let values: CqlValue[];
  if (n.op === "cmp") {
    if (n.cmp !== "eq") return null;
    values = [n.value];
  } else {
    if (n.negate || n.all) return null;
    values = n.values;
  }
  const ids: string[] = [];
  for (const v of values) {
    if (v.t !== "ref" || v.entity !== f.entity) return null;
    if (f.into !== "statusKeys" && !UUID.test(v.id)) return null;
    ids.push(v.id);
  }
  return ids.length > 0 ? { into: f.into, ids } : null;
}

/** From the board's resolved query (refs carry ids). */
export function filterIdsFromCql(q: CqlQuery | null | undefined): FilterIds | null {
  const root = q?.where;
  if (!root) return null;
  const conjuncts = root.op === "and" ? root.args : [root];
  const ids: FilterIds = {};
  // A field constrained twice (`assignee = a AND assignee = b`) is not "a or b":
  // leave it out rather than say something the board doesn't mean.
  const twice = new Set<IdKind>();
  let others = false;
  for (const n of conjuncts) {
    const leaf = refsOfLeaf(n);
    if (!leaf) {
      others = true;
      continue;
    }
    if (ids[leaf.into]) twice.add(leaf.into);
    ids[leaf.into] = leaf.ids;
  }
  for (const k of twice) delete ids[k];
  return finish(ids, others || twice.size > 0);
}
