// @vitest-environment node
//
// Cosmo routines against a real database: the run (claim once per slot, the
// interrupted-run sweep, both checks, the duplicate cursor), who a run acts as
// (re-loaded each run, no break-glass, capped, policy- and project-narrowed,
// paused when access is gone), notifications (counts only, only when new),
// limits, and the migration's own promises (cascades, one run per slot).
//
// Own org, users and projects: the seeded test users are shared by every DB
// spec running in parallel. No other spec touches the routine tables.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { Permission, maskToDb } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { withCqlEnabled } from "@/lib/query/flag";
import { getBrand } from "@/lib/brand";
import { IDS_ONLY_MAX } from "@/lib/query/ids-limit";
import { REASONS, routineContext } from "./context.server";
import { runDueRoutines, runNow, RunNowRefused, STUCK_MS } from "./run.server";
import { adminSetPaused, createRoutine, dismissPair, routineFindings, setOrgRoutinesEnabled, updateOwnRoutine } from "./store.server";
import { ROUTINE_LIMITS, readFindings, type RoutineInput } from "./types";

/**
 * Slow new-item queries without waiting: each one the duplicate check asks for
 * a created-date window moves a fake clock (`Date.now`, which the run's budget
 * reads) on by `ms`. `candidatesMs` does the same for the comparison's query.
 */
const slow = vi.hoisted(() => ({ ms: 0, candidatesMs: 0, calls: 0, candidateCalls: 0, skew: 0 }));
vi.mock("@/lib/query/execute.server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/query/execute.server")>();
  return {
    ...real,
    matchingItemIds: (...args: Parameters<typeof real.matchingItemIds>) => {
      const cql = "cql" in args[1] ? String(args[1].cql) : "";
      if (/created >= \d{4}-/.test(cql)) {
        slow.calls++;
        slow.skew += slow.ms;
      } else if (/created >= -365d/.test(cql)) {
        slow.candidateCalls++;
        slow.skew += slow.candidatesMs;
      }
      return real.matchingItemIds(...args);
    },
  };
});

const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DAY = 86_400_000;
const userIds: string[] = [];
const orgIds: string[] = [];

let orgId: string;
let typeId: string;
let owner: { id: string; memberId: string };
let admin: { id: string };
let P1: string; // open
let P2: string; // open
let P3: string; // team-scoped; owner is on it

async function mkUser(org: string, role: "OWNER" | "ADMIN" | "MEMBER", label: string) {
  const u = await prisma.user.create({ data: { email: `rt-${label}-${stamp}@routines.test`, displayName: `Routine ${label} ${stamp}` } });
  userIds.push(u.id);
  const m = await prisma.orgMember.create({ data: { orgId: org, userId: u.id, role } });
  return { id: u.id, memberId: m.id };
}

async function mkProject(org: string, key: string, extra: { teamScopedAccess?: boolean } = {}) {
  const p = await prisma.project.create({ data: { orgId: org, name: `Routines ${key} ${stamp}`, key: `${key}${stamp.slice(-3).toUpperCase().replace(/[^A-Z]/g, "Q")}`, ...extra } });
  await ensureFixtureStatuses(p.id);
  return p.id;
}

async function mkItem(projectId: string, title: string, extra: Prisma.WorkItemUncheckedUpdateInput = {}, org = orgId) {
  const row = await createFixtureWorkItem({ orgId: org, projectId, workItemTypeId: typeId, createdById: owner.id, title, columnKey: "todo" });
  if (Object.keys(extra).length) await prisma.workItem.update({ where: { id: row.id }, data: extra });
  return row.id;
}

const ctxOf = async (userId: string, org = orgId) => (await loadMemberAuthContext(org, userId)) as AuthContext;

const base = (over: Partial<RoutineInput> = {}): RoutineInput => ({
  name: `r-${Math.random().toString(36).slice(2, 7)}`,
  check: "DUPLICATES",
  params: {},
  projectIds: [],
  cron: "0 8 * * *",
  timezone: "UTC",
  notifyWhenUnchanged: false,
  ...over,
});

/** Make the routine due a moment ago and run the job. */
async function runScheduled(routineId: string, now = new Date()) {
  await prisma.cosmoRoutine.update({ where: { id: routineId }, data: { nextRunAt: new Date(now.getTime() - 1_000) } });
  await runDueRoutines({ now });
  return prisma.cosmoRoutineRun.findFirstOrThrow({ where: { routineId, trigger: "SCHEDULED" }, orderBy: { createdAt: "desc" } });
}

const routineRow = (id: string) => prisma.cosmoRoutine.findUniqueOrThrow({ where: { id } });
const notes = (userId: string, type = "cosmo.routine_findings") => prisma.notification.findMany({ where: { userId, type }, orderBy: { createdAt: "asc" } });
const dupIds = (run: { findings: unknown }) => readFindings(run.findings).flatMap((f) => (f.kind === "duplicate" ? [f.a, f.b] : []));
const staleIds = (run: { findings: unknown }) => readFindings(run.findings).flatMap((f) => (f.kind === "stale" ? [f.id] : []));

beforeAll(async () => {
  const o = await prisma.organization.create({ data: { name: `routines ${stamp}`, slug: `routines-${stamp}` } });
  orgId = o.id;
  orgIds.push(o.id);
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  owner = await mkUser(orgId, "MEMBER", "owner");
  admin = await mkUser(orgId, "ADMIN", "admin");
  P1 = await mkProject(orgId, "RA");
  P2 = await mkProject(orgId, "RB");
  P3 = await mkProject(orgId, "RC", { teamScopedAccess: true });
  await prisma.projectMember.create({ data: { projectId: P3, orgMemberId: owner.memberId } });
}, 60_000);

// The shared owner stays under their own 10-routine limit.
afterEach(async () => {
  await prisma.cosmoRoutine.deleteMany({ where: { ownerId: owner.id, orgId } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

describe("the migration", () => {
  it("one SCHEDULED run per slot; a MANUAL run beside it is fine; deleting cascades", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    const slot = new Date("2026-11-30T08:00:00Z");
    await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "SCHEDULED", slotAt: slot } });
    await expect(prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "SCHEDULED", slotAt: slot } })).rejects.toThrow();
    await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "MANUAL", slotAt: slot } });
    const a = await mkItem(P1, "cascade a");
    const b = await mkItem(P1, "cascade b");
    await prisma.cosmoRoutineDismissal.create({ data: { routineId: r.id, itemAId: a < b ? a : b, itemBId: a < b ? b : a } });
    await prisma.cosmoRoutine.delete({ where: { id: r.id } });
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id } })).toBe(0);
    expect(await prisma.cosmoRoutineDismissal.count({ where: { routineId: r.id } })).toBe(0);
  });

  it("deleting the org takes its routines and runs with it", async () => {
    const o = await prisma.organization.create({ data: { name: `rt-gone ${stamp}`, slug: `rt-gone-${stamp}` } });
    orgIds.push(o.id);
    await prisma.orgMember.create({ data: { orgId: o.id, userId: owner.id, role: "MEMBER" } });
    const r = await createRoutine((await ctxOf(owner.id, o.id))!, base());
    await prisma.cosmoRoutineRun.create({ data: { orgId: o.id, routineId: r.id, trigger: "MANUAL", slotAt: new Date() } });
    await prisma.organization.delete({ where: { id: o.id } });
    expect(await prisma.cosmoRoutine.count({ where: { id: r.id } })).toBe(0);
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id } })).toBe(0);
  });
});

