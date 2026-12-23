/**
 * Commit a draft batch: create every planned work item in one transaction
 * (all or nothing), safe to call twice.
 *
 * Order matters for the locks other requests wait on:
 *  - Before the transaction: the request gate (browser only, project
 *    visible, ITEM_CREATE), the ITEM_CREATE policy check once per assignee,
 *    which existing parents the caller can read (CQL scope), and the full
 *    checks with the review hash. A refusal there first reads the batch
 *    again: if another submit committed it meanwhile, its result is the answer.
 *  - Inside it, on the locked batch row and before the project's ticket lock:
 *    the status and revision, the refs reloaded and the full checks and hash
 *    again (existing parents limited to those found readable before), and the
 *    assignees' org membership. The permission and readability checks are NOT
 *    repeated there: access changed during those few seconds is treated like
 *    access changed just after the commit, as single create and bulk edit do.
 *  - The ticket lock is held from the allocation to the commit. Labels are
 *    resolved once, right after it, in sorted order.
 *  - The audit rows go last, in one insert: the audit chain's lock is
 *    instance-wide and held to the commit, so it is taken as late as possible.
 *  - The bulk writes under the lock are each one SQL statement, so the lock
 *    waits on the database, not on building statements in Node (USMCPO-86).
 *
 * Nothing under src/lib/ai may import this module (batch-commit.arch.test.ts):
 * only a person's click commits a batch.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { batchCorrelationId } from "@/lib/automation/batch-marker";
import type { AuthContext } from "@/lib/rbac/check";
import { ProblemError } from "@/lib/openapi/problem";
import { requireAccessForEach } from "@/lib/abac/require-access";
import { itemCreateRows } from "@/lib/work-items/create-access";
import { allocateSortOrder, allocateTicketNumbers } from "@/lib/work-items/allocate";
import { createWorkItemRows, type NewWorkItemRow } from "@/lib/work-items/write.server";
import { addLabelsToNewItems, resolveLabels } from "@/lib/work-items/labels";
import { assertAssigneesInOrg, assigneeSetData } from "@/lib/work-items/apply-change.server";
import { logAuditMany, type AuditEntry } from "@/lib/audit";
import { publishToOrg } from "@/lib/realtime/broker";
import { storeEmbedding } from "@/lib/rag/embed";
import type { BatchFinding, BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import type { WriteMeta } from "@/lib/work-items/events.server";
import { loadBatchRefs } from "./refs.server";
import { insertAssigneeRows, insertCreatedActivities } from "./rows.server";
import { reviewHash } from "./review-hash.server";
import { depthOrder, tagFold, validateBatch, type BatchCheck } from "./validate";
import { batchGate, loadOwnBatch, type BatchKey } from "./access.server";

export type BatchResult = Record<string, { id: string; ticketNumber: number }>;

export interface CommitOutcome {
  batchId: string;
  result: BatchResult;
  alreadyCommitted: boolean;
}

/** A commit refused because of the plan's contents: 422 (errors) or 409 (changed since review). */
export class BatchCheckError extends ProblemError {
  constructor(
    status: 409 | 422,
    detail: string,
    readonly findings: BatchFinding[],
    readonly reviewHash: string | null,
  ) {
    super(status, status === 409 ? "conflict" : "invalid_request", detail, undefined, findings);
    this.name = "BatchCheckError";
  }
}

const CHANGED = "This plan changed. Review it again.";
const SOMETHING_CHANGED = "Something changed. Review again.";
const HAS_ERRORS = "Some items need fixing before they can be created.";

/**
 * Hooks for the DB tests: after the batch is loaded and before its refs are
 * (to hold a second request there), after the checks before the transaction
 * (to change something in between), when the ticket lock was taken, and when
 * the audit insert starts.
 */
export interface CommitObserver {
  beforeRefs?: () => Promise<void>;
  afterPreflight?: () => Promise<void>;
  onTicketLock?: () => void;
  onAuditStart?: () => void;
}

type Stored = { status: string; revision: number; result: Prisma.JsonValue; piIntervalId: string | null; rows: Prisma.JsonValue; source: string };

const rowsOf = (b: Stored) => (b.rows ?? []) as unknown as BatchRowDraft[];

function checked(revision: number, check: BatchCheck) {
  return { check, hash: reviewHash(revision, check) };
}

/**
 * Check the stored revision against the one sent: a committed batch answers
 * with its result, a discarded or newer one is a 409.
 */
function settled(batchId: string, b: Stored, revision: number): CommitOutcome | null {
  if (b.status === "COMMITTED") return { batchId, result: (b.result ?? {}) as BatchResult, alreadyCommitted: true };
  if (b.status === "DISCARDED" || b.revision !== revision) throw new BatchCheckError(409, CHANGED, [], null);
  return null;
}

