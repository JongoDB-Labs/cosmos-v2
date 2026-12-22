/**
 * The batch commit's bulk inserts of assignee and activity rows, each one SQL
 * statement whatever the count (USMCPO-86): they run under the project's
 * ticket lock, where Prisma building a large multi-row insert in Node was
 * most of the time the lock was held.
 *
 * Each runs in the caller's transaction. Rows go in input order; `created_at`
 * is this call's moment, sent as ISO text and stored in UTC, as Prisma sent
 * it. A foreign-key or deadlock failure carries the ORM's code
 * (asOrmWriteError). The column lists are held by raw-insert-columns.db.test.ts.
 */
import type { Prisma } from "@prisma/client";
import { asOrmWriteError } from "@/lib/db/raw-write-errors";

type RawWriter = Pick<Prisma.TransactionClient, "$executeRaw">;

/** Assignee rows: who, on which item, at which position (0 is the primary). */
export async function insertAssigneeRows(
  tx: RawWriter,
  rows: readonly { workItemId: string; userId: string; sortOrder: number }[],
): Promise<void> {
  if (rows.length === 0) return;
  const at = new Date().toISOString();
  await asOrmWriteError(
    "WorkItemAssignee",
    tx.$executeRaw`
      INSERT INTO work_item_assignees (work_item_id, user_id, sort_order, created_at)
      SELECT a.work_item_id, a.user_id, a.sort_order, ${at}::timestamptz AT TIME ZONE 'UTC'
      FROM unnest(${rows.map((r) => r.workItemId)}::uuid[], ${rows.map((r) => r.userId)}::uuid[], ${rows.map((r) => r.sortOrder)}::int[])
           WITH ORDINALITY AS a(work_item_id, user_id, sort_order, ord)
      ORDER BY a.ord
    `,
  );
}

/** One "created" activity per item, by the given user. */
export async function insertCreatedActivities(
  tx: RawWriter,
  orgId: string,
  userId: string,
  workItemIds: readonly string[],
): Promise<void> {
  if (workItemIds.length === 0) return;
  const at = new Date().toISOString();
  await asOrmWriteError(
    "Activity",
    tx.$executeRaw`
      INSERT INTO activities (org_id, work_item_id, user_id, action, created_at)
      SELECT ${orgId}::uuid, a.work_item_id, ${userId}::uuid, 'created', ${at}::timestamptz AT TIME ZONE 'UTC'
      FROM unnest(${[...workItemIds]}::uuid[]) WITH ORDINALITY AS a(work_item_id, ord)
      ORDER BY a.ord
    `,
  );
}