describe("the duplicate check", () => {
  it("finds a near-identical pair in the same project, not across projects, ids only", async () => {
    const old = await mkItem(P1, `Export to CSV drops unicode ${stamp}`);
    const twin = await mkItem(P1, `Export to CSV drops unicode characters ${stamp}`);
    const elsewhere = await mkItem(P2, `Export to CSV drops unicode ${stamp}`);
    const r = await createRoutine(await ctxOf(owner.id), base());
    const run = await runScheduled(r.id);
    expect(run.status).toBe("SUCCESS");
    const pairs = readFindings(run.findings).filter((f) => f.kind === "duplicate");
    const mine = pairs.filter((p) => p.kind === "duplicate" && [p.a, p.b].includes(twin));
    expect(mine).toHaveLength(1);
    expect(new Set(dupIds({ findings: mine }))).toEqual(new Set([old, twin]));
    expect(JSON.stringify(run.findings)).not.toContain("unicode");
    // A pair across P1 and P2 is never flagged.
    for (const p of pairs) if (p.kind === "duplicate") expect([p.a, p.b].includes(elsewhere) && [p.a, p.b].includes(old)).toBe(false);
  });

  it("two jobs at once run one slot once", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    const now = new Date();
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { nextRunAt: new Date(now.getTime() - 1_000) } });
    await Promise.all([runDueRoutines({ now }), runDueRoutines({ now }), runDueRoutines({ now })]);
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id } })).toBe(1);
    expect((await routineRow(r.id)).nextRunAt.getTime()).toBeGreaterThan(now.getTime());
  });

  // Each guard on its own; the test above passes with either one removed.
  it("a routine another worker holds is skipped, not waited for (SKIP LOCKED)", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    const now = new Date();
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { nextRunAt: new Date(now.getTime() - 1_000) } });
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    let locked!: () => void;
    const isLocked = new Promise<void>((res) => (locked = res));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM cosmo_routines WHERE id = ${r.id}::uuid FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    const job = runDueRoutines({ now });
    const first = await Promise.race([job.then(() => "done"), new Promise((res) => setTimeout(() => res("waited"), 5_000))]);
    release();
    await holder;
    await job;
    expect(first).toBe("done");
  });

  it("a slot that already has its run row is not inserted twice, and the job doesn't fail (ON CONFLICT)", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    const now = new Date();
    const slot = new Date(now.getTime() - 1_000);
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { nextRunAt: slot } });
    await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "SCHEDULED", slotAt: slot, status: "NO_FINDINGS" } });
    await runDueRoutines({ now });
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id } })).toBe(1);
    expect((await routineRow(r.id)).nextRunAt.getTime()).toBeGreaterThan(now.getTime());
  });

  it("moves its cursor only past items it checked: over the cap, the next run checks the rest", async () => {
    const P = await mkProject(orgId, "RD");
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    const t0 = Date.now() - 2 * DAY;
    const n = ROUTINE_LIMITS.newItems + 2;
    // Unique titles in bulk, oldest first, except the last two: a pair only
    // the items past the cap can find, since neither is in the first batch.
    const title = (i: number) => (i >= n - 2 ? `zqlast twinpair ${stamp}` : `zq${i}x unique${i}y ${stamp}`);
    const rows = Array.from({ length: n }, (_, i) => ({
      orgId, projectId: P, workItemTypeId: typeId, createdById: owner.id, title: title(i),
      description: "", columnKey: "todo", ticketNumber: 1_000 + i, createdAt: new Date(t0 + i * 1_000),
    }));
    await prisma.workItem.createMany({ data: rows });
    const lastTwo = await prisma.workItem.findMany({ where: { projectId: P, ticketNumber: { gte: 1_000 + n - 2 } }, orderBy: { ticketNumber: "asc" } });

    const run1 = await runScheduled(r.id);
    expect(run1.truncated).toBe(true);
    expect(dupIds(run1)).toEqual([]);
    const after1 = await routineRow(r.id);
    expect(after1.dupCursorAt!.getTime()).toBe(t0 + (ROUTINE_LIMITS.newItems - 1) * 1_000);

    const run2 = await runScheduled(r.id, new Date(Date.now() + 1_000));
    expect(run2.truncated).toBe(false);
    expect(new Set(dupIds(run2))).toEqual(new Set(lastTwo.map((x) => x.id)));
    expect((await routineRow(r.id)).dupCursorId).toBe(lastTwo[1].id);
  });

  it("never pairs an item with its parent", async () => {
    const P = await mkProject(orgId, "RE");
    const parent = await mkItem(P, `Rebuild the billing ledger ${stamp}`);
    await mkItem(P, `Rebuild the billing ledger ${stamp}`, { parentId: parent });
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    expect((await runScheduled(r.id)).status).toBe("NO_FINDINGS");
  });

  /** `n` open items in a new project, unique titles, created at `at(i)`. Returned oldest first, by (created, id). */
  async function bulk(key: string, n: number, at: (i: number) => Date) {
    const P = await mkProject(orgId, key);
    await prisma.workItem.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        orgId, projectId: P, workItemTypeId: typeId, createdById: owner.id, title: `bk${i}q solo${i}w`,
        description: "", columnKey: "todo", ticketNumber: 10_000 + i, createdAt: at(i),
      })),
    });
    const rows = await prisma.workItem.findMany({ where: { projectId: P }, select: { id: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return { P, rows };
  }

  /**
   * One bulk import, a day ago, all in one millisecond, shared by the tests
   * that need one (each with its own routine): every 5,000-item project makes
   * deleting the test org slower.
   */
  let importShared: Promise<{ P: string; rows: { id: string; createdAt: Date }[]; at: Date }> | null = null;
  function bulkImport() {
    const at = new Date(Date.now() - DAY);
    importShared ??= bulk("RT", IDS_ONLY_MAX + 100, () => at).then((b) => ({ ...b, at }));
    return importShared;
  }

  it("more new items than the ids cap: each run moves the cursor on by a batch, oldest first", async () => {
    const t0 = Date.now() - 2 * DAY;
    const { P, rows } = await bulk("RS", IDS_ONLY_MAX + 100, (i) => new Date(t0 + i * 10));
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    const run1 = await runScheduled(r.id);
    expect(run1.truncated).toBe(true);
    expect((await routineRow(r.id)).dupCursorId).toBe(rows[ROUTINE_LIMITS.newItems - 1].id);
    await runScheduled(r.id, new Date(Date.now() + 1_000));
    expect((await routineRow(r.id)).dupCursorId).toBe(rows[2 * ROUTINE_LIMITS.newItems - 1].id);
  }, 60_000);

  it("more new items than the ids cap in one millisecond (a bulk import): paged by id, never stuck", async () => {
    const { P, rows, at } = await bulkImport();
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    // As if earlier runs had already checked the first IDS_ONLY_MAX of them.
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { dupCursorAt: at, dupCursorId: rows[IDS_ONLY_MAX - 1].id } });
    await runScheduled(r.id);
    expect((await routineRow(r.id)).dupCursorId).toBe(rows[rows.length - 1].id);
  }, 60_000);

  it("a bulk import it has fully checked: the cursor moves past it, though nothing is new", async () => {
    const { P, rows, at } = await bulkImport();
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { dupCursorAt: at, dupCursorId: rows[rows.length - 1].id } });
    expect((await runScheduled(r.id)).status).toBe("NO_FINDINGS");
    const after = await routineRow(r.id);
    // Past the instant: the next run doesn't page through it again.
    expect(after.dupCursorId).toBe("ffffffff-ffff-ffff-ffff-ffffffffffff");
    expect(after.dupCursorAt!.getTime()).toBeGreaterThan(at.getTime());
  }, 60_000);

  describe("with slow queries", () => {
    const realNow = Date.now.bind(Date);
    afterEach(() => {
      vi.restoreAllMocks();
      Object.assign(slow, { ms: 0, candidatesMs: 0, calls: 0, candidateCalls: 0, skew: 0 });
    });
    const slowClock = () => {
      Object.assign(slow, { calls: 0, candidateCalls: 0, skew: 0 });
      vi.spyOn(Date, "now").mockImplementation(() => realNow() + slow.skew);
    };
    const NO_CURSOR_ID = null;

    /** A bulk import a day ago, and a cursor two days before it: not on the instant. */
    async function farBulk() {
      const { P, rows, at } = await bulkImport();
      const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
      await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { dupCursorAt: new Date(at.getTime() - 2 * DAY), dupCursorId: NO_CURSOR_ID } });
      // Only this routine runs, so the query count is its own.
      await prisma.cosmoRoutine.updateMany({ where: { orgId: { in: orgIds }, id: { not: r.id } }, data: { nextRunAt: new Date(Date.now() + 30 * DAY) } });
      return { at, rows, r };
    }

    it("finds the bulk in a few dozen queries and checks a batch in the first run", async () => {
      const { rows, r } = await farBulk();
      slow.ms = 300;
      slowClock();
      const run = await runScheduled(r.id);
      expect(run.status).toBe("NO_FINDINGS");
      expect((await routineRow(r.id)).dupCursorId).toBe(rows[ROUTINE_LIMITS.newItems - 1].id);
      expect(slow.calls).toBeLessThanOrEqual(45);
    }, 60_000);

    it("much slower: every run still moves the cursor forward, and soon checks a batch", async () => {
      const { at, rows, r } = await farBulk();
      slow.ms = 1_500; // ten queries per run
      slowClock();
      let t = Date.now();
      let prev = (await routineRow(r.id)).dupCursorAt!.getTime() - 1;
      let runs = 0;
      for (; runs < 8; runs++) {
        expect((await runScheduled(r.id, new Date((t += 1_000)))).status).not.toBe("FAILED");
        const row = await routineRow(r.id);
        expect(row.dupCursorAt!.getTime()).toBeGreaterThan(prev);
        prev = row.dupCursorAt!.getTime();
        if (prev >= at.getTime()) break;
      }
      expect((await routineRow(r.id)).dupCursorId).toBe(rows[ROUTINE_LIMITS.newItems - 1].id);
    }, 120_000);

    it("no time left to compare: the cursor still moves up to the first new item", async () => {
      const { at, rows, r } = await farBulk();
      slow.ms = 100;
      slow.candidatesMs = 30_000;
      slowClock();
      expect((await runScheduled(r.id)).status).toBe("NO_FINDINGS");
      const row = await routineRow(r.id);
      expect(row.dupCursorAt!.getTime()).toBe(at.getTime() - 1);
      expect(row.dupCursorId).toBe("ffffffff-ffff-ffff-ffff-ffffffffffff");
      // The next run starts there and checks a batch.
      slow.candidatesMs = 0;
      await runScheduled(r.id, new Date(Date.now() + 1_000));
      expect((await routineRow(r.id)).dupCursorId).toBe(rows[ROUTINE_LIMITS.newItems - 1].id);
    }, 60_000);

    it("reading stops early enough to leave time to compare", async () => {
      const { r } = await farBulk();
      slow.ms = 4_000;
      slowClock();
      expect((await runScheduled(r.id)).status).toBe("NO_FINDINGS");
      // The reserve stops reading about 15 s in: 4 queries, not the 7 or 8 that fit before the deadline.
      expect(slow.calls).toBeLessThanOrEqual(4);
    }, 60_000);

    it("a few new items it never gets to compare: the next run fails, it doesn't repeat as clean", async () => {
      const PA = await mkProject(orgId, "SG");
      const PB = await mkProject(orgId, "SH");
      await mkItem(PA, "zq stall alpha one");
      await mkItem(PB, "zq stall beta two");
      const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [PA, PB] }));
      await prisma.cosmoRoutine.updateMany({ where: { orgId: { in: orgIds }, id: { not: r.id } }, data: { nextRunAt: new Date(Date.now() + 30 * DAY) } });
      slow.candidatesMs = 30_000;
      slowClock();
      // Out of time after the first project's candidates: the second isn't loaded, nothing is compared.
      const run1 = await runScheduled(r.id);
      expect(run1.status).not.toBe("FAILED");
      expect(run1.truncated).toBe(true);
      expect(slow.candidateCalls).toBe(1);
      // The cursor already sits just before the first new item, so it can't move again.
      const run2 = await runScheduled(r.id, new Date(Date.now() + 1_000));
      expect(run2.status).toBe("FAILED");
      expect(run2.error).toMatch(/ran out of time/);
    }, 60_000);

    it("out of time partway through loading candidates: the items whose projects loaded are still compared", async () => {
      const PA = await mkProject(orgId, "SI");
      const PB = await mkProject(orgId, "SJ");
      const PC = await mkProject(orgId, "SK");
      await mkItem(PA, "zq part alpha one");
      const b = await mkItem(PB, "zq part beta two");
      const c = await mkItem(PC, "zq part gamma three");
      const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [PA, PB, PC] }));
      await prisma.cosmoRoutine.updateMany({ where: { orgId: { in: orgIds }, id: { not: r.id } }, data: { nextRunAt: new Date(Date.now() + 30 * DAY) } });
      // Two projects load (13 s each), the third would pass the deadline.
      slow.candidatesMs = 13_000;
      slowClock();
      const run1 = await runScheduled(r.id);
      expect(run1.status).not.toBe("FAILED");
      expect(run1.truncated).toBe(true);
      expect(slow.candidateCalls).toBe(2);
      expect((await routineRow(r.id)).dupCursorId).toBe(b);
      slow.candidatesMs = 0;
      await runScheduled(r.id, new Date(Date.now() + 1_000));
      expect((await routineRow(r.id)).dupCursorId).toBe(c);
    }, 60_000);

    it("so slow that it can't move at all: the run fails, it doesn't pass as clean", async () => {
      const { r } = await farBulk();
      slow.ms = 20_000;
      slowClock();
      const run = await runScheduled(r.id);
      expect(run.status).toBe("FAILED");
      expect(run.error).toMatch(/ran out of time/);
      expect((await routineRow(r.id)).consecutiveFailures).toBe(1);
    }, 60_000);
  });
});

