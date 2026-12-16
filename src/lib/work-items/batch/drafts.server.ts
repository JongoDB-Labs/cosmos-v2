/**
 * Draft batches: create, read, save, append, discard. Only the creator of a
 * draft can see or change it. Saves are loose (unfinished rows are kept) and
 * conditional on the revision the page read, so two tabs never overwrite
 * each other and nothing touches a committed batch.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { ProblemError } from "@/lib/openapi/problem";
import { assertRefsInScope } from "@/lib/rbac/foreign-refs";
import { escapeLike } from "@/lib/query/like";
import {
  BATCH_MAX_OPEN_DRAFTS,
  BATCH_MAX_ROWS,
  BATCH_MAX_STORED_BYTES,
  type BatchFinding,
  type BatchRowDraft,
} from "@/lib/openapi/schemas/work-item-batch";
import { batchGate, loadOwnBatch, type BatchKey } from "./access.server";
import { loadBatchRefs, type BatchRefsView } from "./refs.server";
import { reviewHash } from "./review-hash.server";
import { normalizeRowsForSave, validateBatch, type RefType } from "./validate";

type Source = "WIZARD" | "ASSISTANT";
type BatchRow = Awaited<ReturnType<typeof loadOwnBatch>>;

export const TOO_MANY_DRAFTS = `You have ${BATCH_MAX_OPEN_DRAFTS} open plans in this project. Finish or discard one first.`;
export const TOO_MANY_ROWS = `A plan can hold at most ${BATCH_MAX_ROWS} items. Split it into smaller plans.`;
const CHANGED = "This plan changed in another tab or window. Reload it.";

export interface BatchSummary {
  id: string;
  projectId: string;
  source: Source;
  status: "DRAFT" | "COMMITTED" | "DISCARDED";
  revision: number;
  piIntervalId: string | null;
  rowCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BatchDetail extends BatchSummary {
  rows: BatchRowDraft[];
  result: Record<string, { id: string; ticketNumber: number }> | null;
  committedAt: string | null;
  findings: BatchFinding[];
  reviewHash: string;
  refs: BatchRefsView;
  /** Per type the rows use: the status its items start in (display name included). */
  startingStatus: Record<string, { key: string; name: string } | null>;
}

const rowsOf = (b: { rows: Prisma.JsonValue }) => (b.rows ?? []) as unknown as BatchRowDraft[];

