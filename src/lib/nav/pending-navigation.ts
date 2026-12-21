/**
 * Is another page on its way? While Next waits for the server,
 * `usePathname`, `useSearchParams` and `window.location` all still give the old
 * page. A delayed `router.replace` then counts as the newer navigation and
 * throws the pending one away.
 *
 * This relies on Next writing a new `history.state` object for each navigation
 * it puts on screen (Next 16, `HistoryUpdater` in app-router.js). A
 * `history.replaceState` that cancels a navigation also writes one. So a start
 * is still pending while the state is the object it saw.
 */
let started: { pathname: string; historyState: unknown } | null = null;

/** Called from `onRouterTransitionStart` in `src/instrumentation-client.ts`. */
export function noteNavigationStart(url: string): void {
  started = { pathname: new URL(url, window.location.href).pathname, historyState: window.history.state };
}

/** True when the page at `pathname` is on its way out, or already gone. */
export function isLeavingPage(pathname: string): boolean {
  if (window.location.pathname !== pathname) return true;
  if (started === null || started.pathname === pathname) return false;
  // null: a plain <a href="#x"> jump (e.g. "Skip to content"), which leaves
  // the navigation pending. A Next <Link href="#x"> writes a new state instead.
  return window.history.state === null || window.history.state === started.historyState;
}

/**
 * Run `act` now, or once the page at `pathname` is no longer being left. If
 * the user has moved away by then, drop it and call `onGone`. Returns a cancel
 * function, for effect cleanup.
 *
 * "Moved away" does not mean unmounted: Next keeps recent pages alive but
 * hidden (cacheComponents), and the Feedback drawer stays mounted across moves.
 */
export function runWhenStaying(pathname: string, act: () => void, onGone?: () => void): () => void {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    // First: isLeavingPage is also true once the page is gone, so without this
    // the retry would never end.
    if (window.location.pathname !== pathname) {
      onGone?.();
      return;
    }
    if (isLeavingPage(pathname)) {
      handle = setTimeout(attempt, 200);
      return;
    }
    act();
  };
  attempt();
  return () => clearTimeout(handle);
}
