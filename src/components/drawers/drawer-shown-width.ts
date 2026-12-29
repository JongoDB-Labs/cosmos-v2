"use client";
import { useSyncExternalStore } from "react";

/**
 * The width the docked drawer covers at the right edge right now: its shown
 * width, the side tab's while minimized, 0 when closed or on phones. Written
 * by DockedDrawer, read by things that place themselves beside it (the
 * walkthrough card). Kept out of the drawer context so a window resize does not
 * re-render every useDrawers user.
 */
let shown = 0;
const listeners = new Set<() => void>();

export function setDrawerShownWidth(n: number) {
  if (n === shown) return;
  shown = n;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useDrawerShownWidth(): number {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => 0,
  );
}
