/**
 * Cosmo routines: create, change, list and delete, the org switch, and the
 * findings an owner sees.
 *
 * Rules (owner decisions):
 *   - Anyone with Cosmo (CHAT_USE) and ITEM_READ may make routines, for
 *     themselves only; the routes check both bits.
 *   - At most 10 per person and 200 per org, counted under an advisory lock so
 *     two requests can't both take the last place.
 *   - Admins (AGENT_POLICY_MANAGE) list every routine in the org and can pause
 *     or delete one, but never see another person's findings.
 *   - Findings are re-read as the viewer when shown: an item they can no
 *     longer open, and a pair they dismissed, drop out at once.
 */
import { CosmoRoutinePausedBy, Prisma, type CosmoRoutine } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { maskToDb } from "@/lib/rbac/permissions";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { matchingItemIds } from "@/lib/query/execute.server";
import { checkSchedule } from "@/lib/query/schedule";
import { logAudit } from "@/lib/audit";
import { ProblemError } from "@/lib/openapi/problem";
import { ROUTINES_LOCK_NAMESPACE, RUN_SUMMARY_SELECT } from "./run.server";
import { ROUTINE_LIMITS, pairKey, parseParams, readFindings, routinesEnabled, scheduleProblem, type RoutineInput, type RoutinePatch } from "./types";

export const ROUTINE_SELECT = {
  id: true,
  ownerId: true,
  name: true,
  check: true,
  params: true,
  projectIds: true,
  cron: true,
  timezone: true,
  nextRunAt: true,
  notifyWhenUnchanged: true,
  pausedAt: true,
  pausedReason: true,
  pausedBy: true,
  lastSuccessAt: true,
  createdAt: true,
} as const satisfies Prisma.CosmoRoutineSelect;

const bad = (detail: string) => new ProblemError(400, "invalid_request", detail);
const notFound = () => new ProblemError(404, "not_found", "Routine not found");

export async function orgRoutinesEnabled(orgId: string): Promise<boolean> {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  return !!org && routinesEnabled(org.settings);
}

/** Every chosen project must be one the caller can read now. */
async function checkProjects(ctx: AuthContext, projectIds: readonly string[]) {
  if (projectIds.length === 0) return;
  const readable = new Set(await getReadableProjectIds(ctx));
  if (projectIds.some((p) => !readable.has(p))) throw bad("Pick projects you can see.");
}

function nextSlot(cron: string, timezone: string, now: Date): Date {
  const problem = scheduleProblem(cron, timezone, now);
  if (problem) throw bad(problem);
  return (checkSchedule(cron, timezone, now) as { next: Date }).next;
}

function validParams(check: CosmoRoutine["check"], raw: unknown) {
  try {
    return parseParams(check, raw);
  } catch {
    throw bad(check === "STALE" ? "Days must be a whole number from 1 to 365." : "This check takes no options.");
  }
}

/** The routine if the caller owns it; anyone else gets a 404, never a 403. */
export async function loadOwnRoutine(ctx: AuthContext, id: string): Promise<CosmoRoutine> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const r = await prisma.cosmoRoutine.findFirst({ where: { id, orgId: ctx.orgId, ownerId: ctx.userId } });
  if (!r) throw notFound();
  return r;
}

export async function loadOrgRoutine(orgId: string, id: string): Promise<CosmoRoutine> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const r = await prisma.cosmoRoutine.findFirst({ where: { id, orgId } });
  if (!r) throw notFound();
  return r;
}

