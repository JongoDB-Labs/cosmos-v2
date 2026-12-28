"use client";

/**
 * A board's filter with the query language on (query design §12.1).
 *
 * A board is a view over a query. Its BASELINE is what the board is about:
 * the query it was saved with (`Board.config.query`; a board saved before
 * CQL keeps `config.savedFilter`, read through the lossless adapter) and, on
 * a sprint board, its sprint or Program Increment. The user's query from the
 * bar (`?cql=`) is ANDed onto it, and "Clear" returns to the baseline.
 *
 * The board already holds its project's rows, so the query is decided in the
 * browser: the server compiles it once (`POST cql/predicate`) and
 * lib/query/evaluate.ts interprets that predicate per row, so a dragged card
 * is re-judged instantly. Rows the predicate can't be decided on (it needs
 * comments, watchers, label ids, history, a person's teams…) are settled by
 * the server's ids (`POST work-items/query` with `idsOnly`): the board asks
 * about those rows only (`among`), and asks again when one of them changes.
 */
import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FetchError, jsonFetch } from "@/lib/query/json-fetcher";
import { orgQueryKey, useOrgQueryKey, useOrgSlug } from "@/lib/query/keys";
import { parseCql } from "@/lib/query/parser";
import { printCql } from "@/lib/query/print";
import { hashQuery, hashText, validateAst } from "@/lib/query/normalize";
import { fromWorkItemFilter } from "@/lib/query/adapters";
import { UNDECIDED, matches } from "@/lib/query/evaluate";
import { CQL_VERSION, type CqlNode, type CqlQuery } from "@/lib/query/ast";
import { isProgramIncrement } from "@/lib/intervals/pi-lifecycle";
import type { CqlDiagnostic } from "@/lib/query/errors";
import type { WorkItemFilter } from "@/lib/work-items/query/filter";
import { useCqlSchema, useCqlUrlState, useCqlValidate, viewerTimeZone, type CqlClientSchema, type QueryMode } from "@/components/work-items/cql/use-cql";
import { IDS_ONLY_MAX, amongLimitMessage } from "@/lib/query/ids-limit";
import { filterIdsFromCql } from "@/lib/assistant/filter-ids";
import { withCurrentSprint } from "@/lib/query/interval-pick";
import { useFiltersPageContext } from "@/components/assistant/page-context-registrars";

const ref = (field: "project" | "sprint" | "pi", entity: "project" | "interval", id: string, label?: string): CqlNode => ({
  op: "cmp",
  field: { kind: "sys", id: field },
  cmp: "eq",
  value: { t: "ref", entity, id, ...(label ? { label } : {}) },
});

const and = (...nodes: (CqlNode | null | undefined)[]): CqlNode | null => {
  const args = nodes.filter((n): n is CqlNode => !!n);
  return args.length === 0 ? null : args.length === 1 ? args[0] : { op: "and", args };
};

/** The interval a sprint board is scoped to. `kind` is its `intervalKind`. */
export interface BoardInterval {
  id: string;
  /** For the scope line only. */
  name?: string;
  kind?: string;
  /** The interval's number, for Team layout's "Showing Sprint <n>" when it has no name. */
  number?: number;
}

/**
 * The clause for a board scoped to an interval.
 *
 * A Program Increment is `pi = …`: the PI and every sprint inside it. `sprint`
 * matches only the interval it names, so `sprint = <PI>` showed the work
 * planned into the PI itself and none of its sprints' work, while the button
 * that picked it said "Show all work in" the PI. Anything else, including an
 * interval whose kind the caller doesn't know, is `sprint = …`, an exact match.
 */
function intervalClause(iv: BoardInterval): CqlNode {
  return ref(iv.kind && isProgramIncrement(iv.kind) ? "pi" : "sprint", "interval", iv.id, iv.name);
}

