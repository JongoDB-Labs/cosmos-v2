/**
 * The CQL a routine runs, built by the server from validated numbers only:
 * never from text a user typed. Pure, so it is tested without a database.
 */
import type { StaleParams } from "./types";

/** Open items: to do or in progress. */
export const OPEN_CQL = "statusCategory IN (TODO, IN_PROGRESS)";

/** Open items whose status hasn't changed in `days` days, stalest first. */
export function staleCql(p: StaleParams): string {
  if (!Number.isInteger(p.days) || p.days < 1 || p.days > 365) throw new RangeError("days must be a whole number from 1 to 365");
  return `${OPEN_CQL} AND statusChanged < -${p.days}d${p.onlyMine ? " AND assignee = currentUser()" : ""} ORDER BY statusChanged ASC`;
}

/**
 * Open items created in [from, to), to the millisecond (`to` null: no end).
 * Exact instants, so the run can narrow a window until its query is under the
 * ids cap, and the in-memory (created, id) filter decides the cursor's own
 * instant.
 */
export function newItemsCql(from: Date, to: Date | null): string {
  return `${OPEN_CQL} AND created >= ${from.toISOString()}${to ? ` AND created < ${to.toISOString()}` : ""}`;
}

/** What a new item is compared with: open items from the last year. */
export const CANDIDATES_CQL = `${OPEN_CQL} AND created >= -365d`;
