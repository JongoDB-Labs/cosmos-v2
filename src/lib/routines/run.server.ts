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
 *     stored as ids and scores only. A duplicates run carries the last good
 *     run's pairs that still stand, after every new pair, so the page keeps
 *     showing open pairs.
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
import { CANDIDATES_CQL, OPEN_CQL, newItemsCql, staleCql } from "./queries";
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

/**
 * The Routines page, with the org's slug: a web-push click opens this path as
 * is, while the bell and inbox add the slug only when it is missing (href.ts).
 */
async function routinesPageUrl(orgId: string, routineId: string): Promise<string> {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { slug: true } });
  return `${org ? `/${org.slug}` : ""}/assistant/routines?routine=${routineId}`;
}

export interface RunSummary {
  claimed: number;
  ran: number;
  missed: number;
  retried: number;
  interrupted: number;
}

type ClaimedRow = { id: string; cron: string; timezone: string; next_run_at: Date; org_id: string };

/** Claim due routines and queue one run each, atomically. Returns the run ids to execute. */
async function claim(now: Date): Promise<{ runIds: string[]; claimed: number; missed: string[] }> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<ClaimedRow[]>(Prisma.sql`
      SELECT id, cron, timezone, next_run_at, org_id FROM cosmo_routines
      WHERE next_run_at <= ${now} AND paused_at IS NULL
      ORDER BY next_run_at
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED`);
    const runIds: string[] = [];
    const missed: string[] = [];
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
      if (late) missed.push(d.id);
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
    await executeRunSafely(id, now);
  }
  for (;;) {
    if (opts.signal?.aborted) break;
    const c = await claim(now);
    summary.claimed += c.claimed;
    summary.missed += c.missed.length;
    // A MISSED row is a run like any other: the routine still keeps only its last runs.
    for (const id of c.missed) await prune(id);
    if (c.claimed === 0) break;
    for (const id of c.runIds) {
      if (opts.signal?.aborted) break;
      await executeRunSafely(id, now);
      summary.ran++;
    }
    if (c.claimed < BATCH) break;
  }
  return summary;
}

/**
 * One run, never throwing: a run that fails outside its own handling (its
 * routine deleted mid-run, a lost connection) must not stop the rest of the
 * batch. Its row is left as it is; the interrupted-run sweep settles it.
 */
async function executeRunSafely(runId: string, now: Date) {
  try {
    await executeRun(runId, { now });
  } catch (err) {
    // Background job, no user to show it to: logged, and the sweep settles the row.
    // eslint-disable-next-line no-restricted-syntax
    console.error(`[routines] run ${runId} failed: ${redactMessage(err instanceof Error ? err.message : String(err))}`);
  }
}

class RoutineTimeout extends Error {
  constructor() {
    super("the run took longer than 30 seconds");
  }
}

