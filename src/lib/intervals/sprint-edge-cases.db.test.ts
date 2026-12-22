// @vitest-environment node
//
// USMCPO-84: the edge cases USMCPO-71 left in sprint numbers.
// - Complete Sprint reads its items inside its transaction, after claiming the
//   sprint, so a restore or archive that finished before it, or a second
//   Complete, can't leave the report and the items disagreeing. (One still
//   being saved while Complete reads the items can still be missed: accepted.)
// - A new archive gets the server's time, not the caller's.
// - The assistant's item lists leave out archived items unless asked.
// - Planning and Review apply the archived rule inside a team filter too.
//
// Against a real database, through the real routes and assistant tools. Only
// `getAuthContext` and next/cache's revalidate calls (which need a request) are
// stood in for, plus a pass-through wrapper on `writeIntervalChange` that can
// run one hook in the moment between a completion's early checks and its
// transaction. Story points are powers of two, so a total names its exact set.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { getAuthContext } = vi.hoisted(() => ({ getAuthContext: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext, getCurrentUser: async () => null }));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

/** Runs once, just before the next writeIntervalChange call. It clears itself first, so a nested call doesn't re-enter it. */
const hook = vi.hoisted(() => ({ fn: null as null | (() => Promise<void>) }));
vi.mock("@/lib/intervals/pi-lifecycle.server", async (orig) => {
  const real = await orig<typeof import("@/lib/intervals/pi-lifecycle.server")>();
  const writeIntervalChange = (async (...args: Parameters<typeof real.writeIntervalChange>) => {
    const fn = hook.fn;
    hook.fn = null;
    if (fn) await fn();
    return real.writeIntervalChange(...args);
  }) as typeof real.writeIntervalChange;
  return { ...real, writeIntervalChange };
});

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import type { ToolContext } from "@/lib/ai/executors/_ctx";
import { completeInterval as completeTool } from "@/lib/ai/executors/projects";
import { executeTool } from "@/lib/ai/tool-executor";
import { GET as planningRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/planning/route";
import { GET as ceremonyRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/ceremony/route";
import { POST as completeRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/complete/route";
import { PUT as putItemRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/route";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const DAY = 86_400_000;
const BEFORE = new Date(Date.now() - 20 * DAY);

let orgId = "", ownerId = "", P = "", typeId = "", boardId = "", teamId = "";
let owner: ToolContext;
let sprintN = 0;

async function newSprint(status: "PLANNED" | "ACTIVE" | "COMPLETED", report?: object) {
  const n = ++sprintN;
  return (await prisma.interval.create({
    data: {
      orgId, projectId: P, number: n, name: `Sprint ${n}`, status, ...(report && { report }),
      startDate: new Date(Date.now() - 14 * DAY), endDate: new Date(Date.now() + DAY),
    },
  })).id;
}

async function make(
  name: string, intervalId: string | null, storyPoints: number, done: boolean,
  extra: { archivedAt?: Date | null; teamId?: string | null; assigneeId?: string | null } = {},
) {
  const row = await createFixtureWorkItem({
    orgId, projectId: P, workItemTypeId: typeId, createdById: ownerId, title: name, columnKey: done ? "done" : "todo",
  });
  await prisma.workItem.update({
    where: { id: row.id },
    data: {
      intervalId, storyPoints, archivedAt: extra.archivedAt ?? null, teamId: extra.teamId ?? null,
      assigneeId: extra.assigneeId === undefined ? ownerId : extra.assigneeId, completedAt: done ? BEFORE : null,
    },
  });
  return row.id;
}

async function call(
  handler: (r: NextRequest, c: never) => Promise<Response>,
  params: Record<string, string>, search = "", method = "GET", body?: unknown,
) {
  getAuthContext.mockResolvedValue(owner.auth);
  return handler(
    new NextRequest(`http://localhost/x${search}`, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    }),
    { params: Promise.resolve({ orgId, projectId: P, ...params }) } as never,
  );
}
async function ok(res: Promise<Response>) {
  const r = await res;
  expect(r.status).toBe(200);
  return r.json();
}
const complete = (intervalId: string, body: object = {}) => call(completeRoute, { intervalId }, "", "POST", body);
const putItem = (itemId: string, body: object) => call(putItemRoute, { itemId }, "", "PUT", body);
const archive = (id: string, archivedAt: Date | null) => prisma.workItem.update({ where: { id }, data: { archivedAt } });
const intervalOf = async (id: string) =>
  (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { intervalId: true } })).intervalId;
const archivedAtOf = async (id: string) =>
  (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { archivedAt: true } })).archivedAt;
const movesOf = (id: string) => prisma.domainEvent.count({ where: { orgId, subjectId: id, type: "work_item.updated" } });
const reportOf = async (id: string) =>
  (await prisma.interval.findUniqueOrThrow({ where: { id }, select: { report: true } })).report as Record<string, unknown>;