/**
 * What the board is about, from its config: the stored query, else a pre-CQL
 * saved filter, and the sprint or PI a sprint board is scoped to. Null =
 * everything.
 *
 * `storedEmpty`: the board's own stored part adds nothing, so the scope is the
 * sprint or PI alone. True with no stored query (any stored query counts, even
 * an order-only one) and a saved filter, if any, that is empty once its
 * project list is dropped; never with a `problem`.
 */
export function boardBaseline(
  config: unknown,
  sprint?: BoardInterval | null,
): { query: CqlQuery | null; problem?: string; storedEmpty: boolean } {
  const c = config && typeof config === "object" ? (config as Record<string, unknown>) : {};
  let stored: CqlNode | null = null;
  let problem: string | undefined;
  if (c.query != null) {
    const v = validateAst(c.query);
    if (v.query) stored = v.query.where;
    // Never widen: an unreadable scope shows nothing, and says so.
    else problem = "its saved query is not in a format this board can read";
  } else if (c.savedFilter != null && typeof c.savedFilter === "object") {
    // The board pins its own project, so a stored project list is moot.
    const filter = { ...(c.savedFilter as WorkItemFilter) };
    delete filter.projectIds;
    stored = fromWorkItemFilter(filter).where;
  }
  const where = and(stored, sprint ? intervalClause(sprint) : null);
  const storedEmpty = c.query == null && stored == null && !problem;
  return { query: where ? { v: CQL_VERSION, where } : null, ...(problem ? { problem } : {}), storedEmpty };
}

/**
 * The filter the board's rows come from, as the server resolved it: the
 * predicate reply's `query.where` (refs carry ids). Sprint Health reads which
 * interval it picks from this (USMCPO-64), so the pick and the rows always
 * come from the same reply.
 *
 * - `pending`: not known yet (the query-language switch or schema is loading,
 *   or the predicate, or the first server answer for undecided rows).
 * - `error`: it can't be known: the switch or schema read failed while there is
 *   a query to apply, or the predicate failed with no reply (not a 400).
 * - `refused`: the board keeps no rows (an unreadable saved query, a predicate
 *   400, or a reply with no `query`).
 * - `ready`: `where` is the resolved filter; null = the query language is off,
 *   or there is no query. `reply` is the predicate reply it came from (null
 *   without one): a new object only when the server answered something new.
 *   `where` alone can't say that: React Query keeps the unchanged parts of a
 *   refetched reply, so the same query keeps the same `where` object even when
 *   the rows it compiled to changed.
 */
export type ScopeWhere =
  | { state: "pending" }
  | { state: "error"; error: unknown; retry: () => void }
  | { state: "refused" }
  | { state: "ready"; where: CqlNode | null; reply: object | null };

export interface BoardQuery {
  /** The org has the query language on (else the board keeps its legacy bar). */
  enabled: boolean;
  /** Is this row on the board? */
  keep: (row: { id: string }) => boolean;
  /** Still deciding (the predicate or the server's ids are loading). */
  pending: boolean;
  /** The board's own scope, as text, for the bar to show; null = everything. */
  baselineCql: string | null;
  /**
   * Team layout only (USMCPO-109 B2): the plain name of the scope when it is
   * one sprint and nothing else ("Sprint 12"), for "Showing <label>". Null
   * otherwise, and always null when `teamLayout` was not passed.
   */
  scopeLabel: string | null;
  /** Why this board shows nothing, when its saved scope can't be read. */
  problem: string | null;
  /** For the bar. */
  schema: CqlClientSchema | null;
  cql: string;
  setCql: (cql: string) => void;
  mode: QueryMode | null;
  setMode: (mode: QueryMode) => void;
  diagnostics: CqlDiagnostic[];
  /** See `ScopeWhere`. */
  scopeWhere: ScopeWhere;
}

