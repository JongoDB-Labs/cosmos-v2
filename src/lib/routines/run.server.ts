/**
 * Running Cosmo routines: the scheduled job and Run now.
 *
 *  1. Claim. Due routines are taken with FOR UPDATE SKIP LOCKED, five at a
 *     time; in the same transaction `next_run_at` moves to the next slot and a
 *     PENDING run row is inserted. A partial unique key on (routine, slot) for
 *     SCHEDULED rows means one slot can never run twice. A slot missed while
 *     the jobs were down is recorded as MISSED (schedule.ts `missedSlot`).
 *  2. Sweep. A PENDING row older than ten minutes was interrupted (a deploy, a
 *     timeout). While its slot is still inside the one-hour window it is run
 *     again; after that it is SKIPPED ("interrupted"). Interrupted runs are the
 *     platform's fault, so they never count towards the failure pause.
 *  3. Run, as the owner (context.server.ts), with a 30 s budget. Findings are
 *     stored as ids and scores only.
 *  4. Tell the owner (bell, counts only) when a scheduled run found something
 *     not in the last good run, or always if they asked. Run now never
 *     notifies: the person is looking at the page.
 *
 * No model is called and no connector is reachable from here; an architecture
 * test walks this file's imports to keep it so.
 */
import { Prisma, type CosmoRoutine, type CosmoRoutineRunStatus } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { executeCql, matchingItemIds } from "@/lib/query/execute.server";
import { IDS_ONLY_MAX } from "@/lib/query/ids-limit";
import { missedSlot, nextRun, parseSchedule } from "@/lib/query/schedule";
import { tooLateToSend } from "@/lib/jobs/side-effect-window";
import { redactMessage } from "@/lib/jobs/runner";
import { createNotification } from "@/lib/notifications/create";
import { logAudit } from "@/lib/audit";
import { getBrand } from "@/lib/brand";
import { routineContext } from "./context.server";
import { byCreated, findDuplicatePairs, type DupItem } from "./duplicates";
import { CANDIDATES_CQL, newItemsCql, staleCql } from "./queries";
import { ROUTINE_LIMITS, countNew, notificationText, pairKey, readFindings, staleParams, type Finding } from "./types";

/** Routines claimed per batch: 5 x 30 s fits the job's 4-minute budget. */
const BATCH = 5;
export const ROUTINE_TIMEOUT_MS = 30_000;
/** A PENDING row older than this was interrupted. */
export const STUCK_MS = 10 * 60_000;
const QUERY_TIMEOUT_MS = 10_000;
const FIRST_LOOKBACK_MS = 7 * 86_400_000;
/** Advisory-lock namespace for routines (automation is 20205, dependencies 20210). */
export const ROUTINES_LOCK_NAMESPACE = 20211;

export const routinesPageUrl = (routineId: string) => `/assistant/routines?routine=${routineId}`;

export interface RunSummary {
  claimed: number;
  ran: number;
  missed: number;
  retried: number;
  interrupted: number;
}

type ClaimedRow = { id: string; cron: string; timezone: string; next_run_at: Date; org_id: string };

/** Claim due routines and queue one run each, atomically. Returns the run ids to execute. */
async function claim(now: Date): Promise<{ runIds: string[]; claimed: number; missed: number }> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<ClaimedRow[]>(Prisma.sql`
      SELECT id, cron, timezone, next_run_at, org_id FROM cosmo_routines
      WHERE next_run_at <= ${now} AND paused_at IS NULL
      ORDER BY next_run_at
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED`);
    const runIds: string[] = [];
    let missed = 0;
    for (const d of due) {
      const sched = parseSchedule(d.cron);
      const next = "error" in sched ? null : nextRun(sched, d.timezone, now);
      const late = missedSlot(d.next_run_at, next, now);
      await tx.cosmoRoutine.update({
        where: { id: d.id },
        data: next
          ? { nextRunAt: next }
          : { pausedAt: now, pausedBy: "SYSTEM", pausedReason: "the schedule no longer runs" },
      });
      const status: CosmoRoutineRunStatus = late ? "MISSED" : "PENDING";
      const inserted = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO cosmo_routine_runs (id, org_id, routine_id, trigger, slot_at, status, error, created_at)
        VALUES (gen_random_uuid(), ${d.org_id}::uuid, ${d.id}::uuid, 'SCHEDULED', ${d.next_run_at}, ${status}::"CosmoRoutineRunStatus",
                ${late ? "missed: the scheduled time passed while background jobs were down" : null}, ${now})
        ON CONFLICT DO NOTHING
        RETURNING id`);
      if (late) missed++;
      else if (inserted[0]) runIds.push(inserted[0].id);
    }
    return { runIds, claimed: due.length, missed };
  });
}

/**
 * Interrupted runs: retried while their slot is within the hour, else SKIPPED.
 * Each row is taken by one UPDATE, so two workers never both retry it.
 */
export async function sweepInterrupted(now: Date): Promise<{ retry: string[]; skipped: number }> {
  const cutoff = new Date(now.getTime() - STUCK_MS);
  const windowStart = new Date(now.getTime() - 60 * 60_000);
  const retry = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    UPDATE cosmo_routine_runs SET created_at = ${now}
    WHERE status = 'PENDING' AND created_at < ${cutoff} AND trigger = 'SCHEDULED' AND slot_at >= ${windowStart}
    RETURNING id`);
  const skipped = await prisma.cosmoRoutineRun.updateMany({
    where: { status: "PENDING", createdAt: { lt: cutoff } },
    data: { status: "SKIPPED", error: "interrupted" },
  });
  return { retry: retry.map((r) => r.id), skipped: skipped.count };
}