beforeAll(async () => {
  ownerId = (await prisma.user.create({ data: { email: `owner-${stamp}@edges.test`, displayName: `owner ${stamp}` } })).id;
  orgId = (await prisma.organization.create({ data: { name: `edges ${stamp}`, slug: `edge-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  const templateId = (await prisma.projectTemplate.create({
    data: { orgId, slug: `tpl-${stamp}`, sector: "software", name: `Template ${stamp}`, defaultConfig: {} },
  })).id;
  P = (await prisma.project.create({
    data: { orgId, name: "Edges", key: `ED${stamp.slice(-4).toUpperCase()}`, projectTemplateId: templateId },
  })).id;
  await ensureFixtureStatuses(P);
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  boardId = (await prisma.board.create({ data: { orgId, projectId: P, name: "Review", type: "SPRINT_REVIEW" } })).id;
  // A team with no members: only items naming it are its work.
  teamId = (await prisma.team.create({ data: { orgId, projectId: P, name: "Alpha" } })).id;
  owner = await memberToolCtx(orgId, ownerId);
}, 120_000);

afterEach(() => {
  hook.fn = null;
});

afterAll(async () => {
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: ownerId } }).catch(() => undefined);
});

describe("Complete Sprint reads its items inside its transaction", () => {
  // A open, B done, E open: live. C done, D open, F done: archived before.
  // In the moment before the transaction, C, D and F are restored and B and E archived.
  const setUp = async (tag: string) => {
    const [from, next] = [await newSprint("ACTIVE"), await newSprint("PLANNED")];
    const f = {
      from, next,
      A: await make(`${tag}-A`, from, 1, false),
      B: await make(`${tag}-B`, from, 2, true),
      C: await make(`${tag}-C`, from, 4, true, { archivedAt: BEFORE }),
      D: await make(`${tag}-D`, from, 8, false, { archivedAt: BEFORE }),
      E: await make(`${tag}-E`, from, 16, false),
      F: await make(`${tag}-F`, from, 32, true, { archivedAt: BEFORE }),
    };
    hook.fn = async () => {
      for (const id of [f.C, f.D, f.F]) await archive(id, null);
      for (const id of [f.B, f.E]) await archive(id, new Date());
    };
    return f;
  };
  type Fixture = Awaited<ReturnType<typeof setUp>>;
  const expectCompleted = async (f: Fixture, report: Record<string, unknown>) => {
    expect(report).toMatchObject({ totalItems: 4, totalStoryPoints: 45, velocity: 36 });
    expect([...(report.carriedItemIds as string[])].sort()).toEqual([f.A, f.D].sort());
    expect([await intervalOf(f.A), await movesOf(f.A)]).toEqual([f.next, 1]);
    expect([await intervalOf(f.D), await movesOf(f.D)]).toEqual([f.next, 1]);
    // Archived in that moment: left in the finished sprint, not moved, not counted.
    expect([await intervalOf(f.B), await movesOf(f.B)]).toEqual([f.from, 0]);
    expect([await intervalOf(f.E), await movesOf(f.E)]).toEqual([f.from, 0]);
  };

  it("the Complete button, and its audit row", async () => {
    const f = await setUp("route");
    const body = await ok(complete(f.from, { moveIncompleteToIntervalId: f.next }));
    await expectCompleted(f, body.report);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { orgId, action: "interval.completed", entityId: f.from } });
    expect((audit.metadata as Record<string, string>).totalItems).toBe("4");
  });

  it("the assistant's complete_interval", async () => {
    const f = await setUp("tool");
    const out = (await completeTool({ projectId: P, intervalId: f.from, moveIncompleteToIntervalId: f.next }, owner)) as {
      error?: string; report: Record<string, unknown>;
    };
    expect(out.error).toBeUndefined();
    await expectCompleted(f, out.report);
  });

  it("a second Complete that passed its early check after the first finished is refused and leaves the first one's report", async () => {
    const [from, next] = [await newSprint("ACTIVE"), await newSprint("PLANNED")];
    const G = await make("race-G", from, 1, false);
    await make("race-H", from, 2, true);
    let first: { error?: string; report?: Record<string, unknown> } = {};
    // The assistant completes the sprint, into `next`, after the route's early checks passed.
    hook.fn = async () => {
      first = (await completeTool({ projectId: P, intervalId: from, moveIncompleteToIntervalId: next }, owner)) as typeof first;
    };
    const res = await complete(from);
    expect(first.error).toBeUndefined();
    expect(res.status).toBe(409);
    expect(await intervalOf(G)).toBe(next);
    expect(await reportOf(from)).toMatchObject({ carriedItemIds: [G], totalItems: 2, velocity: 2 });
  });
});

describe("a new archive gets the server's time", () => {
  const between = (d: Date | null, start: number, end: number) => {
    expect(d).not.toBeNull();
    expect(d!.getTime()).toBeGreaterThanOrEqual(start - 1000);
    expect(d!.getTime()).toBeLessThanOrEqual(end + 1000);
  };

  it("a date in the future", async () => {
    const id = await make("future", null, 1, false);
    const start = Date.now();
    await ok(putItem(id, { archivedAt: new Date(Date.now() + DAY).toISOString() }));
    between(await archivedAtOf(id), start, Date.now());
  });

  it("a date long ago", async () => {
    const id = await make("past", null, 1, false);
    const start = Date.now();
    await ok(putItem(id, { archivedAt: "2001-01-01T00:00:00.000Z" }));
    between(await archivedAtOf(id), start, Date.now());
  });

  it("an item already archived keeps its first date", async () => {
    const id = await make("again", null, 1, false, { archivedAt: BEFORE });
    await ok(putItem(id, { archivedAt: new Date().toISOString() }));
    expect(await archivedAtOf(id)).toEqual(BEFORE);
  });

  it("work archived just after the close still counts, even from a slow clock", async () => {
    const from = await newSprint("ACTIVE");
    const done = await make("slow-done", from, 1, true);
    await make("slow-other", from, 2, true);
    const body = await ok(complete(from));
    const closedAt = Date.parse(body.report.completedAt);
    await ok(putItem(done, { archivedAt: new Date(closedAt - 2 * 60_000).toISOString() }));
    const review = await ok(call(ceremonyRoute, { intervalId: from }, `?boardId=${boardId}`));
    expect([review.metrics.totalItems, review.metrics.totalPoints]).toEqual([2, 3]);
  });
});

describe("the assistant's item lists leave out archived items unless asked", () => {
  let sprint = "", live = "", gone = "";
  beforeAll(async () => {
    sprint = await newSprint("PLANNED");
    live = await make("list-live", sprint, 1, false);
    gone = await make("list-archived", sprint, 2, false, { archivedAt: BEFORE });
  });
  type Listed = { error?: string; items: { id: string; archived: boolean }[] };
  const flags = (out: Listed) =>
    Object.fromEntries(out.items.filter((i) => i.id === live || i.id === gone).map((i) => [i.id === live ? "live" : "archived", i.archived]));

  it("list_work_items", async () => {
    const list = (extra: object) => executeTool("list_work_items", { projectId: P, limit: 100, ...extra }, owner) as Promise<Listed>;
    expect(flags(await list({}))).toEqual({ live: false });
    expect(flags(await list({ includeArchived: false }))).toEqual({ live: false });
    expect(flags(await list({ includeArchived: true }))).toEqual({ live: false, archived: true });
    expect((await list({ includeArchived: "false" })).error).toMatch(/Invalid input/);
  });

  it("query_work_items", async () => {
    const query = (extra: object) => executeTool("query_work_items", { projectId: P, intervalId: sprint, ...extra }, owner) as Promise<Listed>;
    expect(flags(await query({}))).toEqual({ live: false });
    expect(flags(await query({ includeArchived: false }))).toEqual({ live: false });
    expect(flags(await query({ includeArchived: true }))).toEqual({ live: false, archived: true });
    expect((await query({ includeArchived: "false" })).error).toMatch(/includeArchived/);
  });
});

describe("Planning and Review apply the archived rule inside a team filter", () => {
  const teamSet = async (status: "ACTIVE" | "COMPLETED") => {
    const tag = status.toLowerCase();
    const sprint = await newSprint("ACTIVE");
    // Unassigned, so the team rule can't pull the non-team items in through a member.
    const opts = (extra: object) => ({ teamId, assigneeId: null, ...extra });
    await make(`${tag}-team-live`, sprint, 1, true, opts({}));
    await make(`${tag}-team-archivedBefore`, sprint, 2, true, opts({ archivedAt: BEFORE }));
    const after = await make(`${tag}-team-archivedAfter`, sprint, 4, true, opts({}));
    await make(`${tag}-other`, sprint, 8, true, { assigneeId: null });
    await make(`${tag}-other-archived`, sprint, 16, true, { assigneeId: null, archivedAt: BEFORE });
    if (status === "COMPLETED") {
      // Completed through the route, then the done team item is archived after the close.
      await ok(complete(sprint));
      await archive(after, new Date(Date.now() + 1000));
    } else {
      await archive(after, new Date());
    }
    return sprint;
  };
  const planning = (sprint: string) => ok(call(planningRoute, { intervalId: sprint }, `?teamId=${teamId}`));
  const review = (sprint: string) => ok(call(ceremonyRoute, { intervalId: sprint }, `?boardId=${boardId}&teamId=${teamId}`));

  it("a finished sprint counts the team's live work and what it archived after the close", async () => {
    const sprint = await teamSet("COMPLETED");
    expect((await planning(sprint)).committed).toEqual({ total: 5, itemCount: 2 });
    const body = await review(sprint);
    expect([body.metrics.totalItems, body.metrics.totalPoints]).toEqual([2, 5]);
  });

  it("a running sprint leaves out all of the team's archived work", async () => {
    const sprint = await teamSet("ACTIVE");
    expect((await planning(sprint)).committed).toEqual({ total: 1, itemCount: 1 });
    const body = await review(sprint);
    expect([body.metrics.totalItems, body.metrics.totalPoints]).toEqual([1, 1]);
  });
});
