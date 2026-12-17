"use client";

import { useEffect, useRef } from "react";
import { useRealtimeEvents } from "@/hooks/use-realtime-events";

/**
 * Stand-up's live subscription (USMCPO-58 1d). Rendered only while stand-up is
 * on, because `useRealtimeEvents` has no `enabled` flag: a board with
 * stand-up off opens no extra stream.
 *
 * Any work-item event of this project, or a link event, asks for a fresh
 * summary (debounced 400 ms, as the board's own refresh). The payload is not
 * matched against cards: bulk edits send `ids`, imports send none, and a link
 * or delete can change a third card. A link event also refreshes the board's
 * own links, which the board does not listen to by itself. A reconnect only
 * refreshes the summary: the board already refetches on resync.
 */
export function StandupLiveRefresh({
  orgId,
  projectId,
  onRefresh,
  onLinksChanged,
  onResync,
}: {
  orgId: string;
  projectId: string;
  /** Through the summary's scheduler. */
  onRefresh: () => void;
  /** The board's own silent refresh of its link list. */
  onLinksChanged: () => void;
  onResync: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linksDirty = useRef(false);
  const latest = useRef({ onRefresh, onLinksChanged });
  useEffect(() => {
    latest.current = { onRefresh, onLinksChanged };
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  const schedule = (links: boolean) => {
    if (links) linksDirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const withLinks = linksDirty.current;
      linksDirty.current = false;
      latest.current.onRefresh();
      if (withLinks) latest.current.onLinksChanged();
    }, 400);
  };
  const ours = (data: unknown) => (data as { projectId?: string } | null)?.projectId === projectId;

  useRealtimeEvents(
    orgId,
    {
      "work-item.created": (d) => ours(d) && schedule(false),
      "work-item.updated": (d) => ours(d) && schedule(false),
      "work-item.deleted": (d) => ours(d) && schedule(false),
      "work-item-link.created": (d) => ours(d) && schedule(true),
      "work-item-link.deleted": (d) => ours(d) && schedule(true),
    },
    { onResync },
  );
  return null;
}