export async function createRoutine(ctx: AuthContext, input: RoutineInput, now = new Date()) {
  if (!(await orgRoutinesEnabled(ctx.orgId))) throw new ProblemError(403, "forbidden", "Routines are turned off for this organization.");
  const params = validParams(input.check, input.params);
  const nextRunAt = nextSlot(input.cron, input.timezone, now);
  await checkProjects(ctx, input.projectIds);
  const row = await prisma.$transaction(async (tx) => {
    // One lock per org: the per-person and per-org counts are read and the row
    // written with no other create in between.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROUTINES_LOCK_NAMESPACE}::int, hashtext(${`org:${ctx.orgId}`}))`;
    const [mine, org] = await Promise.all([
      tx.cosmoRoutine.count({ where: { orgId: ctx.orgId, ownerId: ctx.userId } }),
      tx.cosmoRoutine.count({ where: { orgId: ctx.orgId } }),
    ]);
    if (mine >= ROUTINE_LIMITS.perUser) throw new ProblemError(409, "conflict", `You can have at most ${ROUTINE_LIMITS.perUser} routines. Delete one first.`);
    if (org >= ROUTINE_LIMITS.perOrg) throw new ProblemError(409, "conflict", `This organization has reached its limit of ${ROUTINE_LIMITS.perOrg} routines.`);
    return tx.cosmoRoutine.create({
      data: {
        orgId: ctx.orgId,
        ownerId: ctx.userId,
        name: input.name,
        check: input.check,
        params: params as Prisma.InputJsonValue,
        projectIds: [...new Set(input.projectIds)],
        cron: input.cron.trim(),
        timezone: input.timezone,
        nextRunAt,
        // The most it may ever do: what its owner holds now. Re-saved on every edit.
        actorCap: maskToDb(ctx.permissions),
        notifyWhenUnchanged: input.notifyWhenUnchanged,
      },
      select: ROUTINE_SELECT,
    });
  });
  await logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: "cosmo_routine.created", entity: "cosmo_routine", entityId: row.id,
    metadata: { check: row.check, cron: row.cron, timezone: row.timezone, projects: row.projectIds.length },
  });
  return row;
}

/** The owner's edit. A resume after an admin's pause is refused: only an admin lifts it. */
export async function updateOwnRoutine(ctx: AuthContext, routine: CosmoRoutine, patch: RoutinePatch, now = new Date()) {
  const cron = patch.cron ?? routine.cron;
  const timezone = patch.timezone ?? routine.timezone;
  const scheduleChanged = patch.cron !== undefined || patch.timezone !== undefined;
  const nextRunAt = nextSlot(cron, timezone, now);
  const params = patch.params !== undefined ? validParams(routine.check, patch.params) : undefined;
  if (patch.projectIds) await checkProjects(ctx, patch.projectIds);
  if (patch.paused === false && routine.pausedAt && routine.pausedBy === CosmoRoutinePausedBy.ADMIN) {
    throw new ProblemError(403, "forbidden", "An admin paused this routine. Ask an admin to resume it.");
  }
  const resuming = patch.paused === false && !!routine.pausedAt;
  const pausing = patch.paused === true && !routine.pausedAt;
  // `routine` was read before this write: an admin may have paused it since.
  // The write is guarded so a resume never lifts an admin's pause, and a pause
  // never relabels one (no row matches: refused, as above).
  const guard: Prisma.CosmoRoutineWhereInput = resuming
    ? { OR: [{ pausedBy: null }, { pausedBy: { not: CosmoRoutinePausedBy.ADMIN } }] }
    : pausing
      ? { pausedAt: null }
      : {};
  const row = await prisma.cosmoRoutine.update({
    where: { id: routine.id, AND: [guard] },
    data: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(params !== undefined ? { params: params as Prisma.InputJsonValue } : {}),
      ...(patch.projectIds ? { projectIds: [...new Set(patch.projectIds)] } : {}),
      ...(patch.notifyWhenUnchanged !== undefined ? { notifyWhenUnchanged: patch.notifyWhenUnchanged } : {}),
      cron: cron.trim(),
      timezone,
      ...(scheduleChanged || resuming ? { nextRunAt } : {}),
      ...(pausing ? { pausedAt: now, pausedBy: "OWNER" as const, pausedReason: "paused by you" } : {}),
      ...(resuming ? { pausedAt: null, pausedBy: null, pausedReason: null, consecutiveFailures: 0 } : {}),
      actorCap: maskToDb(ctx.permissions),
    },
    select: ROUTINE_SELECT,
  }).catch(async (e: unknown) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025" && (resuming || pausing)) {
      // A bare pause of a routine an admin or the system paused just now: it
      // is already paused, as the owner asked. Done, and their label stays.
      if (pausing && Object.keys(patch).length === 1) {
        const current = await prisma.cosmoRoutine.findUnique({ where: { id: routine.id }, select: ROUTINE_SELECT });
        if (current?.pausedAt) return { current };
      }
      throw new ProblemError(409, "conflict", "This routine was paused or resumed by someone else just now. Reload and try again.");
    }
    throw e;
  });
  if ("current" in row) return row.current;
  const action = pausing ? "cosmo_routine.paused" : resuming ? "cosmo_routine.resumed" : "cosmo_routine.updated";
  await logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action, entity: "cosmo_routine", entityId: routine.id,
    metadata: { by: "OWNER", fields: Object.keys(patch) },
  });
  return row;
}

