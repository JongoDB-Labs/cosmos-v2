/**
 * Stand-up (USMCPO-58 1d): pure helpers shared by the Sprint board and its
 * tests. Client-safe: no server imports.
 */

/** One item's entry in the stand-up summary, as the endpoint returns it. */
export interface StandupItem {
  id: string;
  changes: ("status" | "assignee" | "sprint")[];
  inProgress: boolean;
  movedToDone: boolean;
  newComments: number | null;
  blocked: boolean;
}

/** Above this many shown cards, no summary is asked for (Owner question 2). */
export const STANDUP_MAX_ITEMS = 2000;

/** Ids per request: the endpoint's own limit. */
export const STANDUP_BATCH_SIZE = 500;

/**
 * Local 00:00 of the previous weekday: Tuesday → Monday, and Monday, Saturday
 * and Sunday → Friday. Built from local date parts, so a DST day still lands
 * on local midnight.
 */
export function lastWorkingDayStart(now: Date): Date {
  const d = new Date(now.getTime());
  d.setHours(0, 0, 0, 0);
  // Days back to the previous weekday, by today's weekday (0 = Sunday).
  const back = [2, 3, 1, 1, 1, 1, 1][d.getDay()];
  d.setDate(d.getDate() - back);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Milliseconds from `now` to the next local midnight (always > 0). */
export function msUntilLocalMidnight(now: Date): number {
  const next = new Date(now.getTime());
  next.setHours(24, 0, 0, 0);
  return Math.max(1, next.getTime() - now.getTime());
}

/** The local calendar date of `d`, as a comparable key. */
export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** `ids` in consecutive slices of at most `size`. */
export function chunkIds<T>(ids: readonly T[], size = STANDUP_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export interface PersonRowCounts {
  inProgress: number | null;
  doneSince: number | null;
  blocked: number | null;
}

/**
 * A person row's counts over the cards drawn in that lane: how many the
 * summary says are in progress, moved to done, blocked. Null each while there
 * is no summary. With `missingIsLoading` (a newer summary is still on its
 * way), also null while a lane card has no entry yet, so a row never shows a
 * partial number. Otherwise a card with no entry (the server dropped its id)
 * counts as none of the three.
 */
export function personRowCounts(
  laneCards: readonly { id: string }[],
  summaryById: ReadonlyMap<string, StandupItem> | null,
  missingIsLoading = false,
): PersonRowCounts {
  if (!summaryById || (missingIsLoading && laneCards.some((c) => !summaryById.has(c.id)))) {
    return { inProgress: null, doneSince: null, blocked: null };
  }
  let inProgress = 0;
  let doneSince = 0;
  let blocked = 0;
  for (const c of laneCards) {
    const s = summaryById.get(c.id);
    if (!s) continue;
    if (s.inProgress) inProgress += 1;
    if (s.movedToDone) doneSince += 1;
    if (s.blocked) blocked += 1;
  }
  return { inProgress, doneSince, blocked };
}
