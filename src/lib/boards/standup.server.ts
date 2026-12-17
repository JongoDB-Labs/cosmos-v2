import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { loadStatusCategories } from "@/lib/boards/status-categories.server";
import { readableCommentsWhere } from "@/lib/work-items/read.server";

/**
 * The stand-up summary for a Team-layout sprint board (USMCPO-58 1d).
 *
 * Called only after the route's gates (session, project, visibility,
 * BOARD_READ, ITEM_READ, board team, the switch), always with the DATABASE
 * ids of the org and project, never a raw path value.
 *
 * Every item read repeats the item rule (this org, this project, not
 * archived), by join or relation filter, so an item moved to another project
 * or archived between two reads is never counted: it keeps its entry with no
 * changes, no comments and not blocked.
 *
 * Returns kinds, flags and counts only. Status keys, values, user ids, comment
 * text and the other end of a link never leave this function.
 */

export type StandupChange = "status" | "assignee" | "sprint";

export interface StandupItemSummary {
  id: string;
  changes: StandupChange[];
  inProgress: boolean;
  movedToDone: boolean;
  newComments: number | null;
  blocked: boolean;
}

const KIND_OF_FIELD: Record<string, StandupChange> = {
  columnKey: "status",
  assigneeId: "assignee",
  intervalId: "sprint",
};
/** Output order of the kinds on one item, whatever order the rows come in. */
const KIND_ORDER: StandupChange[] = ["status", "assignee", "sprint"];

export async function loadStandupSummary(args: {
  orgId: string;
  projectId: string;
  /** Lower-case, de-duplicated, in request order. */
  ids: string[];
  since: Date;
  countComments: boolean;
}): Promise<StandupItemSummary[]> {
  const { orgId, projectId: pid, ids, since, countComments } = args;

  // 1. Kept items: only this org's and project's non-archived items.
  const kept = await prisma.workItem.findMany({
    where: { id: { in: ids }, orgId, projectId: pid, archivedAt: null },
    select: { id: true, columnKey: true },
  });
  if (kept.length === 0) return [];
  const keptIds = kept.map((k) => k.id);

  // 2. Changes: the latest row per item and field since `since`. created_at is
  // a UTC timestamp without a zone (history.server.ts).
  // Known limit: renaming a status key cascades to work_items but not to
  // activities.new_value, so a move into a DONE status that is renamed in the
  // same window reads as not done.
  const sinceIso = since.toISOString();
  const changeRows = await prisma.$queryRaw<{ itemId: string; field: string; newStatus: string | null }[]>(Prisma.sql`
    SELECT DISTINCT ON (a.work_item_id, a.field)
           a.work_item_id::text AS "itemId", a.field,
           CASE WHEN a.field = 'columnKey' THEN a.new_value END AS "newStatus"
      FROM activities a
      JOIN work_items w ON w.id = a.work_item_id
     WHERE a.org_id = ${orgId}::uuid
       AND w.org_id = ${orgId}::uuid AND w.project_id = ${pid}::uuid AND w.archived_at IS NULL
       AND a.work_item_id = ANY(${keptIds}::uuid[])
       AND a.field IN ('columnKey', 'assigneeId', 'intervalId')
       AND a.action = 'updated'
       AND a.created_at >= (${sinceIso}::timestamptz AT TIME ZONE 'UTC')
     ORDER BY a.work_item_id, a.field, a.created_at DESC, a.id DESC`);

  // 3. Categories of the current statuses and of each latest move's target.
  const statusKeys = new Set<string>();
  for (const k of kept) statusKeys.add(k.columnKey);
  for (const r of changeRows) if (r.newStatus) statusKeys.add(r.newStatus);
  const categories = new Map(
    (await loadStatusCategories(prisma, pid, [...statusKeys])).map((s) => [s.key, s.category] as const),
  );

  // 4. Comments since `since`, with the comments GET's filter. Only when the
  // caller passes COMMENT_READ on this project.
  const commentCounts = new Map<string, number>();
  if (countComments) {
    const groups = await prisma.comment.groupBy({
      by: ["workItemId"],
      where: {
        orgId,
        workItemId: { in: keptIds },
        workItem: { orgId, projectId: pid, archivedAt: null },
        createdAt: { gte: since },
        ...(await readableCommentsWhere(orgId)),
      },
      _count: { _all: true },
    });
    for (const g of groups) if (g.workItemId) commentCounts.set(g.workItemId, g._count._all);
  }

  // 5. Blocked: A BLOCKS B blocks B; A BLOCKED_BY B blocks A (relation-filters
  // blockedItemIds), with the other end required to be in this project.
  const [blockedTargets, blockedSources] = await Promise.all([
    prisma.workItemLink.groupBy({
      by: ["targetItemId"],
      where: {
        orgId,
        type: "BLOCKS",
        targetItemId: { in: keptIds },
        targetItem: { projectId: pid, archivedAt: null },
        sourceItem: { orgId, projectId: pid },
      },
    }),
    prisma.workItemLink.groupBy({
      by: ["sourceItemId"],
      where: {
        orgId,
        type: "BLOCKED_BY",
        sourceItemId: { in: keptIds },
        sourceItem: { projectId: pid, archivedAt: null },
        targetItem: { orgId, projectId: pid },
      },
    }),
  ]);
  const blocked = new Set<string>([
    ...blockedTargets.map((r) => r.targetItemId),
    ...blockedSources.map((r) => r.sourceItemId),
  ]);

  const changesById = new Map<string, Set<StandupChange>>();
  const doneById = new Set<string>();
  for (const r of changeRows) {
    const kind = KIND_OF_FIELD[r.field];
    if (!kind) continue;
    let set = changesById.get(r.itemId);
    if (!set) changesById.set(r.itemId, (set = new Set()));
    set.add(kind);
    // The latest move since `since` went into a DONE status. An unknown key is not DONE.
    if (kind === "status" && r.newStatus && categories.get(r.newStatus) === "DONE") doneById.add(r.itemId);
  }

  const columnOf = new Map(kept.map((k) => [k.id, k.columnKey] as const));
  // Every kept id gets one entry, in request order.
  return ids
    .filter((id) => columnOf.has(id))
    .map((id) => {
      const set = changesById.get(id);
      return {
        id,
        changes: set ? KIND_ORDER.filter((k) => set.has(k)) : [],
        inProgress: categories.get(columnOf.get(id)!) === "IN_PROGRESS",
        movedToDone: doneById.has(id),
        newComments: countComments ? (commentCounts.get(id) ?? 0) : null,
        blocked: blocked.has(id),
      };
    });
}
