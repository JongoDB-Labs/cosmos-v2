/**
 * Status tones for the PM dashboard's pills, labels and bars (USMCPO-114).
 *
 * A pill is two colours: its label (`ink`, a text token tested to clear 4.5:1
 * in every skin and mode) on a light tint of a fill (`fill`, the base status
 * colour). Before this, each pill used ONE colour for both, and that colour
 * was the fill, so the label read at 1.3-3.5:1. Some labels meant to be red
 * were written as `var(--status-blocked, #dc2626)`; `--status-blocked` (amber)
 * is defined in every skin, so the red fallback never showed, and Critical,
 * Missed, Rejected and Overdue read amber.
 *
 * Product code reaches the table only through `pillStyle`, `toneInk` and
 * `toneBar`; red-text.arch.test.ts keeps it that way, and
 * status-tone.contrast.test.ts measures every pair.
 */

/** The tint's strength: the fill at this percent over the page. */
export const PILL_TINT_PERCENT = 14;

export type Tone = "red" | "amber" | "green" | "blue" | "purple" | "orange" | "neutral";

const TONES: Record<Tone, { ink: string; fill: string }> = {
  red: { ink: "var(--danger)", fill: "var(--status-critical)" },
  amber: { ink: "var(--status-blocked-text)", fill: "var(--status-blocked)" },
  green: { ink: "var(--status-done-text)", fill: "var(--status-done)" },
  blue: { ink: "var(--status-progress-text)", fill: "var(--status-progress)" },
  purple: { ink: "var(--status-discovery-text)", fill: "var(--status-discovery)" },
  // No orange token exists; the label is red, the tint says "not quite Critical".
  orange: { ink: "var(--danger)", fill: "#ea580c" },
  neutral: { ink: "var(--status-neutral-text)", fill: "var(--text-muted)" },
};

/** For tests only. */
export const TONES_FOR_TEST: Readonly<Record<Tone, { readonly ink: string; readonly fill: string }>> = TONES;

/** A pill's label colour and its tint. */
export function pillStyle(tone: Tone): { color: string; backgroundColor: string } {
  const t = TONES[tone];
  return {
    color: t.ink,
    backgroundColor: `color-mix(in srgb, ${t.fill} ${PILL_TINT_PERCENT}%, transparent)`,
  };
}

/** The tone's text colour, for a plain label with no tint. */
export function toneInk(tone: Tone): string {
  return TONES[tone].ink;
}

/** The tone's fill, for a bar's `backgroundColor` only (never text). */
export function toneBar(tone: Tone): string {
  return TONES[tone].fill;
}
