"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsFetching, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import { useOrgQueryKey } from "@/lib/query/keys";
import { fetchErrorOf } from "@/lib/query/json-fetcher";
import {
  STANDUP_MAX_ITEMS,
  chunkIds,
  lastWorkingDayStart,
  localDateKey,
  msUntilLocalMidnight,
  type StandupItem,
} from "@/lib/boards/standup";

/**
 * The Sprint board's stand-up summary (USMCPO-58 1d, plan §3 "Summary fetch").
 *
 * The rules this hook keeps, and why:
 * - **Off does nothing.** No query and no timer while `enabled` is false
 *   (the ids debounce too: turning on takes the card set as it is then).
 * - **One fetch group in flight per board, plus one trailing refresh.** Every
 *   trigger (a live event, Retry, a reconnect) goes through `requestRefresh`,
 *   which only marks the summary dirty while a group runs; the trailing
 *   refresh runs once the group has ended. A new card set or a new day does
 *   not start beside a running group either: it waits as the "desired" key
 *   and becomes the active key only when nothing is fetching. So a stream of
 *   events never cancels a fetch and never stacks a second group.
 * - **A failed batch ends its group cleanly.** No new batch starts, the group
 *   waits for its other batch (`allSettled`), then fails. The markers are
 *   hidden from the moment the first batch fails. A batch aborted by a
 *   switch-off is not a failure.
 * - **No old data after an error or a switch-off.** The view goes by
 *   `groupFailed` (the last group failed), not by React Query's `isError`:
 *   a refetch of a query that never had data resets that to "pending", which
 *   would drop the error and its Retry while the retry runs. Switching off
 *   cancels and then removes this board's entries.
 * - **No flash on a card-set change.** While a new card set loads, the last
 *   good summary of the same day stays for the cards still shown, unless a
 *   group failed since that summary.
 */

export type StandupStatusKind = "idle" | "cap" | "error" | "retrying" | "loaded";

export interface StandupSummaryState {
  /** On, settled, and over the cap: no request, no markers. */
  cap: boolean;
  /** Entries to draw, or null (loading, error, off, cap). */
  summaryById: ReadonlyMap<string, StandupItem> | null;
  /** A newer summary is on its way: a card with no entry is still loading. */
  missingIsLoading: boolean;
  /** Local 00:00 of the last working day: the request's `since` and every label's day. */
  since: Date;
  /** What S's status line should say (plan §3 "States"). */
  kind: StandupStatusKind;
  /** Ask for a fresh summary through the scheduler. Stable. */
  requestRefresh: () => void;
  /** Retry after an error: re-check the date first. Stable. */
  retry: () => void;
  /** The live stream reconnected: re-check the date and refresh. Stable. */
  onResync: () => void;
}

interface Args {
  orgId: string;
  projectId: string;
  boardId: string;
  /** The ids of the cards drawn on the board, in any order. */
  cardIds: readonly string[];
  /** `standupMode === true`. */
  enabled: boolean;
  /** The board's card set is final (plan §3 "settled" gate). */
  settled: boolean;
}

/** A failed stand-up POST. `retryAfter` (seconds) is set on a 429. */
export class StandupFetchError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: number | null,
  ) {
    super(`stand-up request failed (${status})`);
    this.name = "StandupFetchError";
  }
}

/** Ids debounce (plan §3 "Which ids"): typing in search sends no request per key. */
const IDS_DEBOUNCE_MS = 500;
/** At most this many POSTs of one group at a time. */
const PARALLEL = 2;
/** A 429's automatic refresh waits at most this long. */
const MAX_RETRY_AFTER_S = 60;

/**
 * One summary: the ids in batches of 500, two at a time, sharing `signal`.
 * After the first failure no new batch starts; the group waits for the batch
 * still running, then throws the first error. `onBatchFailed` runs at once,
 * but not for an abort.
 */
export async function fetchStandupGroup(opts: {
  url: string;
  sinceIso: string;
  ids: readonly string[];
  signal: AbortSignal;
  onBatchFailed: () => void;
}): Promise<StandupItem[]> {
  const batches = chunkIds(opts.ids);
  const results: StandupItem[][] = [];
  let next = 0;
  let failed = false;
  let firstError: unknown = null;
  const runBatch = async (i: number) => {
    try {
      const res = await fetch(opts.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ since: opts.sinceIso, ids: batches[i] }),
        signal: opts.signal,
      });
      if (!res.ok) {
        const raw = res.headers.get("Retry-After");
        const retryAfter = res.status === 429 && raw && Number.isFinite(Number(raw)) ? Number(raw) : null;
        await fetchErrorOf(res).catch(() => null);
        throw new StandupFetchError(res.status, retryAfter);
      }
      const body = (await res.json()) as { items?: StandupItem[] };
      results[i] = Array.isArray(body.items) ? body.items : [];
    } catch (err) {
      if (!failed) {
        failed = true;
        firstError = err;
        // An abort (switch-off) ends the group but is not a failed batch.
        if (!opts.signal.aborted) opts.onBatchFailed();
      }
    }
  };
  const worker = async () => {
    while (!failed && next < batches.length) {
      const i = next;
      next += 1;
      await runBatch(i);
    }
  };
  await Promise.allSettled(Array.from({ length: Math.min(PARALLEL, batches.length) }, worker));
  if (failed) throw firstError;
  return results.flat();
}

