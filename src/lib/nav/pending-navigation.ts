/**
 * Is another page on its way? While Next waits for the server, nothing else on
 * the client says so: `usePathname`, `useSearchParams` and `window.location` all
 * still give the old page. A delayed `router.replace` then counts as the newer
 * navigation and throws the pending one away.
 *
 * Next writes a new `history.state` object for each navigation it puts on
 * screen, and so does a `history.replaceState` that cancels one. So a start is
 * still pending while the state is the object it saw.
 */
let started: { pathname: string; historyState: unknown } | null = null;

/** Called by Next (`src/instrumentation-client.ts`) when any in-app navigation starts. */
export function noteNavigationStart(url: string): void {
  started = { pathname: new URL(url, window.location.href).pathname, historyState: window.history.state };
}

/** True when the page at `pathname` is on its way out, or already gone. */
export function isLeavingPage(pathname: string): boolean {
  if (window.location.pathname !== pathname) return true;
  if (started === null || started.pathname === pathname) return false;
  // null: an in-page #anchor jump, which leaves the navigation pending.
  return window.history.state === null || window.history.state === started.historyState;
}
