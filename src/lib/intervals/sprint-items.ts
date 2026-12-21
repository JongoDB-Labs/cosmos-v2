import type { Prisma } from "@prisma/client";

/** When the sprint was completed, in ms; null when the report doesn't say. `report` is an untyped JSON column. */
function reportCompletedAt(report: unknown): number | null {
  if (report === null || typeof report !== "object") return null;
  const raw = (report as Record<string, unknown>).completedAt;
  if (typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Does this item count in this sprint's numbers? (USMCPO-71)
 *
 * An archived item doesn't, except in a finished sprint when it was archived
 * after the sprint was completed: otherwise tidying up old work would slowly
 * empty past Reviews and lower velocity. A finished sprint with no recorded
 * completion time (completed by a plain edit) counts everything, because
 * nothing says whether the item was archived before or after.
 *
 * A sprint's item lists and counts use `sprintItemsWhere` instead, which leaves
 * out every archived item, as the board does.
 */
export function countsInSprint(
  item: { archivedAt: Date | string | null },
  sprint: { status: string; report: unknown },
): boolean {
  if (!item.archivedAt) return true;
  if (sprint.status !== "COMPLETED") return false;
  const completedAt = reportCompletedAt(sprint.report);
  return completedAt === null || new Date(item.archivedAt).getTime() > completedAt;
}

/**
 * The work items a sprint's lists and counts show: this project's own, not
 * archived (USMCPO-70, 71). Review and analytics use `countsInSprint` instead,
 * which also keeps a finished sprint's items archived after it was completed.
 * `projectId` may be a set (`{ in: [...] }`) for a count across projects.
 */
export function sprintItemsWhere(orgId: string, projectId: string | { in: string[] }): Prisma.WorkItemWhereInput {
  return { orgId, projectId, archivedAt: null };
}
