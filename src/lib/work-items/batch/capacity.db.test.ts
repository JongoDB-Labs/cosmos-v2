// @vitest-environment node
//
// The capacity view of a draft plan, against a real database: which items
// count as existing load (readable, this project, the kept sprints, archived
// left out, done kept), which sprints are kept, who sees people and teams,
// what happens when load can't be read, and who is refused.
//
// Each test works in its own sprints, so loads and capacity rows never mix.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import type { AuthContext } from "@/lib/rbac/check";
import { makeBatchWorld, type BatchWorld } from "./__tests__/world";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { GET as capacityRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-item-batches/[batchId]/capacity/route";
import { createBatch } from "./drafts.server";
import { batchCapacity, type BatchCapacity } from "./capacity.server";

let w: BatchWorld;
let owner: AuthContext;
let n = 10;
const extraUsers: string[] = [];

beforeAll(async () => {
  w = await makeBatchWorld({ people: 3, tag: "cap" });
  owner = (await loadMemberAuthContext(w.orgId, w.owner))!;
}, 60_000);

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: extraUsers } } }).catch(() => undefined);
  await w?.cleanup();
});

/** A fresh sprint of the world's PI (or of `parentId`), in `projectId`. */
async function sprint(name: string, opts: { parentId?: string | null; projectId?: string; kind?: "SPRINT" | "PHASE" | "PROGRAM_INCREMENT" } = {}) {
  n += 1;
  return (
    await prisma.interval.create({
      data: {
        orgId: w.orgId,
        projectId: opts.projectId ?? w.projectId,
        intervalKind: opts.kind ?? "SPRINT",
        number: n,
        name,
        parentId: opts.parentId === undefined ? w.piId : opts.parentId,
        startDate: new Date(`2027-01-${String(4 + (n % 20)).padStart(2, "0")}T00:00:00Z`),
        endDate: new Date("2027-03-26T00:00:00Z"),
      },
    })
  ).id;
}

async function item(fields: {
  intervalId: string | null;
  storyPoints?: number;
  assigneeId?: string | null;
  teamId?: string | null;
  archived?: boolean;
  done?: boolean;
  projectId?: string;
}) {
  const projectId = fields.projectId ?? w.projectId;
  const created = await createFixtureWorkItem({
    orgId: w.orgId,
    projectId,
    workItemTypeId: w.types.story,
    createdById: w.owner,
    title: `Existing ${Math.random().toString(36).slice(2, 6)}`,
    columnKey: fields.done ? "done" : "todo",
  });
  await prisma.workItem.update({
    where: { id: created.id },
    data: {
      intervalId: fields.intervalId,
      storyPoints: fields.storyPoints ?? 1,
      assigneeId: fields.assigneeId ?? null,
      teamId: fields.teamId ?? null,
      ...(fields.archived && { archivedAt: new Date() }),
      ...(fields.done && { completedAt: new Date() }),
    },
  });
  return created.id;
}

async function draft(ctx: AuthContext, rows: BatchRowDraft[], piIntervalId: string | null = w.piId, projectId = w.projectId) {
  return (await createBatch(ctx, { orgId: w.orgId, projectId }, { piIntervalId, rows }, "WIZARD")).id;
}

const cap = (ctx: AuthContext, batchId: string, opts?: { loadTimeoutMs?: number }, projectId = w.projectId) =>
  batchCapacity(ctx, { orgId: w.orgId, projectId, batchId }, opts);

const sprintOf = (c: BatchCapacity, id: string) => c.sprints.find((s) => s.intervalId === id);

/** A member of the world's project whose rules deny `action` on it. */
async function narrowed(action: string): Promise<AuthContext> {
  const user = await prisma.user.create({ data: { email: `n-${action}-${Math.random().toString(36).slice(2, 8)}@batch.test`, displayName: `Narrow ${action}` } });
  extraUsers.push(user.id);
  const member = await prisma.orgMember.create({
    data: {
      orgId: w.orgId, userId: user.id, role: "MEMBER", permissions: "0",
      abacRules: { rules: [{ effect: "deny", actions: [action], conditions: [{ attr: "projectId", op: "eq", value: w.projectId }] }] },
    },
  });
  await prisma.projectMember.create({ data: { projectId: w.projectId, orgMemberId: member.id } });
  return (await loadMemberAuthContext(w.orgId, user.id))!;
}

async function otherProject(key: string) {
  const id = (await prisma.project.create({ data: { orgId: w.orgId, name: `Other ${key}`, key: `${key}${Math.random().toString(36).slice(2, 5).toUpperCase()}` } })).id;
  return id;
}