describe("the stale check", () => {
  it("open items with no status change in N days, stalest first; a missing status date is never flagged", async () => {
    const P = await mkProject(orgId, "RF");
    const old = await mkItem(P, "stale old", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const older = await mkItem(P, "stale older", { columnEnteredAt: new Date(Date.now() - 60 * DAY) });
    await mkItem(P, "fresh", { columnEnteredAt: new Date(Date.now() - 2 * DAY) });
    await mkItem(P, "done long ago", { columnEnteredAt: new Date(Date.now() - 90 * DAY), columnKey: "done" });
    const nodate = await mkItem(P, "no date", { columnEnteredAt: null });
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14 }, projectIds: [P] }));
    const run = await runScheduled(r.id);
    expect(staleIds(run)).toEqual([older, old]);
    expect(staleIds(run)).not.toContain(nodate);
    expect(run.totalCount).toBe(2);
  });

  it("only the chosen projects, though the owner can read more (the sorted query is narrowed too)", async () => {
    const A = await mkProject(orgId, "RG");
    const B = await mkProject(orgId, "RH");
    const inA = await mkItem(A, "stale in A", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const inB = await mkItem(B, "stale in B", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14 }, projectIds: [A] }));
    const ids = staleIds(await runScheduled(r.id));
    expect(ids).toContain(inA);
    expect(ids).not.toContain(inB);
  });

  it("only mine", async () => {
    const P = await mkProject(orgId, "RI");
    const mine = await mkItem(P, "mine", { columnEnteredAt: new Date(Date.now() - 30 * DAY), assigneeId: owner.id });
    const theirs = await mkItem(P, "theirs", { columnEnteredAt: new Date(Date.now() - 30 * DAY), assigneeId: admin.id });
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14, onlyMine: true }, projectIds: [P] }));
    const ids = staleIds(await runScheduled(r.id));
    expect(ids).toContain(mine);
    expect(ids).not.toContain(theirs);
  });
});

