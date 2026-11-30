"use client";

import { useEffect } from "react";
import { toast } from "sonner";

export const REFRESH_FAILED_TOAST_ID = "refresh-failed";
export const REFRESH_FAILED_MESSAGE = "Couldn't refresh. Showing the last loaded data.";

/**
 * Every view on screen whose last background refresh failed. Several can be up
 * at once (the ceremony board and its Capacity tab; Goals and its Objectives
 * panel), and they share one toast: it shows when the first one fails and goes
 * away only when the last one recovers, so one view recovering cannot hide
 * another's stale data.
 */
const failing = new Set<symbol>();

/** Tests only: forget every registered view (a test that never unmounts must not leak into the next). */
export function resetRefreshFailedNoticeForTests(): void {
  failing.clear();
}

/**
 * One toast while a background refresh has failed and the view is showing the
 * data it loaded before. Same id every time, so it never stacks; no timeout,
 * so it stays up for as long as the refresh keeps failing. A view stops
 * counting when its next fetch succeeds, when it unmounts, and when
 * `noticeKey` (the queries it reads) changes; the toast goes when none count.
 */
export function useRefreshFailedNotice(refreshFailed: boolean, noticeKey: string): void {
  useEffect(() => {
    if (!refreshFailed) return;
    const token = Symbol("refresh-failed");
    failing.add(token);
    if (failing.size === 1) {
      toast.warning(REFRESH_FAILED_MESSAGE, { id: REFRESH_FAILED_TOAST_ID, duration: Infinity });
    }
    return () => {
      failing.delete(token);
      if (failing.size === 0) toast.dismiss(REFRESH_FAILED_TOAST_ID);
    };
  }, [refreshFailed, noticeKey]);
}