/** New items wait (unread, or read but not compared), and this run could not move past any of them: a failure, so repeats pause the routine. */
class RoutineStalled extends Error {
  constructor() {
    super("the duplicate check ran out of time before it could move past any new item");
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

type DupFinding = Extract<Finding, { kind: "duplicate" }>;

/** The largest uuid: a cursor at (t, MAX_ID) means "everything created at or before t was seen". */
const MAX_ID = "ffffffff-ffff-ffff-ffff-ffffffffffff";

interface NewItems {
  /** Items after the cursor, oldest first. */
  items: DupItem[];
  /** Not everything after the cursor was looked at (a batch filled up, or time ran out). */
  more: boolean;
  /** Every item created before this instant was looked at (null: none yet). */
  seenBefore: number | null;
}

/**
 * Time kept back from reading new items for comparing them: the slowest query
 * that may still be running when reading stops, and a few seconds to compare.
 */
const COMPARE_MS = 3_000;
const COMPARE_RESERVE_MS = QUERY_TIMEOUT_MS + COMPARE_MS;

/**
 * Open items after the cursor, oldest first, at least a batch of them when
 * there are that many. `matchingItemIds` returns ids sorted by id, so a capped
 * answer would be an arbitrary slice.
 *
 * One query asks for everything after the cursor. When that is over the cap,
 * it walks forward in created-date windows, each returned whole (under the
 * cap), so the cursor can move past it:
 *   - a window over the cap becomes the new upper bound and is never asked for
 *     again from the start: the next window is narrower, inside it;
 *   - a window under the cap is taken, and the next one is wider (the geometric
 *     mean of the last width and what is left before the bound), so a long
 *     empty stretch is crossed in a few steps.
 * The first window is one millisecond wide, so a run that reads anything moves
 * on; repeated slow runs always make progress. Thousands of items stamped in
 * the same millisecond (a bulk import) are paged by id within that instant.
 * Reading stops at `stopAt`, leaving time to compare what was read.
 */
async function newItemsAfter(ctx: AuthContext, cursor: { at: Date; id: string }, now: Date, stopAt: number): Promise<NewItems> {
  const query = (lo: number, hi: number | null, idAfter?: string) =>
    matchingItemIds(ctx, { cql: newItemsCql(new Date(lo), hi === null ? null : new Date(hi)) }, { limit: IDS_ONLY_MAX, timeoutMs: QUERY_TIMEOUT_MS, now, idAfter });
  const after = (it: DupItem) => byCreated(it, { id: cursor.id, createdAt: cursor.at }) > 0;
  const items: DupItem[] = [];
  let seenBefore: number | null = null;
  const done = (more: boolean): NewItems => ({ items: items.sort(byCreated), more, seenBefore });
  let from = cursor.at.getTime();

  const all = await query(from, null);
  if (all.length < IDS_ONLY_MAX) {
    items.push(...(await loadDupItems(all)).filter(after));
    return done(false);
  }
  const last = now.getTime();
  // [from, end) is known to be over the cap (null: not known; `now` bounds the search).
  let end: number | null = null;
  // The last window taken under the cap (0: none yet, so the first is 1 ms).
  let width = 0;
  for (;;) {
    if (Date.now() > stopAt) return done(true);
    // Thousands of items stamped after `now` wait until they are in the past.
    if (from > last) return done(true);
    const span = (end ?? last + 1) - from;
    let w = Math.floor(Math.sqrt(Math.min(width, span) * span));
    if (w >= span) w = Math.floor(span / 2);
    const to = from + Math.max(1, w);
    // A window reaching past `now` with no bound known: ask for everything left.
    const rest = end === null && to > last;
    let ids = await query(from, rest ? null : to);
    if (rest && ids.length < IDS_ONLY_MAX) {
      items.push(...(await loadDupItems(ids)).filter(after));
      return done(false);
    }
    if (ids.length >= IDS_ONLY_MAX && (rest || to - from > 1)) {
      end = to;
      width = Math.min(width, Math.max(1, Math.floor((to - from) / 2)));
      continue;
    }
    if (ids.length >= IDS_ONLY_MAX) {
      // One millisecond, still over the cap: page it by id, after the cursor's id when it is the cursor's instant.
      if (from === cursor.at.getTime() && cursor.id) ids = await query(from, to, cursor.id);
      items.push(...(await loadDupItems(ids)).filter(after));
      // A full page is more than a batch: the rest of this instant waits for the next run.
      if (ids.length >= IDS_ONLY_MAX) return done(true);
      width = 1;
    } else {
      items.push(...(await loadDupItems(ids)).filter(after));
      width = to - from;
    }
    from = to;
    seenBefore = to;
    if (end !== null && from >= end) end = null;
    if (items.length >= ROUTINE_LIMITS.newItems) return done(true);
  }
}

/**
 * The last good run's pairs that still stand: not dismissed, and both items
 * still open and readable to the owner. They are carried into this run so the
 * page keeps showing them; a run that finds nothing new doesn't wipe them.
 */
async function standingPairs(ctx: AuthContext, routineId: string, dismissed: ReadonlySet<string>, now: Date): Promise<DupFinding[]> {
  const previous = await prisma.cosmoRoutineRun.findFirst({
    where: { routineId, status: { in: ["SUCCESS", "NO_FINDINGS"] } },
    orderBy: { createdAt: "desc" },
    select: { findings: true },
  });
  const pairs = readFindings(previous?.findings).filter((f): f is DupFinding => f.kind === "duplicate" && !dismissed.has(pairKey(f.a, f.b)));
  if (pairs.length === 0) return [];
  const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
  const open = new Set(await matchingItemIds(ctx, { cql: OPEN_CQL }, { within: ids, timeoutMs: QUERY_TIMEOUT_MS, now }));
  return pairs.filter((p) => open.has(p.a) && open.has(p.b));
}

async function runDuplicates(ctx: AuthContext, routine: CosmoRoutine, now: Date, deadline: number): Promise<CheckResult> {
  const cursor = { at: routine.dupCursorAt ?? new Date(now.getTime() - FIRST_LOOKBACK_MS), id: routine.dupCursorId ?? "" };
  const dismissed = new Set(
    (await prisma.cosmoRoutineDismissal.findMany({ where: { routineId: routine.id }, select: { itemAId: true, itemBId: true } })).map((d) => pairKey(d.itemAId, d.itemBId)),
  );
  const standing = await standingPairs(ctx, routine.id, dismissed, now);
  const fresh = await newItemsAfter(ctx, cursor, now, deadline - COMPARE_RESERVE_MS);
  const batch = fresh.items.slice(0, ROUTINE_LIMITS.newItems);

  let found: DupFinding[] = [];
  let checked = 0;
  let cut = false;
  let candidatesCapped = false;
  if (batch.length > 0) {
    const candidates: DupItem[] = [];
    // Pairs are only within a project. Out of time before every project's
    // candidates are loaded, only the items before the first unloaded
    // project's first item are compared (the batch is oldest first, so the
    // cursor stays contiguous); comparing the rest would miss pairs.
    let ready = batch.length;
    for (const projectId of [...new Set(batch.map((b) => b.projectId))]) {
      if (Date.now() > deadline - COMPARE_MS) {
        ready = batch.findIndex((b) => b.projectId === projectId);
        break;
      }
      const ids = await matchingItemIds(ctx, { cql: CANDIDATES_CQL }, { projectIds: [projectId], limit: IDS_ONLY_MAX, timeoutMs: QUERY_TIMEOUT_MS, now });
      if (ids.length >= IDS_ONLY_MAX) candidatesCapped = true;
      candidates.push(...(await loadDupItems(ids)));
    }
    if (ready > 0) {
      const r = findDuplicatePairs(batch.slice(0, ready), candidates, { dismissed, deadline, maxPairs: ROUTINE_LIMITS.pairs });
      found = r.pairs.map((p) => ({ kind: "duplicate" as const, a: p.a, b: p.b, score: p.score }));
      checked = r.checked;
      cut = r.truncated;
    }
  }

  // New pairs are all kept (the scoring stops before the cap, see `checked`);
  // standing pairs, already shown and notified, fill the places left, best first.
  const isNew = new Set(found.map((p) => pairKey(p.a, p.b)));
  const carried = standing.filter((p) => !isNew.has(pairKey(p.a, p.b))).sort(byScore);
  const room = Math.max(0, ROUTINE_LIMITS.pairs - found.length);
  const findings = [...found, ...carried.slice(0, room)].sort(byScore);

  const cursorTo = nextCursor(cursor, batch, checked, fresh.seenBefore);
  // Work left (unread, or read but not compared) and a cursor that can't move:
  // the run would repeat forever looking clean. Fail it instead.
  if ((fresh.more || checked < batch.length) && !cursorTo) throw new RoutineStalled();
  return {
    findings,
    totalCount: findings.length,
    truncated: cut || candidatesCapped || checked < batch.length || fresh.more || fresh.items.length > batch.length || carried.length > room,
    cursor: cursorTo,
  };
}

const byScore = (x: DupFinding, y: DupFinding) => y.score - x.score || (pairKey(x.a, x.b) < pairKey(y.a, y.b) ? -1 : 1);

/**
 * Where the cursor moves, or undefined when it can't move forward: past the
 * last item compared; with nothing compared, past the windows seen to hold no
 * new item (up to just before the first item read, or to where reading
 * stopped). It never moves backwards.
 */
function nextCursor(cursor: { at: Date; id: string }, batch: readonly DupItem[], checked: number, seenBefore: number | null): { at: Date; id: string } | undefined {
  if (checked > 0) return { at: batch[checked - 1].createdAt, id: batch[checked - 1].id };
  const clear = batch.length > 0 ? batch[0].createdAt.getTime() : seenBefore;
  if (clear === null) return undefined;
  const to = { at: new Date(clear - 1), id: MAX_ID };
  return byCreated({ id: to.id, createdAt: to.at }, { id: cursor.id, createdAt: cursor.at }) > 0 ? to : undefined;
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
  // Only a routine nobody paused during this run: an admin's (or the owner's)
  // pause made meanwhile stands, and keeps its label, so an owner can't lift
  // an admin's pause by resuming a row relabelled SYSTEM.
  const { count } = await prisma.cosmoRoutine.updateMany({
    where: { id: routine.id, pausedAt: null },
    data: { pausedAt: now, pausedBy: "SYSTEM", pausedReason: reason },
  });
  if (count === 0) return;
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
      url: await routinesPageUrl(routine.orgId, routine.id),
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

/**
 * Keep the last runs only, whatever their status. PENDING rows are never
 * pruned, nor the latest good run: its findings are what the page shows.
 */
async function prune(routineId: string) {
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM cosmo_routine_runs WHERE routine_id = ${routineId}::uuid AND status <> 'PENDING'
      AND id NOT IN (SELECT id FROM cosmo_routine_runs WHERE routine_id = ${routineId}::uuid ORDER BY created_at DESC LIMIT ${ROUTINE_LIMITS.runsKept})
      AND id NOT IN (SELECT id FROM cosmo_routine_runs WHERE routine_id = ${routineId}::uuid AND status IN ('SUCCESS', 'NO_FINDINGS') ORDER BY created_at DESC LIMIT 1)`);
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
    await prune(routine.id);
    return "SKIPPED";
  }

  const access = await routineContext(routine);
  if (!access.ok) {
    if (access.action === "pause") await pause(routine, access.reason, now, access.tellOwner);
    await finish(run.id, "SKIPPED", { error: access.reason, durationMs: Date.now() - started });
    await prune(routine.id);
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
        url: await routinesPageUrl(routine.orgId, routine.id),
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