export function useBoardQuery(opts: {
  orgId: string;
  projectId: string;
  config?: unknown;
  /** A sprint board's sprint or Program Increment (see `intervalClause`). */
  sprint?: BoardInterval | null;
  /**
   * The scope isn't known yet: a sprint is selected but the intervals that say
   * whether it is a PI haven't loaded. The board shows nothing and asks
   * nothing until then, rather than send `sprint = <PI>` and show the PI's
   * own items for a moment.
   */
  scopePending?: boolean;
  rows: Record<string, unknown>[];
  /**
   * The ids of this project's ACTIVE intervals, as the board read them (any
   * kind, sorted). When given and not empty, each `currentSprint()` in the
   * query is sent as these refs, so the rows and the board's own reading of
   * the query use one list (USMCPO-64).
   */
  currentSprintIds?: string[];
  /** The project's Team layout is on: derive `scopeLabel`. */
  teamLayout?: boolean;
}): BoardQuery {
  const { orgId, projectId, config, sprint, scopePending = false, rows, currentSprintIds, teamLayout = false } = opts;
  const qc = useQueryClient();
  const cqlSchema = useCqlSchema(orgId);
  const enabled = cqlSchema.enabled;
  const url = useCqlUrlState();
  const validation = useCqlValidate(orgId, url.cql, enabled);
  // The assistant gets the user's query as ids only: read from the RESOLVED
  // query the server just returned (refs carry ids), never the text.
  const resolvedQuery = enabled && validation.data?.valid ? validation.data.query : null;
  const assistantFilters = useMemo(() => filterIdsFromCql(resolvedQuery), [resolvedQuery]);
  useFiltersPageContext(assistantFilters);

  const sprintId = sprint?.id ?? null;
  const sprintName = sprint?.name;
  const sprintKind = sprint?.kind;
  const baseline = useMemo(
    () => boardBaseline(config, sprintId ? { id: sprintId, name: sprintName, kind: sprintKind } : null),
    [config, sprintId, sprintName, sprintKind],
  );
  const user = useMemo(() => parseCql(url.cql), [url.cql]);
  const userOk = !user.diagnostics.some((d) => d.severity === "error");
  // The query sent to the server: baseline AND the user's (while it parses) AND
  // this board's project, so the id fallback never reaches beyond the board.
  // `currentSprint()` as the board's own ACTIVE ids (see `currentSprintIds`).
  const activeKey = currentSprintIds?.join(",") ?? "";
  const effective = useMemo<CqlQuery | null>(() => {
    const ids = activeKey ? activeKey.split(",") : [];
    const where = withCurrentSprint(and(baseline.query?.where, userOk ? user.query.where : null), ids);
    return where ? { v: CQL_VERSION, where: and(where, ref("project", "project", projectId)) } : null;
  }, [baseline.query, user.query, userOk, projectId, activeKey]);
  const hash = effective ? hashQuery(effective) : "none";

  const predicateKey = useOrgQueryKey("board-predicate", projectId, hash);
  const orgSlug = useOrgSlug();
  const predicate = useQuery({
    queryKey: predicateKey,
    queryFn: () =>
      jsonFetch<{ where: unknown; query?: CqlQuery }>(`/api/v1/orgs/${orgId}/cql/predicate`, {
        method: "POST",
        body: JSON.stringify({ query: effective, tz: viewerTimeZone(), contextProjectId: projectId }),
      }),
    enabled: enabled && !!effective && !baseline.problem && !scopePending,
    staleTime: 60_000,
    retry: false,
  });

  const where = predicate.data?.where;
  const verdicts = useMemo(() => {
    if (!where) return null;
    return new Map(rows.map((r) => [r.id as string, matches(where, r)]));
  }, [where, rows]);
  // The rows the board can't decide itself: the server is asked about these
  // only (`among`), so its answer is bounded by the board's rows, not by how
  // much the query matches elsewhere. Their `updatedAt`s key the answer: the
  // board's rows come back from the server after every write and on live
  // updates, so an edited card (reassigned, say) is asked about again and
  // shows or leaves without a reload.
  const undecidedRows = useMemo(
    () => (verdicts ? rows.filter((r) => verdicts.get(r.id as string) === UNDECIDED) : []),
    [rows, verdicts],
  );
  const among = useMemo(() => undecidedRows.map((r) => r.id as string).sort(), [undecidedRows]);
  const rowsHash = useMemo(
    () => hashText(undecidedRows.map((r) => `${r.id as string}@${String(r.updatedAt ?? "")}`).sort().join(",")),
    [undecidedRows],
  );
  const undecided = among.length > 0;
  // More than the server checks at once: the board says so rather than ask
  // (the server would refuse it), and leaves those rows out, never a guess.
  const overCap = among.length > IDS_ONLY_MAX;

  const idsQuery = useOrgQueryKey("board-ids", projectId, hash);
  const ids = useQuery({
    queryKey: [...idsQuery, rowsHash],
    queryFn: () =>
      jsonFetch<{ ids: string[] }>(`/api/v1/orgs/${orgId}/work-items/query`, {
        method: "POST",
        body: JSON.stringify({ query: effective, idsOnly: true, among, tz: viewerTimeZone(), contextProjectId: projectId }),
      }),
    enabled: enabled && undecided && !overCap,
    staleTime: 30_000,
    retry: false,
    // Asked again about the same query (its rows changed), the board keeps
    // its last answer until the new one comes, rather than drop every
    // undecided card meanwhile. A different query starts from nothing.
    placeholderData: (prev, prevQuery) =>
      prevQuery && JSON.stringify(prevQuery.queryKey.slice(0, idsQuery.length)) === JSON.stringify(idsQuery) ? prev : undefined,
  });
  const idSet = useMemo(() => (ids.data ? new Set(ids.data.ids) : null), [ids.data]);
  // When the server can't settle those rows (more than 5,000 to check, or the
  // query ran out of time), the bar says why. The board keeps the rows it
  // decided itself and leaves the rest out, as it does while it waits: never a
  // guess.
  const validated = validation.data?.diagnostics;
  const diagnostics = useMemo(
    () => [...(validated ?? []), ...(overCap ? [limitDiagnostic(amongLimitMessage(among.length))] : idsProblem(ids.error))],
    [validated, ids.error, overCap, among.length],
  );

  // The rows on the board, decided once per change of rows, predicate or ids.
  const kept = useMemo((): Set<string> | "all" | "none" => {
    if (baseline.problem || scopePending) return "none";
    if (!effective) return "all";
    // Until the predicate arrives, nothing: showing everything would flash the
    // unfiltered board, which is the widening this hook exists to prevent.
    if (!verdicts) return "none";
    const out = new Set<string>();
    for (const [id, v] of verdicts) if (v === true || (v === UNDECIDED && idSet?.has(id))) out.add(id);
    return out;
  }, [baseline.problem, scopePending, effective, verdicts, idSet]);
  // Stable while its inputs are, so a view can key a memo on `keep` rather
  // than on this hook's whole (new each render) return value (USMCPO-87).
  const keep = useCallback(
    (row: { id: string }): boolean => {
      if (kept === "all") return true;
      if (kept === "none") return false;
      if (kept.has(row.id)) return true;
      // A row loaded after the predicate (a new card): judge it on arrival.
      if (where && !verdicts?.has(row.id)) {
        const now = matches(where, row as Record<string, unknown>);
        return now === true || (now === UNDECIDED && !!idSet?.has(row.id));
      }
      return false;
    },
    [kept, where, verdicts, idSet],
  );

  const scopeWhere = useMemo((): ScopeWhere => {
    if (cqlSchema.isLoading) return { state: "pending" };
    const asked = enabled && !!effective && !baseline.problem;
    if (asked && (scopePending || predicate.isLoading || (undecided && ids.isLoading))) return { state: "pending" };
    if (cqlSchema.failed && (!!effective || !!baseline.problem)) {
      return { state: "error", error: cqlSchema.error, retry: cqlSchema.retry };
    }
    if (enabled && baseline.problem) return { state: "refused" };
    if (enabled && predicate.isError && predicate.data === undefined) {
      const status = predicate.error instanceof FetchError ? predicate.error.status : null;
      if (status === 400) return { state: "refused" };
      const refetch = predicate.refetch;
      // A 404: the query language was switched off since the flag was read
      // (the flag is cached). Read the switch again, then the predicate.
      const retry =
        status === 404
          ? () => {
              void Promise.all([
                qc.invalidateQueries({ queryKey: orgQueryKey(orgSlug, "query-language") }),
                qc.invalidateQueries({ queryKey: orgQueryKey(orgSlug, "cql-schema") }),
              ]).then(() => refetch());
            }
          : () => void refetch();
      return { state: "error", error: predicate.error, retry };
    }
    if (enabled && predicate.data) {
      const q = predicate.data.query;
      return q ? { state: "ready", where: q.where, reply: predicate.data } : { state: "refused" };
    }
    // Asked and no answer of any kind yet: never read as "no filter".
    if (asked) return { state: "pending" };
    return { state: "ready", where: null, reply: null };
  }, [
    cqlSchema.isLoading,
    cqlSchema.failed,
    cqlSchema.error,
    cqlSchema.retry,
    enabled,
    effective,
    baseline.problem,
    scopePending,
    predicate.isLoading,
    predicate.isError,
    predicate.error,
    predicate.data,
    predicate.refetch,
    undecided,
    ids.isLoading,
    qc,
    orgSlug,
  ]);

  return {
    enabled,
    scopeWhere,
    keep,
    pending: enabled && (scopePending || (!!effective && (predicate.isLoading || (undecided && ids.isLoading)))),
    baselineCql: baseline.query && !scopePending ? printCql(baseline.query) : null,
    scopeLabel:
      teamLayout && sprint && sprint.kind === "SPRINT" && baseline.storedEmpty && !scopePending
        ? sprint.name?.trim() || (sprint.number != null ? `Sprint ${sprint.number}` : null)
        : null,
    problem: baseline.problem ?? null,
    schema: cqlSchema.schema,
    cql: url.cql,
    setCql: url.setCql,
    mode: url.mode,
    setMode: url.setMode,
    diagnostics,
  };
}