/**
 * An admin's pause or resume. An admin resumes only what an admin paused. An
 * admin's pause of a routine the owner or the system already paused still
 * takes over, so the owner can't lift it by resuming.
 */
export async function adminSetPaused(ctx: AuthContext, routine: CosmoRoutine, paused: boolean, now = new Date()) {
  if (paused && routine.pausedAt && routine.pausedBy === CosmoRoutinePausedBy.ADMIN) return routine;
  if (!paused) {
    if (!routine.pausedAt) return routine;
    if (routine.pausedBy !== CosmoRoutinePausedBy.ADMIN) throw new ProblemError(409, "conflict", "Only routines an admin paused can be resumed by an admin.");
  }
  const nextRunAt = paused ? routine.nextRunAt : nextSlot(routine.cron, routine.timezone, now);
  const row = await prisma.cosmoRoutine.update({
    where: { id: routine.id },
    data: paused
      ? { pausedAt: now, pausedBy: "ADMIN", pausedReason: "paused by an admin" }
      : { pausedAt: null, pausedBy: null, pausedReason: null, consecutiveFailures: 0, nextRunAt },
  });
  await logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: paused ? "cosmo_routine.paused" : "cosmo_routine.resumed", entity: "cosmo_routine", entityId: routine.id,
    metadata: { by: "ADMIN", ownerId: routine.ownerId },
  });
  return row;
}

export async function deleteRoutine(ctx: AuthContext, routine: CosmoRoutine, by: CosmoRoutinePausedBy) {
  await prisma.cosmoRoutine.delete({ where: { id: routine.id } });
  await logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: "cosmo_routine.deleted", entity: "cosmo_routine", entityId: routine.id,
    metadata: { by, ownerId: routine.ownerId, check: routine.check },
  });
}

