"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRealtimeEvents } from "@/hooks/use-realtime-events";
import { orgQueryKey, useOrgSlug } from "@/lib/query/keys";

/** Wait for a quiet moment, as the board's own live refresh does. */
const DEBOUNCE_MS = 400;

/**
 * Keeps a board's server-settled filter (`blocked`, `linkedTo`…) up to date
 * when a link changes (USMCPO-78).
 *
 * `useBoardQuery` caches the server's ids by the rows' ids and `updatedAt`. A
 * link touches neither, so nothing asked again. This marks those ids old on a
 * link event, a delete (which takes the item's links with it), a reconnect,
 * and when the board opens. Only a board using them sends a request.
 *
 * Render it before the board view: its opening step must run before the
 * board's own query reads the cache.
 */
export function BoardIdsLiveRefresh({ orgId, projectId }: { orgId: string; projectId: string }) {
  const qc = useQueryClient();
  const orgSlug = useOrgSlug();
  const queryKey = useMemo(() => orgQueryKey(orgSlug, "board-ids", projectId), [orgSlug, projectId]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  // React Query joins a first load already running instead of restarting it,
  // and that load may have read the old links: refresh once it has ended.
  const refresh = useCallback(() => {
    dirty.current = qc.isFetching({ queryKey }) > 0;
    if (!dirty.current) void qc.invalidateQueries({ queryKey });
  }, [qc, queryKey]);

  // The end of that fetch, heard from the cache itself: a rendered fetch count
  // can miss a fetch that starts and ends between two renders.
  useEffect(
    () =>
      qc.getQueryCache().subscribe(() => {
        if (!dirty.current || qc.isFetching({ queryKey }) > 0) return;
        // After the cache has finished telling everyone about this change.
        queueMicrotask(() => {
          if (dirty.current) refresh();
        });
      }),
    [qc, queryKey, refresh],
  );

  useEffect(() => {
    // Links may have changed while no board was listening.
    dirty.current = qc.isFetching({ queryKey }) > 0;
    void qc.invalidateQueries({ queryKey, refetchType: "none" });
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [qc, queryKey]);

  const schedule = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      refresh();
    }, DEBOUNCE_MS);
  };
  const onEvent = (data: unknown) => {
    if ((data as { projectId?: string } | null)?.projectId === projectId) schedule();
  };
  useRealtimeEvents(
    orgId,
    {
      "work-item-link.created": onEvent,
      "work-item-link.deleted": onEvent,
      "work-item.deleted": onEvent,
    },
    { onResync: schedule },
  );
  return null;
}
