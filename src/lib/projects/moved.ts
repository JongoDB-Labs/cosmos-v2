import { isUuid } from "@/lib/ids";

/**
 * A project whose tickets were moved into another project.
 *
 * The move script writes `settings.movedTo` on the OLD project, in the same
 * commit that moves its tickets. The tickets keep their order: old number `n`
 * becomes `n + offset` in the new project, for `1 <= n <= maxNumber`. From then
 * on the old project takes no new tickets, can't be deleted, and its old ticket
 * ids open the moved tickets (src/lib/projects/moved.server.ts).
 *
 * Nothing in the app writes the marker: `PUT projects/[projectId]` drops it
 * from the request (see `withoutMovedTo`).
 *
 * Pure: shared by server code and tests.
 */
export type MovedTo = {
  /** The project the tickets moved into. Lower case. */
  projectId: string;
  /** Added to an old ticket number to give the new one. */
  offset: number;
  /** The highest old ticket number that moved. */
  maxNumber: number;
};

/** Largest value of a Postgres `integer` (`ticket_number` is int4). */
const INT4_MAX = 2_147_483_647;

/**
 * The text every refusal for a moved project gives, word for word.
 *
 * It names no project on purpose. Someone who may read only the old project
 * must not learn the name of the project the tickets went to, and the
 * assistant may repeat a refusal word for word only when it is a fixed string
 * (`VERBATIM_REFUSALS` in src/lib/ai/egress/refusal.ts).
 */
export const PROJECT_MOVED_TEXT = "This project moved to another project. Its old ticket ids still work.";

/** The text a refused project delete gives. Names no project, for the same reason. */
export const PROJECT_MOVED_DELETE_TEXT =
  "This project can't be deleted: its old ticket ids point to tickets that moved to another project.";

/** The text a refused delete of the project tickets moved INTO gives. Names no project. */
export const PROJECT_MOVED_TARGET_DELETE_TEXT =
  "This project can't be deleted: old ticket ids of another project point to its tickets.";

function isWholeNumber(v: unknown, min: number): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= INT4_MAX;
}

/**
 * The marker in a project's settings, or null. Anything that is not exactly the
 * expected shape counts as no marker, so a stray or broken value never blocks a
 * project.
 */
export function movedToOf(settings: unknown): MovedTo | null {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  const m = (settings as Record<string, unknown>).movedTo;
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const { projectId, offset, maxNumber } = m as Record<string, unknown>;
  if (!isUuid(projectId) || !isWholeNumber(offset, 0) || !isWholeNumber(maxNumber, 1)) return null;
  // Every moved number must fit the column, so range queries never overflow.
  if (offset + maxNumber > INT4_MAX) return null;
  return { projectId: projectId.toLowerCase(), offset, maxNumber };
}

/**
 * The new ticket number for old number `n`, or null when `n` did not move (out
 * of range) or the sum does not fit the column.
 */
export function movedNumber(marker: MovedTo, n: number): number | null {
  if (!Number.isSafeInteger(n) || n < 1 || n > marker.maxNumber) return null;
  const next = n + marker.offset;
  return next <= INT4_MAX ? next : null;
}

/** Same project id, whatever the letter case of either spelling. */
export function sameProjectId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * A settings object from a request, without `movedTo`. The marker is written
 * only by the move script, so a settings save neither adds, changes nor clears
 * it. Dropped silently rather than refused, because clients send the whole
 * settings object back.
 */
export function withoutMovedTo<T>(settings: T): T {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return settings;
  if (!Object.prototype.hasOwnProperty.call(settings, "movedTo")) return settings;
  const rest = { ...(settings as Record<string, unknown>) };
  delete rest.movedTo;
  return rest as T;
}