/** Run everything due, in batches, until nothing is due or the signal aborts. */
export async function runDueRoutines(opts: { now?: Date; signal?: AbortSignal } = {}): Promise<RunSummary> {
  const now = opts.now ?? new Date();
  const summary: RunSummary = { claimed: 0, ran: 0, missed: 0, retried: 0, interrupted: 0 };
  const swept = await sweepInterrupted(now);
  summary.interrupted = swept.skipped;
  for (const id of swept.retry) {
    if (opts.signal?.aborted) return summary;
    summary.retried++;
    await executeRun(id, { now });
  }
  for (;;) {
    if (opts.signal?.aborted) break;
    const c = await claim(now);
    summary.claimed += c.claimed;
    summary.missed += c.missed;
    if (c.claimed === 0) break;
    for (const id of c.runIds) {
      if (opts.signal?.aborted) break;
      await executeRun(id, { now });
      summary.ran++;
    }
    if (c.claimed < BATCH) break;
  }
  return summary;
}

class RoutineTimeout extends Error {
  constructor() {
    super("the run took longer than 30 seconds");
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (t = setTimeout(() => reject(new RoutineTimeout()), ms)))]).finally(() => clearTimeout(t));
}

interface CheckResult {
  findings: Finding[];
  totalCount: number;
  truncated: boolean;
  cursor?: { at: Date; id: string };
}

async function loadDupItems(ids: readonly string[]): Promise<DupItem[]> {
  const out: DupItem[] = [];
  for (let i = 0; i < ids.length; i += 2_000) {
    const rows = await prisma.workItem.findMany({
      where: { id: { in: ids.slice(i, i + 2_000) } },
      select: { id: true, projectId: true, title: true, createdAt: true, parentId: true },
    });
    out.push(...rows);
  }
  return out;
}

async function runDuplicates(ctx: AuthContext, routine: CosmoRoutine, now: Date, deadline: number): Promise<CheckResult> {
  const cursorAt = routine.dupCursorAt ?? new Date(now.getTime() - FIRST_LOOKBACK_MS);
  const cursorId = routine.dupCursorId ?? "";
  const newIds = await matchingItemIds(ctx, { cql: newItemsCql(cursorAt, now) }, { limit: IDS_ONLY_MAX, timeoutMs: QUERY_TIMEOUT_MS, now });
  // The ids come sorted by id, so a cap would cut an arbitrary slice: say so,
  // and don't move the cursor past items that were never returned.
  const newCapped = newIds.length >= IDS_ONLY_MAX;
  const after = (it: DupItem) => byCreated(it, { id: cursorId, createdAt: cursorAt }) > 0;
  const fresh = (await loadDupItems(newIds)).filter(after).sort(byCreated);
  const batch = fresh.slice(0, ROUTINE_LIMITS.newItems);
  if (batch.length === 0) return { findings: [], totalCount: 0, truncated: newCapped };

  const candidates: DupItem[] = [];
  let candidatesCapped = false;
  for (const projectId of [...new Set(batch.map((b) => b.projectId))]) {
    const ids = await matchingItemIds(ctx, { cql: CANDIDATES_CQL }, { projectIds: [projectId], limit: IDS_ONLY_MAX, timeoutMs: QUERY_TIMEOUT_MS, now });
    if (ids.length >= IDS_ONLY_MAX) candidatesCapped = true;
    candidates.push(...(await loadDupItems(ids)));
  }
  const dismissed = new Set(
    (await prisma.cosmoRoutineDismissal.findMany({ where: { routineId: routine.id }, select: { itemAId: true, itemBId: true } })).map((d) => pairKey(d.itemAId, d.itemBId)),
  );
  const r = findDuplicatePairs(batch, candidates, { dismissed, deadline, maxPairs: ROUTINE_LIMITS.pairs });
  const last = r.checked > 0 ? batch[r.checked - 1] : null;
  return {
    findings: r.pairs.map((p) => ({ kind: "duplicate" as const, a: p.a, b: p.b, score: p.score })),
    totalCount: r.pairs.length,
    truncated: r.truncated || newCapped || candidatesCapped || fresh.length > batch.length,
    cursor: last && !newCapped ? { at: last.createdAt, id: last.id } : undefined,
  };
}