describe("who a run acts as", () => {
  it("an owner who left the org: paused, nothing stored", async () => {
    const leaver = await mkUser(orgId, "MEMBER", `leaver-${Math.random().toString(36).slice(2, 6)}`);
    const r = await createRoutine(await ctxOf(leaver.id), base({ check: "STALE", params: { days: 1 } }));
    await prisma.orgMember.delete({ where: { id: leaver.memberId } });
    const run = await runScheduled(r.id);
    expect(run).toMatchObject({ status: "SKIPPED", error: REASONS.notMember });
    expect(readFindings(run.findings)).toEqual([]);
    expect(await routineRow(r.id)).toMatchObject({ pausedBy: "SYSTEM", pausedReason: REASONS.notMember });
  });

  it("a deactivated owner: paused", async () => {
    const u = await mkUser(orgId, "MEMBER", `deact-${Math.random().toString(36).slice(2, 6)}`);
    const r = await createRoutine(await ctxOf(u.id), base());
    await prisma.user.update({ where: { id: u.id }, data: { deactivatedAt: new Date() } });
    expect((await runScheduled(r.id)).status).toBe("SKIPPED");
    expect((await routineRow(r.id)).pausedReason).toBe(REASONS.notMember);
  });

  it("an org OWNER gets no break-glass: the org's own deny on Cosmo pauses their routine", async () => {
    const o = await prisma.organization.create({ data: { name: `rt-own ${stamp}`, slug: `rt-own-${stamp}` } });
    orgIds.push(o.id);
    const boss = await mkUser(o.id, "OWNER", `boss-${Math.random().toString(36).slice(2, 6)}`);
    const r = await createRoutine(await ctxOf(boss.id, o.id), base());
    await prisma.orgSecuritySettings.create({ data: { orgId: o.id, actionRestrictions: [{ effect: "deny", actions: ["CHAT_USE"], conditions: [] }] } });
    // Their own session still has it (break-glass), so the routine must not.
    expect(((await ctxOf(boss.id, o.id)).permissions & Permission.CHAT_USE) !== 0n).toBe(true);
    const run = await runScheduled(r.id);
    expect(run).toMatchObject({ status: "SKIPPED", error: REASONS.noCosmo });
    expect((await routineRow(r.id)).pausedReason).toBe(REASONS.noCosmo);
  });

  it("an owner who lost Cosmo (CHAT_USE): paused, and told", async () => {
    const u = await mkUser(orgId, "MEMBER", `viewer-${Math.random().toString(36).slice(2, 6)}`);
    const r = await createRoutine(await ctxOf(u.id), base());
    await prisma.orgMember.update({ where: { id: u.memberId }, data: { role: "VIEWER" } });
    expect((await runScheduled(r.id)).error).toBe(REASONS.noCosmo);
    const told = await notes(u.id, "cosmo.routine_paused");
    expect(told).toHaveLength(1);
    expect(told[0].url).toContain(r.id);
  });

  it("is re-loaded each run: a project the owner lost drops out of the next run and of what they're shown", async () => {
    const pm = await prisma.projectMember.findFirstOrThrow({ where: { projectId: P3, orgMemberId: owner.memberId } });
    const item = await mkItem(P3, "restricted stale", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14 } }));
    const run1 = await runScheduled(r.id);
    expect(staleIds(run1)).toContain(item);
    await prisma.projectMember.delete({ where: { id: pm.id } });
    try {
      // Shown as the viewer: gone at once, before any new run.
      const shown = await routineFindings(await ctxOf(owner.id), await routineRow(r.id));
      expect(shown.stale.map((s) => s.id)).not.toContain(item);
      const run2 = await runScheduled(r.id, new Date(Date.now() + 1_000));
      expect(staleIds(run2)).not.toContain(item);
    } finally {
      await prisma.projectMember.create({ data: { projectId: P3, orgMemberId: owner.memberId } });
    }
  });

  it("a routine whose chosen projects are all gone pauses", async () => {
    const P = await mkProject(orgId, "RJ", { teamScopedAccess: true });
    const pm = await prisma.projectMember.create({ data: { projectId: P, orgMemberId: owner.memberId } });
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    await prisma.projectMember.delete({ where: { id: pm.id } });
    expect((await runScheduled(r.id)).error).toBe(REASONS.noProjects);
    expect((await routineRow(r.id)).pausedReason).toBe(REASONS.noProjects);
  });

  it("is capped at the mask saved with it: a bit gained since is not held", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    // Saved without ITEM_CREATE (as if the owner lacked it then); they hold it now.
    const now = await ctxOf(owner.id);
    expect((now.permissions & Permission.ITEM_CREATE) !== 0n).toBe(true);
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { actorCap: maskToDb(now.permissions & ~Permission.ITEM_CREATE) } });
    const access = await routineContext(await routineRow(r.id));
    expect(access.ok).toBe(true);
    if (!access.ok) return;
    expect(access.ctx.permissions & Permission.ITEM_CREATE).toBe(0n);
    expect(access.ctx.isApiKey).toBe(true);
    // And one without ITEM_READ in its cap doesn't run at all.
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { actorCap: maskToDb(now.permissions & ~Permission.ITEM_READ) } });
    expect(await routineContext(await routineRow(r.id))).toMatchObject({ ok: false, action: "pause", reason: REASONS.noCosmo });
  });
});