describe("existing load", () => {
  it("counts done items; leaves out archived ones, the PI itself, unnamed sprints and other projects' items", async () => {
    const s1 = await sprint("Load sprint");
    const s2 = await sprint("Unnamed sprint");
    const p2 = await otherProject("LO");
    await item({ intervalId: s1, storyPoints: 3, assigneeId: w.owner, done: true });
    await item({ intervalId: s1, storyPoints: 5, assigneeId: w.owner, archived: true });
    await item({ intervalId: w.piId, storyPoints: 7, assigneeId: w.owner });
    await item({ intervalId: s2, storyPoints: 11, assigneeId: w.owner });
    // Another project the caller can read, pointing at this project's sprint.
    await item({ intervalId: s1, storyPoints: 13, assigneeId: w.owner, projectId: p2 });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2, assigneeIds: [w.owner] }]);

    const c = await cap(owner, id);
    expect(c.sprints.map((s) => s.intervalId)).toEqual([s1]);
    expect(sprintOf(c, s1)!.total).toMatchObject({ before: 3, added: 2, after: 5 });
    expect(sprintOf(c, s1)!.people!.find((p) => p.userId === w.owner)).toMatchObject({ before: 3, added: 2, after: 5 });
    expect(c.loadUnavailable).toBe(false);
  });

  it("a caller whose org role reads items but whose access here is narrowed: load unavailable, never zero", async () => {
    const ctx = await narrowed("ITEM_READ");
    const s1 = await sprint("Narrowed sprint");
    await item({ intervalId: s1, storyPoints: 4, assigneeId: w.owner });
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: w.owner, capacity: 10 } });
    const id = await draft(ctx, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2 }]);

    const c = await cap(ctx, id);
    expect(c.loadUnavailable).toBe(true);
    expect(sprintOf(c, s1)!.total).toEqual({ before: null, added: 2, after: null, capacity: 10, over: null });
  });

  it("the load query under a forced statement timeout: load unavailable, capacity still shown", async () => {
    const s1 = await sprint("Slow sprint");
    await item({ intervalId: s1, storyPoints: 4, assigneeId: w.owner });
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: w.owner, capacity: 9 } });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2 }]);

    // Hold a lock that the load's read must wait for, past its budget. This
    // file runs in parallel with the other DB tests, so, as the migration
    // tests that lock work_items: the lock is tried, never waited for
    // (NOWAIT, retried while busy), lock_timeout bounds any later wait, and it
    // is held only for this one short call.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let c: BatchCapacity | null = null;
    let elapsed = Infinity;
    const deadline = Date.now() + 20_000;
    for (;;) {
      let locked = false;
      try {
        await prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`LOCK TABLE work_items IN ACCESS EXCLUSIVE MODE NOWAIT`;
            await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
            locked = true;
            const t0 = Date.now();
            c = await cap(owner, id, { loadTimeoutMs: 300 });
            elapsed = Date.now() - t0;
          },
          { timeout: 20_000, maxWait: 10_000 },
        );
        break;
      } catch (e) {
        // Busy (lock_not_available): try again shortly.
        if (locked || !/55P03|could not obtain lock/.test(String((e as Error)?.message ?? e))) throw e;
        if (Date.now() > deadline) throw new Error("could not take the work_items lock in 20s");
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
      }
    }
    // loadTimeoutMs is honoured: well under the 5 s default budget.
    expect(elapsed).toBeLessThan(2_000);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[batch-capacity\] existing load timed out after 300 ms/));
    warn.mockRestore();
    expect(c!.loadUnavailable).toBe(true);
    expect(sprintOf(c!, s1)!.total).toMatchObject({ before: null, added: 2, after: null, capacity: 9 });
  });
});