/** The caller's own routines, each with its latest run's summary (no findings). */
export async function listOwnRoutines(ctx: AuthContext) {
  const rows = await prisma.cosmoRoutine.findMany({
    where: { orgId: ctx.orgId, ownerId: ctx.userId },
    select: { ...ROUTINE_SELECT, runs: { select: RUN_SUMMARY_SELECT, orderBy: { createdAt: "desc" }, take: 1 } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(({ runs, ...r }) => ({ ...r, lastRun: runs[0] ?? null }));
}

/** Every routine in the org, for an admin: who, what, when and status. Never findings or counts. */
export async function listOrgRoutines(orgId: string) {
  const rows = await prisma.cosmoRoutine.findMany({
    where: { orgId },
    select: {
      id: true, name: true, check: true, cron: true, timezone: true, nextRunAt: true, pausedAt: true, pausedReason: true, pausedBy: true, createdAt: true,
      owner: { select: { id: true, displayName: true } },
      runs: { select: { status: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { createdAt: "asc" },
  });
  // SUCCESS and NO_FINDINGS both read "ok": which one it was would tell an
  // admin whether the owner has open findings.
  return rows.map(({ runs, ...r }) => ({
    ...r,
    lastRun: runs[0] ? { ...runs[0], status: runs[0].status === "NO_FINDINGS" || runs[0].status === "SUCCESS" ? ("OK" as const) : runs[0].status } : null,
  }));
}

/** Turn routines on or off for the org, merged into settings in one statement. */
export async function setOrgRoutinesEnabled(ctx: AuthContext, enabled: boolean) {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE organizations o
       SET settings = COALESCE(o.settings, '{}'::jsonb) || jsonb_build_object('routines', COALESCE(o.settings -> 'routines', '{}'::jsonb) || ${JSON.stringify({ enabled })}::jsonb),
           updated_at = now()
     WHERE o.id = ${ctx.orgId}::uuid`);
  await logAudit({ orgId: ctx.orgId, userId: ctx.userId, action: "cosmo_routine.org_switch", entity: "organization", entityId: ctx.orgId, metadata: { enabled } });
}

export interface FindingItem {
  id: string;
  key: string;
  ticketNumber: number;
  title: string;
  projectId: string;
  statusSince: Date | null;
  createdAt: Date;
}

/**
 * The latest good run's findings, as the VIEWER can see them now. Items they
 * can't open, archived items, and dismissed pairs are left out. The run's own
 * counts are not re-derived from what's hidden, so nothing about a hidden item
 * leaks through a number.
 */
export async function routineFindings(viewer: AuthContext, routine: CosmoRoutine) {
  const run = await prisma.cosmoRoutineRun.findFirst({
    where: { routineId: routine.id, status: { in: ["SUCCESS", "NO_FINDINGS"] } },
    orderBy: { createdAt: "desc" },
    select: { ...RUN_SUMMARY_SELECT, findings: true },
  });
  if (!run) return { run: null, duplicates: [], stale: [] };
  const findings = readFindings(run.findings);
  const ids = [...new Set(findings.flatMap((f) => (f.kind === "duplicate" ? [f.a, f.b] : [f.id])))];
  const visible = new Set(ids.length ? await matchingItemIds(viewer, { cql: "" }, { within: ids, timeoutMs: 5_000 }) : []);
  const rows = await prisma.workItem.findMany({
    where: { id: { in: [...visible] }, orgId: viewer.orgId },
    select: { id: true, ticketNumber: true, title: true, projectId: true, columnEnteredAt: true, createdAt: true, project: { select: { key: true } } },
  });
  const byId = new Map<string, FindingItem>(
    rows.map((r) => [r.id, { id: r.id, key: `${r.project.key}-${r.ticketNumber}`, ticketNumber: r.ticketNumber, title: r.title, projectId: r.projectId, statusSince: r.columnEnteredAt, createdAt: r.createdAt }]),
  );
  const dismissed = new Set(
    (await prisma.cosmoRoutineDismissal.findMany({ where: { routineId: routine.id }, select: { itemAId: true, itemBId: true } })).map((d) => pairKey(d.itemAId, d.itemBId)),
  );
  const duplicates: { a: FindingItem; b: FindingItem; score: number }[] = [];
  const stale: FindingItem[] = [];
  for (const f of findings) {
    if (f.kind === "duplicate") {
      const a = byId.get(f.a);
      const b = byId.get(f.b);
      if (a && b && !dismissed.has(pairKey(f.a, f.b))) duplicates.push({ a, b, score: f.score });
    } else {
      const item = byId.get(f.id);
      if (item) stale.push(item);
    }
  }
  const { findings: _omit, ...summary } = run;
  void _omit;
  return { run: summary, duplicates, stale };
}

/** "Not a duplicate": both items must be ones the owner can open now. */
export async function dismissPair(viewer: AuthContext, routine: CosmoRoutine, a: string, b: string) {
  if (routine.check !== "DUPLICATES") throw bad("Only a duplicates routine has pairs to dismiss.");
  if (a === b) throw bad("A pair is two different items.");
  const visible = await matchingItemIds(viewer, { cql: "" }, { within: [a, b], timeoutMs: 5_000 });
  if (visible.length !== 2) throw new ProblemError(404, "not_found", "Item not found");
  const [itemAId, itemBId] = a < b ? [a, b] : [b, a];
  await prisma.cosmoRoutineDismissal.upsert({
    where: { routineId_itemAId_itemBId: { routineId: routine.id, itemAId, itemBId } },
    create: { routineId: routine.id, itemAId, itemBId },
    update: {},
  });
}
