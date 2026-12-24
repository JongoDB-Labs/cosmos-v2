/**
 * Sprint health for a Portfolio card (USMCPO-60). Pure.
 *
 * Sprint dates are whole days, and the end date is INCLUSIVE: the sprint form
 * stores date-only values at UTC midnight, and the next sprint starts the day
 * after the end date (src/lib/intervals/next-sprint.ts). So the sprint runs
 * from UTC midnight of its start date to UTC midnight of the day AFTER its end
 * date.
 *
 * Health compares done items with time gone: on track when the share of items
 * done is at least the share of time gone. Items, not points (the codebase's
 * counting rule), and the done status, not `completedAt`.
 */
export type SprintHealth = "not_started" | "on_track" | "behind" | "ended" | "empty";

export interface SprintHealthResult {
  health: SprintHealth;
  /** "Day d of D"; null when the dates are inverted or the sprint hasn't started (USMCPO-91). */
  day: number | null;
  days: number | null;
  /** Rounded %s; null when they don't apply (inverted dates, empty sprint). */
  timePct: number | null;
  donePct: number | null;
}

const DAY_MS = 86_400_000;

/** UTC midnight of a date's calendar day. */
function utcDay(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function sprintHealth(input: {
  start: Date;
  end: Date;
  total: number;
  done: number;
  now: Date;
}): SprintHealthResult {
  const startAt = utcDay(input.start);
  const endDay = utcDay(input.end);
  // End before start: nothing sensible to measure.
  if (endDay < startAt) {
    return { health: "ended", day: null, days: null, timePct: null, donePct: null };
  }
  const endAt = endDay + DAY_MS; // exclusive
  const now = input.now.getTime();
  const days = Math.round((endAt - startAt) / DAY_MS);
  const today = utcDay(input.now);
  const day = Math.min(days, Math.max(1, Math.round((today - startAt) / DAY_MS) + 1));
  const timePct = Math.min(100, Math.max(0, Math.round((100 * (now - startAt)) / (endAt - startAt))));
  const donePct = input.total > 0 ? Math.round((100 * input.done) / input.total) : null;

  if (now < startAt) return { health: "not_started", day: null, days, timePct: 0, donePct };
  if (now >= endAt) return { health: "ended", day, days, timePct: 100, donePct };
  if (input.total === 0) return { health: "empty", day, days, timePct, donePct: null };
  return { health: (donePct ?? 0) >= timePct ? "on_track" : "behind", day, days, timePct, donePct };
}