export function useStandupSummary({ orgId, projectId, boardId, cardIds, enabled, settled }: Args): StandupSummaryState {
  const qc = useQueryClient();
  // Memoised by its parts: `useOrgQueryKey` returns a new array each render,
  // and this prefix sits in effect and callback dependency lists.
  const [k0, k1, k2, k3] = useOrgQueryKey("board-standup", boardId);
  const prefix = useMemo(() => [k0, k1, k2, k3], [k0, k1, k2, k3]);
  const url = `/api/v1/orgs/${orgId}/projects/${projectId}/boards/${boardId}/standup`;

  // ── The day ─────────────────────────────────────────────────────────────
  const [today, setToday] = useState(() => new Date());
  const todayRef = useRef(today);
  useEffect(() => {
    todayRef.current = today;
  }, [today]);
  /** Sets `today` only when the local date changed. True when it did. */
  const recheckToday = useCallback(() => {
    const now = new Date();
    if (localDateKey(now) === localDateKey(todayRef.current)) return false;
    todayRef.current = now;
    setToday(now);
    return true;
  }, []);
  // Midnight rollover, and a re-check when the page is visible again (timers
  // can fire late after a laptop sleeps).
  useEffect(() => {
    if (!enabled) return;
    // Turning on (or the day moving) takes the date as of now.
    recheckToday();
    const timer = setTimeout(() => recheckToday(), msUntilLocalMidnight(new Date()) + 50);
    const onVisible = () => {
      if (document.visibilityState === "visible") recheckToday();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, today, recheckToday]);
  const since = useMemo(() => lastWorkingDayStart(today), [today]);
  const sinceIso = since.toISOString();

  // ── Which ids ───────────────────────────────────────────────────────────
  const currentIdsKey = useMemo(() => [...new Set(cardIds)].sort().join(","), [cardIds]);
  const currentCount = currentIdsKey === "" ? 0 : currentIdsKey.split(",").length;
  const [debouncedIdsKey, setDebouncedIdsKey] = useState(currentIdsKey);
  useEffect(() => {
    if (!enabled || debouncedIdsKey === currentIdsKey) return;
    const t = setTimeout(() => setDebouncedIdsKey(currentIdsKey), IDS_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [enabled, currentIdsKey, debouncedIdsKey]);
  const idsReady = debouncedIdsKey === currentIdsKey;
  const overCap = currentCount > STANDUP_MAX_ITEMS;

  // ── The scheduler ───────────────────────────────────────────────────────
  // Bumped each time stand-up turns on: a summary from before a switch-off is
  // never shown again, not even as a placeholder.
  const [epoch, setEpoch] = useState(0);
  const [active, setActive] = useState<string | null>(null);
  const [runningFetch, setRunningFetch] = useState(0);
  const [failedFetch, setFailedFetch] = useState<number | null>(null);
  // The last group that ended failed (not aborted); false again once a group
  // succeeds.
  const [groupFailed, setGroupFailed] = useState(false);
  // Turning off forgets the active key and any failure, and starts a new
  // epoch. Turning on takes the card set as it is now (no debounce ran while
  // off). (Turning on re-checks the date: the rollover effect.)
  const [lastEnabled, setLastEnabled] = useState(enabled);
  if (lastEnabled !== enabled) {
    setLastEnabled(enabled);
    if (!enabled) {
      setActive(null);
      setFailedFetch(null);
      setGroupFailed(false);
      setEpoch((e) => e + 1);
    } else {
      setDebouncedIdsKey(currentIdsKey);
    }
  }
  const fetching = useIsFetching({ queryKey: prefix });
  // The key the board wants now, and the key the query runs. The second
  // follows the first only while no fetch of this board runs.
  const desired =
    enabled && settled && idsReady && !overCap && currentCount > 0 ? `${sinceIso}|${debouncedIdsKey}` : null;
  if (desired !== null && desired !== active && fetching === 0) setActive(desired);
  const activeSince = active ? active.slice(0, active.indexOf("|")) : null;
  const activeIds = useMemo(() => (active ? active.slice(active.indexOf("|") + 1).split(",") : []), [active]);

  // The fetch running now, and whether one of its batches failed (markers go
  // at once, not when the whole group ends).
  const fetchSeq = useRef(0);

  const queryKey = useMemo<unknown[]>(
    () => [...prefix, epoch, activeSince, active ? active.slice(active.indexOf("|") + 1) : null],
    [prefix, epoch, activeSince, active],
  );
  const query = useQuery<StandupItem[], Error, StandupItem[], unknown[]>({
    queryKey,
    enabled: enabled && active !== null && desired !== null,
    queryFn: ({ signal }) => {
      fetchSeq.current += 1;
      const seq = fetchSeq.current;
      setRunningFetch(seq);
      return fetchStandupGroup({
        url,
        sinceIso: activeSince!,
        ids: activeIds,
        signal,
        onBatchFailed: () => setFailedFetch(seq),
      }).then(
        (items) => {
          setGroupFailed(false);
          return items;
        },
        (e: unknown) => {
          if (!signal.aborted) setGroupFailed(true);
          throw e;
        },
      );
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    // Keep the previous card set's summary while a new one loads: same switch-on
    // and same day only, never one that ended in an error, and none at all
    // after a failed group. (`prevQuery` is the last query that HAD data, so
    // a failure on a key that never had data leaves it a success.)
    placeholderData: (prev: StandupItem[] | undefined, prevQuery?: Query<StandupItem[], Error, StandupItem[], unknown[]>) => {
      if (groupFailed || !prev || !prevQuery || prevQuery.state.status === "error") return undefined;
      const k = prevQuery.queryKey;
      return k[4] === epoch && k[5] === activeSince ? prev : undefined;
    },
  });

  // Every trigger goes through here. Reads the cache at call time, not the
  // last render's count, which can lag a fetch that just started.
  const dirty = useRef(false);
  const requestRefresh = useCallback(() => {
    if (qc.isFetching({ queryKey: prefix }) > 0) {
      dirty.current = true;
      return;
    }
    void qc.invalidateQueries({ queryKey: prefix });
  }, [qc, prefix]);
  // A new key fetches by itself, after every event so far: a refresh asked
  // for before it is already answered by it.
  useEffect(() => {
    dirty.current = false;
  }, [queryKey]);
  // The trailing refresh: once nothing of this board is fetching. Declared
  // after useQuery, so a key change's new fetch has started by now and the
  // flag waits for that one instead of cancelling it.
  useEffect(() => {
    if (fetching !== 0 || !dirty.current) return;
    if (qc.isFetching({ queryKey: prefix }) > 0) return;
    dirty.current = false;
    void qc.invalidateQueries({ queryKey: prefix });
  }, [fetching, qc, prefix]);

  const retry = useCallback(() => {
    // A new day: the new key fetches by itself, with the new `since`.
    if (recheckToday()) return;
    requestRefresh();
  }, [recheckToday, requestRefresh]);
  const onResync = useCallback(() => {
    recheckToday();
    requestRefresh();
  }, [recheckToday, requestRefresh]);

  // Switching off: cancel first (a running group's POSTs abort and end), then
  // drop this board's entries of earlier switch-ons, so turning it straight
  // back on starts exactly one new group and never shows an old summary.
  useEffect(() => {
    if (enabled) return;
    dirty.current = false;
    void qc
      .cancelQueries({ queryKey: prefix })
      .then(() => qc.removeQueries({ queryKey: prefix, predicate: (q) => q.queryKey[4] !== epoch }));
  }, [enabled, qc, prefix, epoch]);

  // A 429: one automatic refresh after Retry-After (through the scheduler).
  const err = query.error;
  const retryAfter = err instanceof StandupFetchError ? err.retryAfter : null;
  const errorAt = query.errorUpdatedAt;
  useEffect(() => {
    if (!enabled || retryAfter === null) return;
    const t = setTimeout(requestRefresh, Math.min(MAX_RETRY_AFTER_S, Math.max(1, retryAfter)) * 1000);
    return () => clearTimeout(t);
  }, [enabled, retryAfter, errorAt, requestRefresh]);

  // ── What to show ────────────────────────────────────────────────────────
  const batchFailed = failedFetch !== null && failedFetch === runningFetch && query.fetchStatus === "fetching";
  const isError = groupFailed || batchFailed;
  const data = query.data;
  const summaryById = useMemo(
    () => (data ? new Map(data.map((s) => [s.id, s] as const)) : null),
    [data],
  );
  const emptySummary = useMemo(() => new Map<string, StandupItem>(), []);

  let state: Pick<StandupSummaryState, "cap" | "summaryById" | "missingIsLoading" | "kind">;
  if (!enabled) {
    state = { cap: false, summaryById: null, missingIsLoading: false, kind: "idle" };
  } else if (overCap) {
    state = { cap: true, summaryById: null, missingIsLoading: false, kind: "cap" };
  } else if (settled && idsReady && currentCount === 0) {
    // Settled with no cards drawn: nothing to ask for, and 0 is true. Before
    // the error branch: with no cards there is nothing for Retry to fetch.
    state = { cap: false, summaryById: emptySummary, missingIsLoading: false, kind: "loaded" };
  } else if (isError) {
    // A fetch after a failed group (Retry, an event, a new card set): the
    // error and its Retry stay, as "retrying", until it ends.
    const retrying = groupFailed && !batchFailed && query.fetchStatus === "fetching";
    state = { cap: false, summaryById: null, missingIsLoading: false, kind: retrying ? "retrying" : "error" };
  } else {
    const current = desired !== null && active === desired && query.isSuccess && !query.isPlaceholderData;
    const shown = summaryById && activeSince === sinceIso ? summaryById : null;
    state = { cap: false, summaryById: shown, missingIsLoading: !current, kind: current ? "loaded" : "idle" };
  }

  return { ...state, since, requestRefresh, retry, onResync };
}
