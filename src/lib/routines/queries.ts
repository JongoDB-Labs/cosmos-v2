/**
 * The CQL a routine runs, built by the server from validated numbers only:
 * never from text a user typed. Pure, so it is tested without a database.
 */
import type { StaleParams } from "./types";

const OPEN = "statusCategory IN (TODO, IN_PROGRESS)";
const DAY_MS = 86_400_000;

/** Open items whose status hasn't changed in `days` days, stalest first. */
export function staleCql(p: StaleParams): string {
  if (!Number.isInteger(p.days) || p.days < 1 || p.days > 365) throw new RangeError("days must be a whole number from 1 to 365");
  return `${OPEN} AND statusChanged < -${p.days}d${p.onlyMine ? " AND assignee = currentUser()" : ""} ORDER BY statusChanged ASC`;
}

/**
 * Open items created on or after the day before `since`: a window wider than
 * the cursor, narrowed exactly in memory on (created, id).
 */
export function newItemsCql(since: Date, now: Date): string {
  const days = Math.min(365, Math.max(1, Math.ceil((now.getTime() - since.getTime()) / DAY_MS) + 1));
  return `${OPEN} AND created >= -${days}d`;
}

/** What a new item is compared with: open items from the last year. */
export const CANDIDATES_CQL = `${OPEN} AND created >= -365d`;
