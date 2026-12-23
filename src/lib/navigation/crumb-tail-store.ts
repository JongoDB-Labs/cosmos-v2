"use client";

/**
 * Tab names for the breadcrumb (USMCPO-98). The Team layout header publishes a
 * map from each tab's exact href to its label; the breadcrumb, which lives in
 * the top bar outside the project layout, reads it and ends with the tab name
 * on those pages.
 *
 * Each publisher has its own owner token. `clear(owner)` does nothing when a
 * newer publisher has written since, so a header unmounting after the next
 * one mounted cannot wipe the next one's map. Keys hold the org and project
 * key, so a map can only match pages of the project that published it.
 */
import { create } from "zustand";

export type CrumbTail = { owner: symbol; labels: Record<string, string> } | null;

interface CrumbTailState {
  tail: CrumbTail;
  publish: (tail: NonNullable<CrumbTail>) => void;
  clear: (owner: symbol) => void;
}

export const useCrumbTail = create<CrumbTailState>((set, get) => ({
  tail: null,
  publish: (tail) => set({ tail }),
  clear: (owner) => {
    if (get().tail?.owner === owner) set({ tail: null });
  },
}));