async function runStale(ctx: AuthContext, routine: CosmoRoutine, now: Date): Promise<CheckResult> {
  const params = staleParams.parse(routine.params ?? {});
  const cql = staleCql(params);
  const ids: string[] = [];
  let total = 0;
  for (let page = 1; page <= ROUTINE_LIMITS.staleIds / 100; page++) {
    const r = await executeCql(ctx, { cql }, { page, pageSize: 100, tz: routine.timezone, now, timeoutMs: QUERY_TIMEOUT_MS, countTimeoutMs: 5_000, sequential: true });
    if (page === 1) total = r.total ?? r.data.length;
    for (const row of r.data) if (!ids.includes(row.id)) ids.push(row.id);
    if (r.data.length < 100) break;
  }
  total = Math.max(total, ids.length);
  return { findings: ids.map((id) => ({ kind: "stale" as const, id })), totalCount: total, truncated: total > ids.length };
}

async function pause(routine: Pick<CosmoRoutine, "id" | "orgId" | "ownerId">, reason: string, now: Date, tellOwner: boolean) {
  await prisma.cosmoRoutine.update({ where: { id: routine.id }, data: { pausedAt: now, pausedBy: "SYSTEM", pausedReason: reason } });
  await logAudit({ orgId: routine.orgId, action: "cosmo_routine.paused", entity: "cosmo_routine", entityId: routine.id, metadata: { by: "SYSTEM", reason } });
  if (tellOwner) {
    await createNotification({
      orgId: routine.orgId,
      userId: routine.ownerId,
      type: "cosmo.routine_paused",
      title: `${getBrand().agentName} paused one of your routines`,
      message: `Reason: ${reason}.`,
      relatedType: "cosmo_routine",
      relatedId: routine.id,
      url: routinesPageUrl(routine.id),
    }).catch(() => null);
  }
}

async function finish(runId: string, status: CosmoRoutineRunStatus, data: { error?: string | null; durationMs?: number; findings?: Finding[]; totalCount?: number; truncated?: boolean }) {
  await prisma.cosmoRoutineRun.update({
    where: { id: runId },
    data: {
      status,
      error: data.error ?? null,
      durationMs: data.durationMs ?? null,
      ...(data.findings ? { findings: data.findings as unknown as Prisma.InputJsonValue } : {}),
      ...(data.totalCount !== undefined ? { totalCount: data.totalCount } : {}),
      ...(data.truncated !== undefined ? { truncated: data.truncated } : {}),
    },
  });
}