describe("unit and sprints", () => {
  it("a project with no template: load in points, no over or under", async () => {
    const s1 = await sprint("No template sprint");
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: w.owner, capacity: 1 } });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 8, estimateHours: 99, assigneeIds: [w.owner] }]);
    const c = await cap(owner, id);
    expect(c.unit).toBe("points");
    expect(c.hasTemplate).toBe(false);
    expect(sprintOf(c, s1)!.total).toMatchObject({ added: 8, capacity: 1, over: null });
    expect(sprintOf(c, s1)!.people!.every((p) => p.over === null)).toBe(true);
  });

  it("a project that plans in PHASE intervals: they are shown", async () => {
    const p = await otherProject("PH");
    const member = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.orgId, userId: w.owner } });
    await prisma.projectMember.create({ data: { projectId: p, orgMemberId: member.id } });
    const phase = await sprint("Phase 1", { projectId: p, parentId: null, kind: "PHASE" });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: phase, storyPoints: 3 }], null, p);
    const c = await cap(owner, id, undefined, p);
    expect(c.sprints.map((s) => [s.intervalId, s.name])).toEqual([[phase, "Phase 1"]]);
    expect(c.sprints[0].total.added).toBe(3);
  });

  it("a sprint of another PI is not kept and is not counted; a row on the PI itself is counted apart", async () => {
    const otherPi = await sprint("PI 2", { parentId: null, kind: "PROGRAM_INCREMENT" });
    const otherSprint = await sprint("Other PI sprint", { parentId: otherPi });
    const mine = await sprint("Mine");
    const id = await draft(owner, [
      { tempId: "a", title: "A", intervalId: otherSprint, storyPoints: 3 },
      { tempId: "b", title: "B", intervalId: w.piId, storyPoints: 5 },
      { tempId: "c", title: "C", intervalId: mine, storyPoints: 1 },
    ]);
    const c = await cap(owner, id);
    expect(c.sprints.map((s) => s.intervalId)).toEqual([mine]);
    expect(c.notCounted).toBe(1);
    expect(c.notCountedOnPi).toBe(1);
  });

  it("a draft whose PI is a sprint, or whose PI was deleted: as with no PI", async () => {
    const otherPi = await sprint("PI 3", { parentId: null, kind: "PROGRAM_INCREMENT" });
    const otherSprint = await sprint("PI 3 sprint", { parentId: otherPi });
    const mine = await sprint("Mine 2");
    const rows: BatchRowDraft[] = [
      { tempId: "a", title: "A", intervalId: otherSprint, storyPoints: 3 },
      { tempId: "b", title: "B", intervalId: mine, storyPoints: 1 },
      { tempId: "c", title: "C", intervalId: otherPi, storyPoints: 4 },
    ];
    const asSprint = await cap(owner, await draft(owner, rows, mine));
    expect(asSprint.sprints.map((s) => s.intervalId).sort()).toEqual([mine, otherSprint].sort());
    expect(asSprint.notCountedOnPi).toBe(0);

    const doomed = await sprint("PI 4", { parentId: null, kind: "PROGRAM_INCREMENT" });
    const id = await draft(owner, rows, doomed);
    await prisma.interval.delete({ where: { id: doomed } });
    const deleted = await cap(owner, id);
    expect(deleted.sprints.map((s) => s.intervalId).sort()).toEqual([mine, otherSprint].sort());
    expect(deleted.notCountedOnPi).toBe(0);
  });

  it("a draft row naming a sprint of another project: nothing about it is returned", async () => {
    const p = await otherProject("XS");
    const foreign = await sprint("Foreign secret sprint", { projectId: p, parentId: null });
    await prisma.intervalCapacity.create({ data: { intervalId: foreign, userId: w.owner, capacity: 77 } });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: foreign, storyPoints: 3 }], null);
    const c = await cap(owner, id);
    expect(c.sprints).toEqual([]);
    const raw = JSON.stringify(c);
    expect(raw).not.toContain(foreign);
    expect(raw).not.toContain("Foreign secret sprint");
    expect(raw).not.toContain("77");
  });
});

