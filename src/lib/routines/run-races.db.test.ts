// @vitest-environment node
//
// What happens while a run is in flight, and what an admin's list reveals:
//   - an admin pause made during a run that then pauses itself keeps its
//     ADMIN label, so the owner can't lift it by resuming;
//   - a run that throws (its routine deleted mid-run) doesn't stop the rest
//     of the batch;
//   - the admin list shows a finished run as "OK", never whether it found anything.
// A hook after `routineContext` stands for "meanwhile" inside a run.
import { it, expect, beforeAll, afterAll, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import type { AuthContext } from "@/lib/rbac/check";

const hook = vi.hoisted(() => ({ fn: null as null | ((routine: { id: string }) => Promise<void>) }));
vi.mock("@/lib/routines/context.server", async (orig) => {
  const real = await orig<typeof import("@/lib/routines/context.server")>();
  return {
    ...real,
    routineContext: async (routine: Parameters<typeof real.routineContext>[0]) => {
      const res = await real.routineContext(routine);
      // run.server passes the whole routine row; the type names only what it reads.
      if (hook.fn) await hook.fn(routine as typeof routine & { id: string });
      return res;
    },
  };
});
import { runDueRoutines } from "@/lib/routines/run.server";
import { adminSetPaused, createRoutine, listOrgRoutines, updateOwnRoutine } from "@/lib/routines/store.server";

const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let orgId = "";
const userIds: string[] = [];
let owner: { id: string };
let admin: { id: string };
async function mkUser(role: "ADMIN" | "MEMBER", label: string) {
  const u = await prisma.user.create({ data: { email: `race-${label}-${stamp}@routines.test`, displayName: `race ${label}` } });
  userIds.push(u.id);
  await prisma.orgMember.create({ data: { orgId, userId: u.id, role } });
  return { id: u.id };
}
const ctxOf = async (userId: string) => (await loadMemberAuthContext(orgId, userId)) as AuthContext;
const base = { name: "r", check: "STALE" as const, params: { days: 3 }, projectIds: [], cron: "0 8 * * *", timezone: "UTC", notifyWhenUnchanged: false };

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `race ${stamp}`, slug: `race-${stamp}` } })).id;
  owner = await mkUser("MEMBER", "owner");
  admin = await mkUser("ADMIN", "admin");
}, 60_000);
afterAll(async () => {
  hook.fn = null;
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

it("an admin pause made during a run that ends in its third failure stays ADMIN; the owner can't resume it", async () => {
  const r = await createRoutine(await ctxOf(owner.id), { ...base, name: "pause-race" });
  // days 0 is refused at run time: this run is the third failure in a row.
  await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { params: { days: 0 }, consecutiveFailures: 2, nextRunAt: new Date(Date.now() - 1000) } });
  hook.fn = async (routine) => {
    if (routine.id !== r.id) return;
    await adminSetPaused(await ctxOf(admin.id), await prisma.cosmoRoutine.findUniqueOrThrow({ where: { id: r.id } }), true);
  };
  try {
    await runDueRoutines({ now: new Date() });
  } finally {
    hook.fn = null;
  }
  const after = await prisma.cosmoRoutine.findUniqueOrThrow({ where: { id: r.id } });
  expect(after.pausedBy).toBe("ADMIN");
  expect(after.pausedReason).toBe("paused by an admin");
  await expect(updateOwnRoutine(await ctxOf(owner.id), after, { paused: false })).rejects.toThrow();
  // No SYSTEM pause was recorded on top of the admin's.
  expect(await prisma.auditLog.count({ where: { orgId, entityId: r.id, action: "cosmo_routine.paused", metadata: { path: ["by"], equals: "SYSTEM" } } })).toBe(0);
});

it("a routine deleted mid-run doesn't stop the batch: the next routine still runs", async () => {
  const t = Date.now();
  const x = await createRoutine(await ctxOf(owner.id), { ...base, name: "deleted-mid-run" });
  const y = await createRoutine(await ctxOf(owner.id), { ...base, name: "runs-after" });
  await prisma.cosmoRoutine.update({ where: { id: x.id }, data: { nextRunAt: new Date(t - 2000) } });
  await prisma.cosmoRoutine.update({ where: { id: y.id }, data: { nextRunAt: new Date(t - 1000) } });
  hook.fn = async (routine) => {
    if (routine.id === x.id) await prisma.cosmoRoutine.delete({ where: { id: x.id } });
  };
  try {
    await expect(runDueRoutines({ now: new Date(t) })).resolves.toBeDefined();
  } finally {
    hook.fn = null;
  }
  const yRuns = await prisma.cosmoRoutineRun.findMany({ where: { routineId: y.id }, select: { status: true } });
  expect(yRuns).toHaveLength(1);
  expect(yRuns[0].status).not.toBe("PENDING");
});

it("the admin list shows SUCCESS and NO_FINDINGS alike, as OK", async () => {
  const s = await createRoutine(await ctxOf(owner.id), { ...base, name: "found-some" });
  const n = await createRoutine(await ctxOf(owner.id), { ...base, name: "found-none" });
  await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: s.id, trigger: "MANUAL", slotAt: new Date(), status: "SUCCESS" } });
  await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: n.id, trigger: "MANUAL", slotAt: new Date(), status: "NO_FINDINGS" } });
  const rows = await listOrgRoutines(orgId);
  expect(rows.find((r) => r.id === s.id)?.lastRun?.status).toBe("OK");
  expect(rows.find((r) => r.id === n.id)?.lastRun?.status).toBe("OK");
});