function summary(b: BatchRow): BatchSummary {
  return {
    id: b.id,
    projectId: b.projectId,
    source: b.source,
    status: b.status,
    revision: b.revision,
    piIntervalId: b.piIntervalId,
    rowCount: rowsOf(b).length,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

/** The batch with the server's findings and review hash, and the refs the page needs. */
async function detail(ctx: AuthContext, b: BatchRow): Promise<BatchDetail> {
  const rows = rowsOf(b);
  const loaded = await loadBatchRefs(prisma, ctx, {
    orgId: b.orgId,
    projectId: b.projectId,
    piIntervalId: b.piIntervalId,
    rows,
    withInitialStatus: true,
  });
  const open = b.status === "DRAFT";
  const check = open ? validateBatch({ piIntervalId: b.piIntervalId, rows }, loaded.refs) : null;
  return {
    ...summary(b),
    rows,
    result: (b.result ?? null) as BatchDetail["result"],
    committedAt: b.committedAt?.toISOString() ?? null,
    findings: check?.findings ?? [],
    reviewHash: check ? reviewHash(b.revision, check) : "",
    refs: loaded.view,
    startingStatus: loaded.startingStatus,
  };
}

/** The types a save resolves `typeName` against: the org's and the project sector's built-ins. */
async function saveTypes(orgId: string, projectId: string, rows: readonly BatchRowDraft[]): Promise<RefType[]> {
  if (!rows.some((r) => !r.workItemTypeId && r.typeName)) return [];
  const project = await prisma.project.findFirstOrThrow({
    where: { id: projectId, orgId },
    select: { projectTemplate: { select: { sector: true } } },
  });
  const sector = project.projectTemplate?.sector || "software";
  return prisma.workItemType.findMany({
    where: { OR: [{ orgId }, { orgId: null, isBuiltIn: true, key: { startsWith: escapeLike(`${sector}.`) } }] },
    select: { id: true, key: true, name: true, defaultParentTypeKey: true },
  });
}

/** A PI named on a save must be an interval of this project (that it is a PI, the checks report). */
async function checkPi(orgId: string, projectId: string, piIntervalId: string | null | undefined) {
  if (piIntervalId) await assertRefsInScope({ orgId, projectId }, { interval: piIntervalId });
}

export async function listBatches(ctx: AuthContext, orgId: string, projectId: string): Promise<BatchSummary[]> {
  await batchGate(ctx, projectId);
  const rows = await prisma.workItemBatch.findMany({
    where: { orgId, projectId, createdById: ctx.userId, status: "DRAFT" },
    orderBy: { updatedAt: "desc" },
  });
  return rows.map(summary);
}

export async function getBatch(ctx: AuthContext, key: BatchKey): Promise<BatchDetail> {
  await batchGate(ctx, key.projectId);
  return detail(ctx, await loadOwnBatch(prisma, ctx, key));
}

export async function createBatch(
  ctx: AuthContext,
  where: { orgId: string; projectId: string },
  body: { piIntervalId?: string | null; rows?: BatchRowDraft[]; conversationId?: string | null },
  source: Source,
): Promise<BatchDetail> {
  await batchGate(ctx, where.projectId);
  const input = body.rows ?? [];
  if (input.length > BATCH_MAX_ROWS) throw new ProblemError(400, "invalid_request", TOO_MANY_ROWS);
  await checkPi(where.orgId, where.projectId, body.piIntervalId);
  const rows = normalizeRowsForSave(input, await saveTypes(where.orgId, where.projectId, input));

  const created = await prisma.$transaction(async (tx) => {
    // One create per (person, project) at a time, so two at once can't both
    // pass the count below.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-item-batch-drafts'), hashtext(${`${ctx.userId}:${where.projectId}`}))`;
    const open = await tx.workItemBatch.count({
      where: { orgId: where.orgId, projectId: where.projectId, createdById: ctx.userId, status: "DRAFT" },
    });
    if (open >= BATCH_MAX_OPEN_DRAFTS) throw new ProblemError(409, "conflict", TOO_MANY_DRAFTS);
    return tx.workItemBatch.create({
      data: {
        orgId: where.orgId,
        projectId: where.projectId,
        createdById: ctx.userId,
        source,
        conversationId: body.conversationId ?? null,
        piIntervalId: body.piIntervalId ?? null,
        rows: rows as unknown as Prisma.InputJsonValue,
      },
    });
  });
  return detail(ctx, created);
}

/**
 * The answer when a conditional write matched nothing: a committed batch's
 * stored result (a save that waited behind a commit never touches it), else 409.
 */
async function missed(ctx: AuthContext, key: BatchKey): Promise<BatchDetail> {
  const now = await loadOwnBatch(prisma, ctx, key);
  if (now.status === "COMMITTED") return detail(ctx, now);
  throw new ProblemError(409, "conflict", CHANGED);
}

export async function saveBatch(
  ctx: AuthContext,
  key: BatchKey,
  body: { revision: number; piIntervalId?: string | null; rows: BatchRowDraft[] },
): Promise<BatchDetail> {
  await batchGate(ctx, key.projectId);
  if (body.rows.length > BATCH_MAX_ROWS) throw new ProblemError(400, "invalid_request", TOO_MANY_ROWS);
  await checkPi(key.orgId, key.projectId, body.piIntervalId);
  const rows = normalizeRowsForSave(body.rows, await saveTypes(key.orgId, key.projectId, body.rows));
  const { count } = await prisma.workItemBatch.updateMany({
    where: { id: key.batchId, orgId: key.orgId, projectId: key.projectId, createdById: ctx.userId, status: "DRAFT", revision: body.revision },
    data: {
      rows: rows as unknown as Prisma.InputJsonValue,
      ...(body.piIntervalId !== undefined && { piIntervalId: body.piIntervalId }),
      revision: { increment: 1 },
    },
  });
  if (count === 0) return missed(ctx, key);
  return detail(ctx, await loadOwnBatch(prisma, ctx, key));
}

/** Why an append changed nothing. Cosmo answers each one in its own words. */
export type AppendMiss = "not_found" | "closed" | "changed" | "clash" | "rows" | "size";

/**
 * Add rows to the end of a draft Cosmo made in this conversation (it drafts a
 * plan over several calls). Every rule is a condition of the one conditional
 * write, so two appends at once can't together pass a cap, and a chunk can't
 * reuse a `tempId` already stored. A batch that is not the caller's own
 * assistant draft from this conversation is "not found", whatever its status.
 * A miss is returned, not thrown, and never carries the batch.
 */
export async function appendBatchRows(
  ctx: AuthContext,
  key: BatchKey,
  body: { revision: number; rows: BatchRowDraft[]; conversationId: string },
): Promise<{ batch: BatchDetail } | { miss: AppendMiss }> {
  await batchGate(ctx, key.projectId);
  if (body.rows.length > BATCH_MAX_ROWS) throw new ProblemError(400, "invalid_request", TOO_MANY_ROWS);
  const rows = normalizeRowsForSave(body.rows, await saveTypes(key.orgId, key.projectId, body.rows));
  const json = JSON.stringify(rows);
  const tempIds = rows.map((r) => r.tempId);
  // The result is built from the row this write returned, not a later read, so
  // a save on the page right after can't put its rows in Cosmo's answer.
  const updated = await prisma.$queryRaw<BatchRow[]>`
    UPDATE work_item_batches
    SET rows = rows || ${json}::jsonb, revision = revision + 1, updated_at = now()
    WHERE id = ${key.batchId}::uuid AND org_id = ${key.orgId}::uuid AND project_id = ${key.projectId}::uuid
      AND created_by_id = ${ctx.userId}::uuid AND source = 'ASSISTANT' AND conversation_id = ${body.conversationId}::uuid
      AND status = 'DRAFT' AND revision = ${body.revision}
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rows) e WHERE e->>'tempId' = ANY(${tempIds}::text[]))
      AND jsonb_array_length(rows) + ${rows.length} <= ${BATCH_MAX_ROWS}
      AND octet_length((rows || ${json}::jsonb)::text) <= ${BATCH_MAX_STORED_BYTES}
    RETURNING id, org_id AS "orgId", project_id AS "projectId", created_by_id AS "createdById",
      source::text AS source, conversation_id AS "conversationId", status::text AS status, revision,
      pi_interval_id AS "piIntervalId", rows, result, created_at AS "createdAt", updated_at AS "updatedAt",
      committed_at AS "committedAt"`;
  if (updated.length === 0) return { miss: await appendMiss(ctx, key, body.revision, body.conversationId, json, tempIds) };
  return { batch: await detail(ctx, updated[0]) };
}

/** Which condition of the append's write failed, read with the same filters. */
async function appendMiss(
  ctx: AuthContext,
  key: BatchKey,
  revision: number,
  conversationId: string,
  json: string,
  tempIds: string[],
): Promise<AppendMiss> {
  const [now] = await prisma.$queryRaw<{ status: string; revision: number; clash: boolean; overRows: boolean; overSize: boolean }[]>`
    SELECT status::text AS status, revision,
      EXISTS (SELECT 1 FROM jsonb_array_elements(rows) e WHERE e->>'tempId' = ANY(${tempIds}::text[])) AS clash,
      jsonb_array_length(rows) + ${tempIds.length} > ${BATCH_MAX_ROWS} AS "overRows",
      octet_length((rows || ${json}::jsonb)::text) > ${BATCH_MAX_STORED_BYTES} AS "overSize"
    FROM work_item_batches
    WHERE id = ${key.batchId}::uuid AND org_id = ${key.orgId}::uuid AND project_id = ${key.projectId}::uuid
      AND created_by_id = ${ctx.userId}::uuid AND source = 'ASSISTANT' AND conversation_id = ${conversationId}::uuid`;
  if (!now) return "not_found";
  if (now.status !== "DRAFT") return "closed";
  if (now.revision !== revision) return "changed";
  if (now.clash) return "clash";
  if (now.overRows) return "rows";
  if (now.overSize) return "size";
  // Every condition of the write passed here, so a check was added there
  // without one here.
  throw new Error("append missed for no known reason");
}

export async function discardBatch(ctx: AuthContext, key: BatchKey, revision: number): Promise<BatchSummary> {
  await batchGate(ctx, key.projectId);
  const { count } = await prisma.workItemBatch.updateMany({
    where: { id: key.batchId, orgId: key.orgId, projectId: key.projectId, createdById: ctx.userId, status: "DRAFT", revision },
    data: { status: "DISCARDED" },
  });
  if (count === 0) {
    const now = await loadOwnBatch(prisma, ctx, key);
    if (now.status === "COMMITTED") return summary(now);
    throw new ProblemError(409, "conflict", CHANGED);
  }
  return summary(await loadOwnBatch(prisma, ctx, key));
}
