/**
 * Burn colours for the PM dashboard's spend bars (vendor tracker, CLIN burn
 * tracker, the dashboard's CLIN burn panel). USMCPO-110.
 *
 * One state, two colours: the bar is a fill, so it takes the base status
 * token (#991B1B red would vanish on the dark track); the percentage next to
 * it is text, so it takes the `-text` token, which clears 4.5:1 in every skin
 * and mode (badge-contrast.test.ts, danger-contrast.test.ts). Before this the
 * components returned one colour for both and named tokens no skin defines
 * (`--success`, `--warning`, `--status-warn`), so the fallback hex showed.
 */
export type BurnState = "ok" | "warn" | "over";

/** Over 100% is over; at or above `warnAt` is warn; else ok. */
export function burnState(pct: number, warnAt: number): BurnState {
  if (pct > 100) return "over";
  if (pct >= warnAt) return "warn";
  return "ok";
}

export const BURN_BAR: Record<BurnState, string> = {
  ok: "var(--status-done)",
  warn: "var(--status-blocked)",
  over: "var(--status-critical)",
};

export const BURN_TEXT: Record<BurnState, string> = {
  ok: "var(--status-done-text)",
  warn: "var(--status-blocked-text)",
  over: "var(--danger)",
};