describe("what is saved with a routine", () => {
  it("the permission cap is the saver's mask, at create and again at every edit", async () => {
    const full = await ctxOf(owner.id);
    const less = { ...full, permissions: full.permissions & ~Permission.ITEM_CREATE };
    const r = await createRoutine(less, base());
    expect((await routineRow(r.id)).actorCap).toBe(maskToDb(less.permissions));
    await updateOwnRoutine(full, await routineRow(r.id), { name: "renamed" });
    expect((await routineRow(r.id)).actorCap).toBe(maskToDb(full.permissions));
  });

  it("an admin's pause sticks even on a routine the owner had paused", async () => {
    const ownerCtx = await ctxOf(owner.id);
    const r = await createRoutine(ownerCtx, base());
    await updateOwnRoutine(ownerCtx, await routineRow(r.id), { paused: true });
    await adminSetPaused(await ctxOf(admin.id), await routineRow(r.id), true);
    expect(await routineRow(r.id)).toMatchObject({ pausedBy: "ADMIN" });
    await expect(updateOwnRoutine(ownerCtx, await routineRow(r.id), { paused: false })).rejects.toThrow(/admin paused/);
    expect((await routineRow(r.id)).pausedAt).not.toBeNull();
  });

  it("an owner's resume racing an admin's pause never lifts it (the write re-checks)", async () => {
    const ownerCtx = await ctxOf(owner.id);
    const r = await createRoutine(ownerCtx, base());
    await updateOwnRoutine(ownerCtx, await routineRow(r.id), { paused: true });
    // The owner's request loaded the routine while it was still owner-paused...
    const stale = await routineRow(r.id);
    // ...then an admin paused it, before the owner's write.
    await adminSetPaused(await ctxOf(admin.id), await routineRow(r.id), true);
    await expect(updateOwnRoutine(ownerCtx, stale, { paused: false })).rejects.toThrow(/just now/);
    expect(await routineRow(r.id)).toMatchObject({ pausedBy: "ADMIN" });
    expect((await routineRow(r.id)).pausedAt).not.toBeNull();
  });

  it("an owner's pause racing an admin's pause: done, and the admin's pause stays", async () => {
    const ownerCtx = await ctxOf(owner.id);
    const r = await createRoutine(ownerCtx, base());
    // The owner's request loaded the routine while it was running...
    const stale = await routineRow(r.id);
    // ...then an admin paused it, before the owner's write.
    await adminSetPaused(await ctxOf(admin.id), await routineRow(r.id), true);
    await expect(updateOwnRoutine(ownerCtx, stale, { paused: true })).resolves.toMatchObject({ pausedBy: "ADMIN" });
    expect(await routineRow(r.id)).toMatchObject({ pausedBy: "ADMIN" });
    // Paused together with an edit: refused, so the edit isn't silently dropped.
    await expect(updateOwnRoutine(ownerCtx, stale, { paused: true, name: "x" })).rejects.toThrow(/just now/);
  });

  it("notification links carry the org's slug (a web push opens them as they are)", async () => {
    const u = await mkUser(orgId, "MEMBER", `link-${Math.random().toString(36).slice(2, 6)}`);
    const P = await mkProject(orgId, "RY");
    await mkItem(P, "link stale", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const r = await createRoutine(await ctxOf(u.id), base({ check: "STALE", params: { days: 14 }, projectIds: [P] }));
    await runScheduled(r.id);
    const [note] = await notes(u.id);
    expect(note.url).toBe(`/routines-${stamp}/assistant/routines?routine=${r.id}`);
  });
});

describe("org rules", () => {
  async function withPolicy(data: Prisma.AgentPolicyUncheckedCreateInput, fn: () => Promise<void>) {
    await prisma.agentPolicy.create({ data });
    try {
      await fn();
    } finally {
      await prisma.agentPolicy.deleteMany({ where: { orgId } });
    }
  }

  it("the agent policy's project allowlist narrows findings", async () => {
    const A = await mkProject(orgId, "RK");
    const B = await mkProject(orgId, "RL");
    const inA = await mkItem(A, "pol stale A", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const inB = await mkItem(B, "pol stale B", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14 } }));
    await withPolicy({ orgId, allowedProjectIdsSet: true, allowedProjectIds: [A] }, async () => {
      const ids = staleIds(await runScheduled(r.id));
      expect(ids).toContain(inA);
      expect(ids).not.toContain(inB);
    });
  });

  it.each([
    ["the work_items domain denied", { deniedDomains: ["work_items"] }],
    ["the search domain denied", { deniedDomains: ["search"] }],
    ["its query tool denied by name", { deniedTools: ["query_work_items"] }],
    ["a tool allowlist without the query tools", { allowedToolsSet: true, allowedTools: ["list_projects"] }],
    ["an empty tool allowlist", { allowedToolsSet: true, allowedTools: [] }],
  ])("a policy with %s: SKIPPED, not paused", async (_label, policy) => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    await withPolicy({ orgId, ...policy }, async () => {
      const run = await runScheduled(r.id);
      expect(run.status).toBe("SKIPPED");
      expect(run.error).toMatch(/agent policy/);
      expect((await routineRow(r.id)).pausedAt).toBeNull();
    });
  });

  it("the org switch off, or the query language off: SKIPPED", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    await setOrgRoutinesEnabled(await ctxOf(admin.id), false);
    try {
      expect((await runScheduled(r.id)).error).toBe(REASONS.orgOff);
      await expect(createRoutine(await ctxOf(owner.id), base())).rejects.toThrow(/turned off/);
    } finally {
      await setOrgRoutinesEnabled(await ctxOf(admin.id), true);
    }
    await prisma.organization.update({ where: { id: orgId }, data: { settings: withCqlEnabled((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).settings, false) as object } });
    try {
      expect((await runScheduled(r.id, new Date(Date.now() + 1_000))).error).toBe(REASONS.cqlOff);
    } finally {
      await prisma.organization.update({ where: { id: orgId }, data: { settings: withCqlEnabled((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).settings, true) as object } });
    }
  });
});