describe("people and teams", () => {
  it("one roster for both sides: after a person moves team, their existing and draft work show under the new team", async () => {
    const person = w.people[0];
    const pm = await prisma.projectMember.findFirstOrThrow({ where: { projectId: w.projectId, orgMember: { userId: person } } });
    const a = (await prisma.team.create({ data: { orgId: w.orgId, projectId: w.projectId, name: "Team A" } })).id;
    const b = (await prisma.team.create({ data: { orgId: w.orgId, projectId: w.projectId, name: "Team B" } })).id;
    await prisma.teamMember.create({ data: { teamId: a, projectMemberId: pm.id } });
    const s1 = await sprint("Move sprint");
    await item({ intervalId: s1, storyPoints: 3, assigneeId: person });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2, assigneeIds: [person] }]);

    await prisma.teamMember.deleteMany({ where: { teamId: a, projectMemberId: pm.id } });
    await prisma.teamMember.create({ data: { teamId: b, projectMemberId: pm.id } });
    const teams = sprintOf(await cap(owner, id), s1)!.teams!;
    expect(teams.find((t) => t.teamId === b)).toMatchObject({ before: 3, added: 2 });
    expect(teams.find((t) => t.teamId === a)).toMatchObject({ before: 0, added: 0 });
  });

  it("an existing item whose team belongs to another project: that team id is never returned", async () => {
    const p = await otherProject("FT");
    const foreignTeam = (await prisma.team.create({ data: { orgId: w.orgId, projectId: p, name: "Foreign team" } })).id;
    const s1 = await sprint("Foreign team sprint");
    await item({ intervalId: s1, storyPoints: 3, assigneeId: null, teamId: foreignTeam });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 1 }]);
    const c = await cap(owner, id);
    expect(JSON.stringify(c)).not.toContain(foreignTeam);
    expect(sprintOf(c, s1)!.teams!.find((t) => t.teamId === "no_team")).toMatchObject({ before: 3 });
  });

  it("a person with a capacity row who is not a project member and has no work: under Not in this project, in the total, in no team", async () => {
    const user = await prisma.user.create({ data: { email: `outsider-${Math.random().toString(36).slice(2, 8)}@batch.test`, displayName: "Outsider" } });
    extraUsers.push(user.id);
    const om = await prisma.orgMember.create({ data: { orgId: w.orgId, userId: user.id, role: "MEMBER", permissions: "0" } });
    // A member of another project of this org, not of this one.
    await prisma.projectMember.create({ data: { projectId: await otherProject("OP"), orgMemberId: om.id } });
    const s1 = await sprint("Outsider sprint");
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: user.id, capacity: 6 } });
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: w.owner, capacity: 4 } });
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 1 }]);
    const s = sprintOf(await cap(owner, id), s1)!;
    expect(s.people!.find((p) => p.userId === "not_in_project")).toMatchObject({ capacity: 6, before: 0 });
    expect(s.total.capacity).toBe(10);
    expect(s.people!.map((p) => p.userId)).not.toContain(user.id);
    expect(s.teams!.find((t) => t.teamId === w.teamId)!.capacity).toBe(4);
  });

  it("without project read access: no user ids, names or team ids, and the totals equal the seeded sums", async () => {
    const ctx = await narrowed("PROJECT_READ");
    const member = w.people[2];
    const s1 = await sprint("Totals sprint");
    await item({ intervalId: s1, storyPoints: 3, assigneeId: member, teamId: w.teamId });
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: member, capacity: 5 } });
    await prisma.intervalCapacity.create({ data: { intervalId: s1, userId: w.owner, capacity: 7 } });
    const id = await draft(ctx, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2, assigneeIds: [member], teamId: w.teamId }]);

    // Through the route, as the browser gets it.
    h.ctx = ctx;
    const res = await capacityRoute(new NextRequest("http://localhost/x"), {
      params: Promise.resolve({ orgId: w.orgId, projectId: w.projectId, batchId: id }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw) as BatchCapacity;
    expect(body.peopleUnavailable).toBe(true);
    const names = await prisma.user.findMany({ where: { id: { in: [member, w.owner] } }, select: { displayName: true } });
    for (const s of [member, w.owner, w.teamId, ctx.userId, ...names.map((x) => x.displayName), "Core"]) expect(raw).not.toContain(s);
    expect(sprintOf(body, s1)!.total).toMatchObject({ before: 3, added: 2, after: 5, capacity: 12 });
    expect(sprintOf(body, s1)!.people).toBeUndefined();
    expect(sprintOf(body, s1)!.teams).toBeUndefined();
  });
});

describe("refusals", () => {
  const routeAs = async (ctx: unknown, batchId: string) => {
    h.ctx = ctx;
    return capacityRoute(new NextRequest("http://localhost/x"), {
      params: Promise.resolve({ orgId: w.orgId, projectId: w.projectId, batchId }),
    });
  };

  it("a plan that is no longer a draft: 409", async () => {
    const id = await draft(owner, [{ tempId: "a", title: "A" }]);
    await prisma.workItemBatch.update({ where: { id }, data: { status: "COMMITTED" } });
    expect((await routeAs(owner, id)).status).toBe(409);
  });

  it("without sprint access, another person's plan, or an API key: refused, with no plan data", async () => {
    const s1 = await sprint("Refused sprint");
    const id = await draft(owner, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2 }]);
    const noSprints = await narrowed("SPRINT_READ");
    const mine = await draft(noSprints, [{ tempId: "a", title: "A", intervalId: s1, storyPoints: 2 }]);
    const someoneElse = await loadMemberAuthContext(w.orgId, w.people[1]);
    const answers = [
      await routeAs(noSprints, mine),
      await routeAs(someoneElse, id),
      await routeAs({ ...owner, isApiKey: true, scopes: ["items:write", "read", "admin"] }, id),
    ];
    expect(answers.map((r) => r.status)).toEqual([403, 404, 403]);
    for (const r of answers) {
      const text = await r.text();
      expect(text).not.toContain("sprints");
      expect(text).not.toContain(s1);
    }
    h.ctx = owner;
  });
});