/** Keep the last runs only; PENDING rows are never pruned. */
async function prune(routineId: string) {
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM cosmo_routine_runs WHERE routine_id = ${routineId}::uuid AND status <> 'PENDING' AND id NOT IN (
      SELECT id FROM cosmo_routine_runs WHERE routine_id = ${routineId}::uuid ORDER BY created_at DESC LIMIT ${ROUTINE_LIMITS.runsKept})`);
}

/**
 * Execute one PENDING run row. Exported for Run now and the tests. Never
 * throws for a check that fails: the run row records it.
 */
export async function executeRun(runId: string, opts: { now?: Date } = {}): Promise<CosmoRoutineRunStatus | null> {
  const now = opts.now ?? new Date();
  const run = await prisma.cosmoRoutineRun.findUnique({ where: { id: runId }, include: { routine: true } });
  if (!run || run.status !== "PENDING") return null;
  const routine = run.routine;
  const started = Date.now();
  if (routine.pausedAt) {
    await finish(run.id, "SKIPPED", { error: `paused: ${routine.pausedReason ?? "paused"}` });
    return "SKIPPED";
  }

  const access = await routineContext(routine);
  if (!access.ok) {
    if (access.action === "pause") await pause(routine, access.reason, now, access.tellOwner);
    await finish(run.id, "SKIPPED", { error: access.reason, durationMs: Date.now() - started });
    return "SKIPPED";
  }

  let result: CheckResult;
  try {
    const deadline = started + ROUTINE_TIMEOUT_MS - 2_000;
    const work = routine.check === "DUPLICATES" ? runDuplicates(access.ctx, routine, now, deadline) : runStale(access.ctx, routine, now);
    result = await withTimeout(work, ROUTINE_TIMEOUT_MS);
  } catch (e) {
    const failures = routine.consecutiveFailures + 1;
    await finish(run.id, "FAILED", { error: redactMessage(e instanceof Error ? e.message : String(e)) ?? "failed", durationMs: Date.now() - started });
    await prisma.cosmoRoutine.update({ where: { id: routine.id }, data: { consecutiveFailures: failures } });
    if (failures >= ROUTINE_LIMITS.failuresToPause) await pause(routine, `failed ${failures} times in a row`, now, true);
    await prune(routine.id);
    return "FAILED";
  }

  const status: CosmoRoutineRunStatus = result.findings.length > 0 ? "SUCCESS" : "NO_FINDINGS";
  await finish(run.id, status, { durationMs: Date.now() - started, findings: result.findings, totalCount: result.totalCount, truncated: result.truncated });
  await prisma.cosmoRoutine.update({
    where: { id: routine.id },
    data: {
      consecutiveFailures: 0,
      lastSuccessAt: now,
      ...(result.cursor ? { dupCursorAt: result.cursor.at, dupCursorId: result.cursor.id } : {}),
    },
  });

  if (run.trigger === "SCHEDULED" && result.findings.length > 0 && !tooLateToSend(run.slotAt, now)) {
    // "New" is measured against the last GOOD run (a failed or skipped one has no list).
    const previous = await prisma.cosmoRoutineRun.findFirst({
      where: { routineId: routine.id, id: { not: run.id }, status: { in: ["SUCCESS", "NO_FINDINGS"] }, createdAt: { lte: run.createdAt } },
      orderBy: { createdAt: "desc" },
      select: { findings: true },
    });
    const fresh = countNew(result.findings, previous ? readFindings(previous.findings) : null);
    if (fresh > 0 || routine.notifyWhenUnchanged) {
      const text = notificationText(getBrand().agentName, routine.check, result.totalCount, fresh);
      await createNotification({
        orgId: routine.orgId,
        userId: routine.ownerId,
        type: "cosmo.routine_findings",
        title: text.title,
        message: text.message,
        relatedType: "cosmo_routine",
        relatedId: routine.id,
        url: routinesPageUrl(routine.id),
      }).catch(() => null);
    }
  }
  await prune(routine.id);
  return status;
}

export class RunNowRefused extends Error {
  constructor(
    message: string,
    readonly status: 409 | 429,
  ) {
    super(message);
  }
}

/**
 * Run now: a MANUAL run row (outside the scheduled slot key, so it never
 * collides with a scheduled run), executed in the request with the routine's
 * own context, never the caller's session. Once per five minutes per routine,
 * checked and inserted under an advisory lock so two clicks can't both pass.
 */
export async function runNow(routine: Pick<CosmoRoutine, "id" | "orgId" | "pausedAt">, now = new Date()) {
  if (routine.pausedAt) throw new RunNowRefused("This routine is paused. Resume it first.", 409);
  const runId = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROUTINES_LOCK_NAMESPACE}::int, hashtext(${`run:${routine.id}`}))`;
    const recent = await tx.cosmoRoutineRun.findFirst({
      where: { routineId: routine.id, trigger: "MANUAL", createdAt: { gt: new Date(now.getTime() - ROUTINE_LIMITS.manualEveryMs) } },
      select: { id: true },
    });
    if (recent) throw new RunNowRefused("You can run a routine once every 5 minutes.", 429);
    return (await tx.cosmoRoutineRun.create({ data: { orgId: routine.orgId, routineId: routine.id, trigger: "MANUAL", slotAt: now, createdAt: now }, select: { id: true } })).id;
  });
  await executeRun(runId, { now });
  return prisma.cosmoRoutineRun.findUniqueOrThrow({ where: { id: runId }, select: RUN_SUMMARY_SELECT });
}

export const RUN_SUMMARY_SELECT = {
  id: true,
  trigger: true,
  status: true,
  truncated: true,
  totalCount: true,
  error: true,
  createdAt: true,
} as const satisfies Prisma.CosmoRoutineRunSelect;