/**
 * What a board says when the server ran out of time on its rows. The server's
 * own advice (lib/query/timeout.server.ts) is to narrow by project or sprint,
 * which a board, already pinned to its project, can't act on.
 */
const BOARD_TIMEOUT = "Filtering this board took the server too long, so the cards it had to check there are left out. Try again, or simplify the filter.";

/**
 * Why the server's ids for undecided rows didn't come: the diagnostics of a
 * CQL refusal (`{ error: { diagnostics } }`), a timeout in the board's own
 * words, or one plain error otherwise.
 */
function idsProblem(error: unknown): CqlDiagnostic[] {
  if (!error) return [];
  const body = error instanceof FetchError ? (error.body as { error?: { diagnostics?: unknown } } | null) : null;
  const sent = body?.error?.diagnostics;
  if (Array.isArray(sent) && sent.length > 0) {
    return (sent as CqlDiagnostic[]).map((d) => (d.code === "CQL_TIMEOUT" ? { ...d, message: BOARD_TIMEOUT } : d));
  }
  return [limitDiagnostic("This board couldn't finish filtering: some items need the server, and it didn't answer. Try again.")];
}

/** A board-wide CQL_LIMIT diagnostic, positioned at the start of the bar. */
function limitDiagnostic(message: string): CqlDiagnostic {
  return { code: "CQL_LIMIT", severity: "error", message, from: 0, to: 0, line: 1, column: 1 };
}