const isDeadlock = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError &&
  (e.code === "P2034" || (e.code === "P2010" && ["40P01", "40001"].includes(String((e.meta as { code?: unknown } | undefined)?.code))));

export async function commitBatch(
  ctx: AuthContext,
  key: BatchKey,
  sent: { revision: number; reviewHash: string },
  observer: CommitObserver = {},
): Promise<CommitOutcome> {
  try {
    return await commitOnce(ctx, key, sent, observer);
  } catch (e) {
    // A brand-new label added in the other order by a create elsewhere can
    // deadlock with the batch; Postgres aborts one side. Retry once.
    if (!isDeadlock(e)) throw e;
    return commitOnce(ctx, key, sent, observer);
  }
}

async function commitOnce(
  ctx: AuthContext,
  key: BatchKey,
  sent: { revision: number; reviewHash: string },
  observer: CommitObserver,
): Promise<CommitOutcome> {
  const { orgId, projectId, batchId } = key;

  // 1. The request gate, then the batch (its creator's only).
  await batchGate(ctx, projectId);
  const loaded = await loadOwnBatch(prisma, ctx, key);
  // 2-3. Already committed: its answer. Discarded or changed: 409.
  const done = settled(batchId, loaded, sent.revision);
  if (done) return done;
  const rows = rowsOf(loaded);

  // 4. Permissions (once per assignee, as single create), parents, checks.
  await requireAccessForEach(
    ctx,
    "ITEM_CREATE",
    rows.flatMap((r) => itemCreateRows(ctx.userId, projectId, [...new Set(r.assigneeIds ?? [])])),
  );
  await observer.beforeRefs?.();
  const pre = await loadBatchRefs(prisma, ctx, {
    orgId,
    projectId,
    piIntervalId: loaded.piIntervalId,
    rows,
    withInitialStatus: true,
  });
  const first = checked(loaded.revision, validateBatch({ piIntervalId: loaded.piIntervalId, rows }, pre.refs));
  if (first.check.hasErrors || first.hash !== sent.reviewHash) {
    // Another submit may have committed this batch meanwhile: its new labels
    // remove a "new tag" warning, so this one's hash no longer matches. Read
    // the batch again first; if it is committed, answer with its result.
    const now = await loadOwnBatch(prisma, ctx, key);
    if (now.status === "COMMITTED") return { batchId, result: (now.result ?? {}) as BatchResult, alreadyCommitted: true };
    if (first.check.hasErrors) throw new BatchCheckError(422, HAS_ERRORS, first.check.findings, first.hash);
    throw new BatchCheckError(409, SOMETHING_CHANGED, first.check.findings, first.hash);
  }

  // The marker makes every automation run this commit starts count as one (batch-marker.ts).
  const meta: WriteMeta = { actorId: ctx.userId, source: "IMPORT", correlationId: batchCorrelationId(batchId) };
  await observer.afterPreflight?.();

  const outcome = await prisma.$transaction(
    async (tx) => {
      // 1. Lock the batch row, by the same keys.
      const locked = await tx.$queryRaw<Stored[]>`
        SELECT status::text AS status, revision, result, pi_interval_id AS "piIntervalId", rows, source::text AS source
        FROM work_item_batches
        WHERE id = ${batchId}::uuid AND org_id = ${orgId}::uuid AND project_id = ${projectId}::uuid AND created_by_id = ${ctx.userId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new ProblemError(404, "not_found", "Plan not found");
      // 2. A double click waits on the lock above, then gets the first click's answer.
      const again = settled(batchId, locked[0], sent.revision);
      if (again) return again;

      // 3. Reload with tx, intervals held FOR SHARE until the commit ends.
      const inTx = await loadBatchRefs(tx, ctx, {
        orgId,
        projectId,
        piIntervalId: locked[0].piIntervalId,
        rows,
        readableParentIds: pre.readableParentIds,
        lockIntervals: true,
        withInitialStatus: true,
      });
      const second = checked(locked[0].revision, validateBatch({ piIntervalId: locked[0].piIntervalId, rows }, inTx.refs));
      if (second.check.hasErrors) throw new BatchCheckError(422, HAS_ERRORS, second.check.findings, second.hash);
      if (second.hash !== sent.reviewHash) throw new BatchCheckError(409, SOMETHING_CHANGED, second.check.findings, second.hash);
      const plan = depthOrder(second.check.plan);
      await assertAssigneesInOrg(tx, orgId, [...new Set(plan.flatMap((r) => r.assigneeIds))]);

      // 4. The ticket lock, then every label once, sorted.
      const firstTicket = await allocateTicketNumbers(tx, { orgId, projectId }, plan.length);
      observer.onTicketLock?.();
      const allTags = new Map<string, string>();
      for (const r of plan) for (const t of r.tags) if (!allTags.has(tagFold(t))) allTags.set(tagFold(t), t);
      const sortedTags = [...allTags.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, name]) => name);
      if (sortedTags.length > 0) await resolveLabels(tx, orgId, sortedTags);
      const nextSort = new Map<string, number>();
      for (const columnKey of new Set(plan.map((r) => r.columnKey!))) {
        nextSort.set(columnKey, await allocateSortOrder(tx, { orgId, projectId, columnKey }));
      }

      // 5. Parents first, in one statement; the assignee sets in one more.
      const created = new Map<string, { id: string; ticketNumber: number }>();
      for (const [i, r] of plan.entries()) created.set(r.tempId, { id: randomUUID(), ticketNumber: firstTicket + i });
      const now = new Date();
      await createWorkItemRows(
        tx,
        plan.map((r): NewWorkItemRow => {
          const sortOrder = nextSort.get(r.columnKey!)!;
          nextSort.set(r.columnKey!, sortOrder + 1);
          return {
            id: created.get(r.tempId)!.id,
            orgId,
            projectId,
            workItemTypeId: r.workItemTypeId,
            title: r.title,
            description: r.description,
            columnKey: r.columnKey!,
            // The first assignee is the primary, as Create writes it (assigneeSetData).
            assigneeId: r.assigneeIds[0] ?? null,
            priority: r.priority,
            intervalId: r.intervalId,
            teamId: r.teamId,
            parentId: !r.parent ? null : "tempId" in r.parent ? created.get(r.parent.tempId)!.id : r.parent.itemId,
            ticketNumber: created.get(r.tempId)!.ticketNumber,
            storyPoints: r.storyPoints,
            originalEstimate: r.originalEstimate,
            sortOrder,
            startDate: r.startDate ? new Date(`${r.startDate}T00:00:00Z`) : null,
            dueDate: r.dueDate ? new Date(`${r.dueDate}T00:00:00Z`) : null,
            columnEnteredAt: now,
            // No tags here: the writer stores none, and addLabelsToNewItems below sets them.
            createdById: ctx.userId,
          };
        }),
        meta,
      );
      const assignees = plan.flatMap((r) => assigneeSetData(r.assigneeIds).assignees.create.map((a) => ({ ...a, workItemId: created.get(r.tempId)!.id })));
      await insertAssigneeRows(tx, assignees);

      // 6. Labels for every item in a fixed number of statements (and each
      // tagged item's tags event, as single create records); activity in one insert.
      await addLabelsToNewItems(
        tx,
        orgId,
        plan.map((r) => ({ workItemId: created.get(r.tempId)!.id, names: r.tags })),
        meta,
      );
      await insertCreatedActivities(tx, orgId, ctx.userId, plan.map((r) => created.get(r.tempId)!.id));

      // 7. The batch is done; its result answers any retry.
      const result: BatchResult = Object.fromEntries(created);
      await tx.workItemBatch.update({
        where: { id: batchId },
        data: { status: "COMMITTED", committedAt: now, result },
      });

      // 8. Last: the audit rows, in one insert.
      const entries: AuditEntry[] = plan.map((r) => ({
        orgId,
        userId: ctx.userId,
        action: "work_item.created",
        entity: "work_item",
        entityId: created.get(r.tempId)!.id,
        metadata: {
          title: r.title,
          workItemTypeId: r.workItemTypeId,
          ticketNumber: String(created.get(r.tempId)!.ticketNumber),
          batchId,
        },
      }));
      entries.push({
        orgId,
        userId: ctx.userId,
        action: "work_item_batch.committed",
        entity: "work_item_batch",
        entityId: batchId,
        metadata: { projectId, count: plan.length, source: locked[0].source },
      });
      observer.onAuditStart?.();
      await logAuditMany(entries, tx);

      return { batchId, result, alreadyCommitted: false } satisfies CommitOutcome;
    },
    { timeout: 30_000, maxWait: 10_000 },
  );

  if (!outcome.alreadyCommitted) afterCommit(orgId, projectId, outcome.result, rows);
  return outcome;
}

/** Best effort, after the commit: never fails the answer. */
function afterCommit(orgId: string, projectId: string, result: BatchResult, rows: readonly BatchRowDraft[]) {
  try {
    publishToOrg(orgId, "work-item.created", { projectId, count: Object.keys(result).length, batch: true });
  } catch {
    /* a broker error never breaks the commit's answer */
  }
  const queue = rows
    .filter((r) => result[r.tempId])
    .map((r) => ({ id: result[r.tempId].id, text: `${(r.title ?? "").trim()}\n${r.description ?? ""}` }));
  void (async () => {
    const CONCURRENCY = 4;
    for (let i = 0; i < queue.length; i += CONCURRENCY) {
      await Promise.all(
        queue.slice(i, i + CONCURRENCY).map((q) =>
          storeEmbedding("work_items", q.id, q.text).catch((err: unknown) =>
            console.warn("[rag] failed to persist work item embedding:", (err as Error).message),
          ),
        ),
      );
    }
  })();
}
