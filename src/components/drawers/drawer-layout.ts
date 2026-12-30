import { DRAWER_MAX_WIDTH, DRAWER_MIN_WIDTH } from "./drawer-provider";

/** The narrowest page the app ships without a drawer (768 - 256). */
export const PAGE_PREFERRED = 512;

/**
 * How wide the docked drawer is shown, given the window and the sidebar.
 *
 * The drawer narrows so the page keeps its preferred 512px, but never below
 * its own 320px minimum: when even a 320 drawer leaves the page less than 512,
 * the page simply gets what is left. The stored width is never changed here,
 * so it comes back once the window is wide enough.
 *
 * `cap` is the widest the drawer may be right now; it also limits a resize
 * drag and Expand. It is at most 900, so anything clamped to it is already
 * inside the provider's own 320-900 range.
 */
export function drawerLayout(i: { viewport: number; sidebar: number; stored: number }): {
  width: number;
  cap: number;
} {
  const cap = Math.min(
    DRAWER_MAX_WIDTH,
    Math.max(DRAWER_MIN_WIDTH, i.viewport - i.sidebar - PAGE_PREFERRED),
  );
  return { width: Math.min(i.stored, cap), cap };
}