describe("failures, missed and interrupted runs", () => {
  it("three failures in a row pause it and tell the owner; skipped runs neither count nor reset", async () => {
    const u = await mkUser(orgId, "MEMBER", `fail-${Math.random().toString(36).slice(2, 6)}`);
    const r = await createRoutine(await ctxOf(u.id), base({ check: "STALE", params: { days: 3 } }));
    // Stored params the run can't read: every run fails.
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { params: { days: 0 } } });
    let t = Date.now();
    expect((await runScheduled(r.id, new Date((t += 1_000)))).status).toBe("FAILED");
    expect((await runScheduled(r.id, new Date((t += 1_000)))).status).toBe("FAILED");
    await prisma.agentPolicy.create({ data: { orgId, deniedDomains: ["work_items"] } });
    expect((await runScheduled(r.id, new Date((t += 1_000)))).status).toBe("SKIPPED");
    await prisma.agentPolicy.deleteMany({ where: { orgId } });
    expect((await routineRow(r.id)).consecutiveFailures).toBe(2);
    const third = await runScheduled(r.id, new Date((t += 1_000)));
    expect(third.status).toBe("FAILED");
    expect(third.error).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(await routineRow(r.id)).toMatchObject({ pausedBy: "SYSTEM", pausedReason: "failed 3 times in a row" });
    expect(await notes(u.id, "cosmo.routine_paused")).toHaveLength(1);
  });

  it("a slot missed by more than an hour is MISSED, notifies nothing, and moves on", async () => {
    const u = await mkUser(orgId, "MEMBER", `miss-${Math.random().toString(36).slice(2, 6)}`);
    await mkItem(P1, `Missed slot twin ${stamp}`);
    await mkItem(P1, `Missed slot twin ${stamp}`);
    const r = await createRoutine(await ctxOf(u.id), base({ projectIds: [P1] }));
    const now = new Date();
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { nextRunAt: new Date(now.getTime() - 2 * 3_600_000) } });
    const s = await runDueRoutines({ now });
    expect(s.missed).toBeGreaterThanOrEqual(1);
    const run = await prisma.cosmoRoutineRun.findFirstOrThrow({ where: { routineId: r.id } });
    expect(run.status).toBe("MISSED");
    expect(await notes(u.id)).toHaveLength(0);
    expect((await routineRow(r.id)).nextRunAt.getTime()).toBeGreaterThan(now.getTime());
  });

  it("an interrupted run is retried within the hour of its slot, SKIPPED after, and never counts as a failure", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14 } }));
    const now = new Date();
    const stuckAt = new Date(now.getTime() - STUCK_MS - 60_000);
    const fresh = await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "SCHEDULED", slotAt: new Date(now.getTime() - 15 * 60_000), createdAt: stuckAt } });
    const stale = await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "SCHEDULED", slotAt: new Date(now.getTime() - 3 * 3_600_000), createdAt: stuckAt } });
    const s = await runDueRoutines({ now });
    expect(s.retried).toBeGreaterThanOrEqual(1);
    expect((await prisma.cosmoRoutineRun.findUniqueOrThrow({ where: { id: fresh.id } })).status).toMatch(/SUCCESS|NO_FINDINGS/);
    expect(await prisma.cosmoRoutineRun.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({ status: "SKIPPED", error: "interrupted" });
    expect((await routineRow(r.id)).consecutiveFailures).toBe(0);
  });
});

describe("run history", () => {
  /** `n` finished runs, older than anything the job writes now. */
  async function oldRuns(routineId: string, n: number) {
    await prisma.cosmoRoutineRun.createMany({
      data: Array.from({ length: n }, (_, i) => ({ orgId, routineId, trigger: "MANUAL" as const, slotAt: new Date(Date.now() - (n - i) * DAY), status: "FAILED" as const, createdAt: new Date(Date.now() - (n - i) * DAY) })),
    });
  }

  it("keeps the last 30 runs after a SKIPPED run", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    await oldRuns(r.id, ROUTINE_LIMITS.runsKept + 5);
    await setOrgRoutinesEnabled(await ctxOf(admin.id), false);
    try {
      expect((await runScheduled(r.id)).status).toBe("SKIPPED");
    } finally {
      await setOrgRoutinesEnabled(await ctxOf(admin.id), true);
    }
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id } })).toBe(ROUTINE_LIMITS.runsKept);
  });

  it("keeps the last 30 runs after a MISSED run", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    await oldRuns(r.id, ROUTINE_LIMITS.runsKept + 5);
    const now = new Date();
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { nextRunAt: new Date(now.getTime() - 2 * 3_600_000) } });
    await runDueRoutines({ now });
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id, status: "MISSED" } })).toBe(1);
    expect(await prisma.cosmoRoutineRun.count({ where: { routineId: r.id } })).toBe(ROUTINE_LIMITS.runsKept);
  });

  it("never prunes the latest good run, whose findings the page shows", async () => {
    const r = await createRoutine(await ctxOf(owner.id), base());
    const good = await prisma.cosmoRoutineRun.create({ data: { orgId, routineId: r.id, trigger: "MANUAL", slotAt: new Date(Date.now() - 400 * DAY), status: "SUCCESS", createdAt: new Date(Date.now() - 400 * DAY) } });
    await oldRuns(r.id, ROUTINE_LIMITS.runsKept + 5);
    await setOrgRoutinesEnabled(await ctxOf(admin.id), false);
    try {
      await runScheduled(r.id);
    } finally {
      await setOrgRoutinesEnabled(await ctxOf(admin.id), true);
    }
    expect(await prisma.cosmoRoutineRun.count({ where: { id: good.id } })).toBe(1);
  });
});

describe("notifications", () => {
  it("counts only, only when something is new (against the last good run), and never for Run now", async () => {
    const u = await mkUser(orgId, "MEMBER", `note-${Math.random().toString(36).slice(2, 6)}`);
    const P = await mkProject(orgId, "RM");
    await mkItem(P, `Secret payroll title one ${stamp}`, { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const r = await createRoutine(await ctxOf(u.id), base({ check: "STALE", params: { days: 14 }, projectIds: [P] }));
    let t = Date.now();
    await runScheduled(r.id, new Date((t += 1_000)));
    let got = await notes(u.id);
    expect(got).toHaveLength(1);
    expect(got[0].title).toBe(`${getBrand().agentName} found 1 stale item`);
    expect(`${got[0].title} ${got[0].body}`).not.toMatch(/payroll|Routines RM|r-/);

    // Same findings: nothing.
    await runScheduled(r.id, new Date((t += 1_000)));
    expect(await notes(u.id)).toHaveLength(1);

    // A failed run in between doesn't make old findings "new".
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { params: { days: 0 } } });
    await runScheduled(r.id, new Date((t += 1_000)));
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { params: { days: 14 }, consecutiveFailures: 0 } });
    await runScheduled(r.id, new Date((t += 1_000)));
    expect(await notes(u.id)).toHaveLength(1);

    // Asked to be reminded anyway.
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { notifyWhenUnchanged: true } });
    await runScheduled(r.id, new Date((t += 1_000)));
    got = await notes(u.id);
    expect(got).toHaveLength(2);
    expect(got[1].body).toMatch(/Nothing new/);

    // Run now never notifies.
    await mkItem(P, `Another stale one ${stamp}`, { columnEnteredAt: new Date(Date.now() - 40 * DAY) });
    await runNow(await routineRow(r.id), new Date((t += 1_000)));
    expect(await notes(u.id)).toHaveLength(2);
  });
});

describe("limits", () => {
  it("an 11th routine for one person is refused, even when ten requests race for the last place", async () => {
    const u = await mkUser(orgId, "MEMBER", `lim-${Math.random().toString(36).slice(2, 6)}`);
    const ctx = await ctxOf(u.id);
    for (let i = 0; i < ROUTINE_LIMITS.perUser - 1; i++) await createRoutine(ctx, base());
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => createRoutine(ctx, base())));
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.cosmoRoutine.count({ where: { ownerId: u.id, orgId } })).toBe(ROUTINE_LIMITS.perUser);
    await expect(createRoutine(ctx, base())).rejects.toThrow(/at most 10/);
  });

  it("the 201st routine in an org is refused", async () => {
    const o = await prisma.organization.create({ data: { name: `rt-lim ${stamp}`, slug: `rt-lim-${stamp}` } });
    orgIds.push(o.id);
    const u = await mkUser(o.id, "MEMBER", `orglim-${Math.random().toString(36).slice(2, 6)}`);
    const others = await mkUser(o.id, "MEMBER", `orglim2-${Math.random().toString(36).slice(2, 6)}`);
    await prisma.cosmoRoutine.createMany({
      data: Array.from({ length: ROUTINE_LIMITS.perOrg }, (_, i) => ({
        orgId: o.id, ownerId: others.id, name: `bulk ${i}`, check: "DUPLICATES" as const, cron: "0 8 * * *", nextRunAt: new Date(Date.now() + DAY), actorCap: "0", pausedAt: new Date(),
      })),
    });
    await expect(createRoutine(await ctxOf(u.id, o.id), base())).rejects.toThrow(/limit of 200/);
  });

  it("refuses a schedule of more than once a day, and projects the owner can't read", async () => {
    const ctx = await ctxOf(owner.id);
    await expect(createRoutine(ctx, base({ cron: "0 8,20 * * *" }))).rejects.toThrow(/at most once a day/);
    const hidden = await mkProject(orgId, "RN", { teamScopedAccess: true });
    await expect(createRoutine(ctx, base({ projectIds: [hidden] }))).rejects.toThrow(/projects you can see/);
  });
});

describe("Run now", () => {
  it("runs with the routine's context, not the caller's session, and at most once in five minutes", async () => {
    const A = await mkProject(orgId, "RO");
    const B = await mkProject(orgId, "RP");
    const inA = await mkItem(A, "rn stale A", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const inB = await mkItem(B, "rn stale B", { columnEnteredAt: new Date(Date.now() - 30 * DAY) });
    const r = await createRoutine(await ctxOf(owner.id), base({ check: "STALE", params: { days: 14 }, projectIds: [A] }));
    const now = new Date();
    const run = await runNow(await routineRow(r.id), now);
    expect(run).toMatchObject({ trigger: "MANUAL", status: "SUCCESS" });
    const stored = await prisma.cosmoRoutineRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(staleIds(stored)).toContain(inA);
    expect(staleIds(stored)).not.toContain(inB);
    // Next scheduled slot is untouched by a manual run.
    expect((await routineRow(r.id)).nextRunAt.getTime()).toBe(r.nextRunAt.getTime());
    await expect(runNow(await routineRow(r.id), new Date(now.getTime() + 60_000))).rejects.toBeInstanceOf(RunNowRefused);
    // Two clicks at once: one run.
    const later = new Date(now.getTime() + 6 * 60_000);
    const both = await Promise.allSettled([runNow(await routineRow(r.id), later), runNow(await routineRow(r.id), later)]);
    expect(both.filter((b) => b.status === "fulfilled")).toHaveLength(1);
  });

  it("a cap without ITEM_READ stops Run now even though the session has it", async () => {
    const u = await mkUser(orgId, "MEMBER", `cap-${Math.random().toString(36).slice(2, 6)}`);
    const ctx = await ctxOf(u.id);
    const r = await createRoutine(ctx, base());
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { actorCap: maskToDb(ctx.permissions & ~Permission.ITEM_READ) } });
    const run = await runNow(await routineRow(r.id));
    expect(run).toMatchObject({ status: "SKIPPED", error: REASONS.noCosmo });
  });
});

describe("findings as the owner sees them", () => {
  it("open pairs stay listed after a run that finds nothing new; only new pairs notify", async () => {
    const u = await mkUser(orgId, "MEMBER", `keep-${Math.random().toString(36).slice(2, 6)}`);
    const P = await mkProject(orgId, "RX");
    const a = await mkItem(P, `Invoice totals round the wrong way ${stamp}`);
    const b = await mkItem(P, `Invoice totals round the wrong way ${stamp}`);
    const c = await mkItem(P, `Search ignores accented letters ${stamp}`);
    const d = await mkItem(P, `Search ignores accented letters ${stamp}`);
    const r = await createRoutine(await ctxOf(u.id), base({ projectIds: [P] }));
    const ctx = await ctxOf(u.id);
    let t = Date.now();
    expect(new Set(dupIds(await runScheduled(r.id, new Date((t += 1_000)))))).toEqual(new Set([a, b, c, d]));
    expect(await notes(u.id)).toHaveLength(1);

    // Nothing new: the pairs are still there, and nobody is told again.
    const run2 = await runScheduled(r.id, new Date((t += 1_000)));
    expect(run2.status).toBe("SUCCESS");
    expect(new Set(dupIds(run2))).toEqual(new Set([a, b, c, d]));
    expect((await routineFindings(ctx, await routineRow(r.id))).duplicates).toHaveLength(2);
    expect(await notes(u.id)).toHaveLength(1);

    // Run now with nothing new keeps them too.
    await runNow(await routineRow(r.id), new Date((t += 1_000)));
    expect((await routineFindings(ctx, await routineRow(r.id))).duplicates).toHaveLength(2);

    // A pair dismissed, or one whose item was closed, is not carried on.
    await dismissPair(ctx, await routineRow(r.id), a, b);
    await prisma.workItem.update({ where: { id: d }, data: { columnKey: "done" } });
    const e = await mkItem(P, `Exports time out on large boards ${stamp}`);
    const f = await mkItem(P, `Exports time out on large boards ${stamp}`);
    const run4 = await runScheduled(r.id, new Date((t += 1_000)));
    expect(new Set(dupIds(run4))).toEqual(new Set([e, f]));
    // Told about the one new pair, not the old ones.
    const got = await notes(u.id);
    expect(got).toHaveLength(2);
    expect(got[1].body).toMatch(/^1 new/);
  });


  it("at the 50-pair cap, new pairs are never cut for standing ones, nor lost, and the bell counts them", async () => {
    const u = await mkUser(orgId, "MEMBER", `cap-${Math.random().toString(36).slice(2, 6)}`);
    const P = await mkProject(orgId, "SE");
    const extra = 5;
    const n = ROUTINE_LIMITS.pairs + extra;
    const t0 = Date.now() - 2 * 3_600_000;
    // n exact pairs (score 1), each pair's items one after the other.
    await prisma.workItem.createMany({
      data: Array.from({ length: 2 * n }, (_, i) => ({
        orgId, projectId: P, workItemTypeId: typeId, createdById: u.id, title: `cp${i >> 1}k twin${i >> 1}z`,
        description: "", columnKey: "todo", ticketNumber: 20_000 + i, createdAt: new Date(t0 + i * 1_000),
      })),
    });
    const r = await createRoutine(await ctxOf(u.id), base({ projectIds: [P] }));
    const pairsOf = (run: { findings: unknown }) => new Set(readFindings(run.findings).flatMap((f) => (f.kind === "duplicate" ? [[f.a, f.b].sort().join(":")] : [])));
    let t = Date.now();

    // More new pairs than the cap: 50 now, and the cursor stops before the rest.
    const run1 = await runScheduled(r.id, new Date((t += 1_000)));
    expect(pairsOf(run1).size).toBe(ROUTINE_LIMITS.pairs);
    expect(run1.truncated).toBe(true);

    // The next run finds the rest, keeps them all, and fills up with standing pairs.
    const run2 = await runScheduled(r.id, new Date((t += 1_000)));
    const new2 = [...pairsOf(run2)].filter((k) => !pairsOf(run1).has(k));
    expect(new2).toHaveLength(extra);
    expect(pairsOf(run2).size).toBe(ROUTINE_LIMITS.pairs);
    expect((await notes(u.id)).at(-1)!.body).toMatch(new RegExp(`^${extra} new`));

    // 50 standing pairs at score 1, then 3 new ones at 0.8: the new ones are kept.
    const fresh: string[] = [];
    for (let j = 0; j < 3; j++) {
      fresh.push(await mkItem(P, `nw${j}a nw${j}b nw${j}c nw${j}d nw${j}e`), await mkItem(P, `nw${j}a nw${j}b nw${j}c nw${j}d nw${j}f`));
    }
    const run3 = await runScheduled(r.id, new Date((t += 1_000)));
    const ids3 = new Set(dupIds(run3));
    for (const id of fresh) expect(ids3.has(id)).toBe(true);
    expect(pairsOf(run3).size).toBe(ROUTINE_LIMITS.pairs);
    expect(run3.truncated).toBe(true);
    const got = await notes(u.id);
    expect(got).toHaveLength(3);
    expect(got[2].body).toMatch(/^3 new/);
  }, 60_000);

  it("a dismissed pair disappears at once and is never flagged again", async () => {
    const P = await mkProject(orgId, "RQ");
    const a = await mkItem(P, `Calendar sync loses recurring events ${stamp}`);
    const b = await mkItem(P, `Calendar sync loses recurring events ${stamp}`);
    const r = await createRoutine(await ctxOf(owner.id), base({ projectIds: [P] }));
    await runScheduled(r.id);
    const ctx = await ctxOf(owner.id);
    let shown = await routineFindings(ctx, await routineRow(r.id));
    expect(shown.duplicates).toHaveLength(1);
    expect(shown.duplicates[0].a.title).toContain("Calendar sync");
    await dismissPair(ctx, await routineRow(r.id), b, a);
    shown = await routineFindings(ctx, await routineRow(r.id));
    expect(shown.duplicates).toHaveLength(0);
    // A fresh look from the start: still not flagged.
    await prisma.cosmoRoutine.update({ where: { id: r.id }, data: { dupCursorAt: null, dupCursorId: null } });
    expect((await runScheduled(r.id, new Date(Date.now() + 1_000))).status).toBe("NO_FINDINGS");
  });
});
