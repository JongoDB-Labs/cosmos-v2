// @vitest-environment node
//
// USMCPO-71: an archived item does not count in a sprint, except in a finished
// sprint when it was archived after that sprint was completed.
//
// Against a real database, through the real routes and assistant tools. Only
// `getAuthContext` and next/cache's revalidate calls (which need a request) are
// stood in for. Story points are powers of two, so a total names its exact set,
// and every sprint holds a live item beside each archived one, so an absence
// cannot pass on an empty fixture.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { getAuthContext } = vi.hoisted(() => ({ getAuthContext: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext, getCurrentUser: async () => null }));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import type { ToolContext } from "@/lib/ai/executors/_ctx";
import { completeInterval as completeTool, listIntervals as listTool } from "@/lib/ai/executors/projects";
import { executeTool } from "@/lib/ai/tool-executor";
import { GET as planningRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/planning/route";
import { GET as ceremonyRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/ceremony/route";
import { POST as completeRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/complete/route";
import { GET as getRoute, PUT as putRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/route";
import { GET as listRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/route";
import { GET as sprintsRoute } from "@/app/api/v1/orgs/[orgId]/analytics/sprints/route";
import { GET as intervalsRoute } from "@/app/api/v1/orgs/[orgId]/analytics/intervals/route";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const DAY = 86_400_000;
const CLOSE = new Date(Date.now() - 10 * DAY);
const BEFORE = new Date(CLOSE.getTime() - DAY);
const AFTER = new Date(CLOSE.getTime() + DAY);

let orgId = "", ownerId = "", P = "", typeId = "", boardId = "";
let owner: ToolContext;
let sprintN = 0;
/** active: running. closed: completed at CLOSE. plain: completed by a plain edit, so it has no report. */
const sprint = { active: "", closed: "", plain: "" };
const item: Record<string, string> = {};

async function newSprint(status: "PLANNED" | "ACTIVE" | "COMPLETED", report?: object, projectId = P) {
  const n = ++sprintN;
  const row = await prisma.interval.create({
    data: {
      orgId, projectId, number: n, name: `Sprint ${n}`, status, ...(report && { report }),
      startDate: new Date(Date.now() - 24 * DAY), endDate: CLOSE,
    },
  });
  return row.id;
}

async function make(
  name: string, intervalId: string, storyPoints: number, done: boolean, archivedAt: Date | null = null, projectId = P,
) {
  const row = await createFixtureWorkItem({
    orgId, projectId, workItemTypeId: typeId, createdById: ownerId, title: name, columnKey: done ? "done" : "todo",
  });
  await prisma.workItem.update({
    where: { id: row.id },
    data: { intervalId, storyPoints, archivedAt, assigneeId: ownerId, completedAt: done ? BEFORE : null },
  });
  item[name] = row.id;
  return row.id;
}

async function call(
  handler: (r: NextRequest, c: never) => Promise<Response>,
  intervalId = "", search = "", method = "GET", body?: unknown, projectId = P,
) {
  getAuthContext.mockResolvedValue(owner.auth);
  const res = await handler(
    new NextRequest(`http://localhost/x${search}`, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    }),
    { params: Promise.resolve({ orgId, projectId, intervalId }) } as never,
  );
  expect(res.status).toBe(200);
  return res.json();
}
const review = (intervalId: string) => call(ceremonyRoute, intervalId, `?boardId=${boardId}`);
const names = (rows: { id: string }[]) => rows.map((r) => Object.keys(item).find((k) => item[k] === r.id) ?? r.id).sort();
const intervalOf = async (id: string) =>
  (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { intervalId: true } })).intervalId;
/** The recorded changes of an item: completing a sprint records one per item it moves. */
const movesOf = (id: string) => prisma.domainEvent.count({ where: { orgId, subjectId: id, type: "work_item.updated" } });

let templateId = "";
/** A software project with the default statuses. */
async function newProject(key: string) {
  const id = (await prisma.project.create({
    data: { orgId, name: key, key: `${key}${stamp.slice(-4).toUpperCase()}`, projectTemplateId: templateId },
  })).id;
  await ensureFixtureStatuses(id);
  return id;
}

beforeAll(async () => {
  ownerId = (await prisma.user.create({ data: { email: `owner-${stamp}@archived.test`, displayName: `owner ${stamp}` } })).id;
  orgId = (await prisma.organization.create({ data: { name: `archived ${stamp}`, slug: `arch-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  // A "software" template makes the capacity unit points.
  templateId = (await prisma.projectTemplate.create({
    data: { orgId, slug: `tpl-${stamp}`, sector: "software", name: `Template ${stamp}`, defaultConfig: {} },
  })).id;
  P = await newProject("AR");
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  boardId = (await prisma.board.create({ data: { orgId, projectId: P, name: "Review", type: "SPRINT_REVIEW" } })).id;

  sprint.active = await newSprint("ACTIVE");
  await make("open", sprint.active, 1, false);
  await make("openArchived", sprint.active, 2, false, AFTER);
  await make("done", sprint.active, 4, true);
  await make("doneArchived", sprint.active, 8, true, AFTER);

  // Its recorded carried list names an item that is archived now.
  sprint.closed = await newSprint("COMPLETED", { completedAt: CLOSE.toISOString(), carriedItemIds: [item.openArchived] });
  await make("shipped", sprint.closed, 16, true);
  await make("shippedArchivedBefore", sprint.closed, 32, true, BEFORE);
  await make("shippedArchivedAfter", sprint.closed, 64, true, AFTER);
  await make("openArchivedBefore", sprint.closed, 128, false, BEFORE);

  sprint.plain = await newSprint("COMPLETED");
  await make("plainArchived", sprint.plain, 256, true, BEFORE);

  owner = await memberToolCtx(orgId, ownerId);
}, 120_000);

afterAll(async () => {
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: ownerId } }).catch(() => undefined);
});

describe("Planning", () => {
  it("commits only the items that aren't archived", async () => {
    const body = await call(planningRoute, sprint.active);
    expect(body.unit).toBe("points");
    expect(body.committed).toEqual({ total: 5, itemCount: 2 });
  });

  it("commits, in a finished sprint, the work archived after it closed", async () => {
    expect((await call(planningRoute, sprint.closed)).committed).toEqual({ total: 80, itemCount: 2 });
  });

  it("suggests capacity from what each finished sprint delivered, each by its own close", async () => {
    // Its own project: suggestions read the last three finished sprints, and
    // other tests here complete sprints of their own.
    const Q = await newProject("AS");
    const closed = await newSprint("COMPLETED", { completedAt: CLOSE.toISOString(), carriedItemIds: [] }, Q);
    await make("q-shipped", closed, 16, true, null, Q);
    await make("q-archivedBefore", closed, 32, true, BEFORE, Q);
    await make("q-archivedAfter", closed, 64, true, AFTER, Q);
    // No recorded close, so its archived work counts.
    await make("q-plain", await newSprint("COMPLETED", undefined, Q), 256, true, BEFORE, Q);
    const active = await newSprint("ACTIVE", undefined, Q);
    const body = await call(planningRoute, active, "", "GET", undefined, Q);
    expect(body.suggestions[ownerId]).toBe((16 + 64 + 256) / 2);
  });
});

describe("Review", () => {
  it("a running sprint leaves archived items out of every section", async () => {
    const body = await review(sprint.active);
    expect([body.metrics.totalItems, body.metrics.totalPoints]).toEqual([2, 5]);
    expect(names(body.shipped)).toEqual(["done"]);
    expect(body.carried.kind).toBe("live");
    expect(names(body.carried.items)).toEqual(["open"]);
  });

  it("a finished sprint keeps the work archived after it closed, and drops what was archived before", async () => {
    const body = await review(sprint.closed);
    expect([body.metrics.totalItems, body.metrics.totalPoints]).toEqual([2, 80]);
    expect(names(body.shipped)).toEqual(["shipped", "shippedArchivedAfter"]);
  });

  it("a recorded carried list still names an item archived since", async () => {
    const body = await review(sprint.closed);
    expect(body.carried.kind).toBe("recorded");
    expect(names(body.carried.items)).toEqual(["openArchived"]);
  });

  it("a finished sprint with no recorded close counts everything", async () => {
    const body = await review(sprint.plain);
    expect([body.metrics.totalItems, body.metrics.totalPoints]).toEqual([1, 256]);
  });

  it("does not send archivedAt", async () => {
    for (const id of Object.values(sprint)) {
      expect(JSON.stringify(await review(id))).not.toContain("archivedAt");
    }
  });

  it("counts an item again once it is restored in a finished sprint, even if it is archived again", async () => {
    const id = item.shippedArchivedBefore;
    try {
      await prisma.workItem.update({ where: { id }, data: { archivedAt: null } });
      expect((await review(sprint.closed)).metrics.totalPoints).toBe(112);
      await prisma.workItem.update({ where: { id }, data: { archivedAt: new Date() } });
      expect((await review(sprint.closed)).metrics.totalPoints).toBe(112);
    } finally {
      await prisma.workItem.update({ where: { id }, data: { archivedAt: BEFORE } });
    }
  });
});

describe("archiving an item that is already archived", () => {
  it("keeps its first archive date, so it still does not count in a sprint finished in between", async () => {
    const id = item.shippedArchivedBefore;
    try {
      const out = (await executeTool("archive_work_item", { itemId: id }, owner)) as { archived?: boolean };
      expect(out).toMatchObject({ archived: true });
      expect((await prisma.workItem.findUniqueOrThrow({ where: { id } })).archivedAt).toEqual(BEFORE);
      expect((await review(sprint.closed)).metrics.totalPoints).toBe(80);
    } finally {
      await prisma.workItem.update({ where: { id }, data: { archivedAt: BEFORE } });
    }
  });

  it("a restored item archived again gets a new date", async () => {
    const id = item.openArchived;
    try {
      await executeTool("archive_work_item", { itemId: id, archived: false }, owner);
      const start = Date.now();
      await executeTool("archive_work_item", { itemId: id }, owner);
      const row = await prisma.workItem.findUniqueOrThrow({ where: { id } });
      expect(row.archivedAt!.getTime()).toBeGreaterThanOrEqual(start - 1000);
    } finally {
      await prisma.workItem.update({ where: { id }, data: { archivedAt: AFTER } });
    }
  });
});

describe("completing a sprint leaves its archived items in it, uncounted", () => {
  const setUp = async (tag: string) => {
    const [from, next] = [await newSprint("ACTIVE"), await newSprint("PLANNED")];
    return {
      from, next,
      open: await make(`${tag}-open`, from, 1, false),
      openArchived: await make(`${tag}-openArchived`, from, 2, false, BEFORE),
      done: await make(`${tag}-done`, from, 4, true),
      doneArchived: await make(`${tag}-doneArchived`, from, 8, true, BEFORE),
    };
  };
  type Fixture = Awaited<ReturnType<typeof setUp>>;
  const expectCompleted = async (f: Fixture, report: object) => {
    expect(report).toMatchObject({ totalItems: 2, totalStoryPoints: 5, velocity: 4, carriedItemIds: [f.open] });
    expect([await intervalOf(f.open), await movesOf(f.open)]).toEqual([f.next, 1]);
    expect([await intervalOf(f.openArchived), await movesOf(f.openArchived)]).toEqual([f.from, 0]);
    expect(await intervalOf(f.doneArchived)).toBe(f.from);
  };

  it("the Complete button", async () => {
    const f = await setUp("route");
    const body = await call(completeRoute, f.from, "", "POST", { moveIncompleteToIntervalId: f.next });
    await expectCompleted(f, body.report);
    expect(body._count.workItems).toBe(1);
  });

  it("the assistant's complete_interval", async () => {
    const f = await setUp("tool");
    const out = (await completeTool({ projectId: P, intervalId: f.from, moveIncompleteToIntervalId: f.next }, owner)) as {
      error?: string; report: object;
    };
    expect(out.error).toBeUndefined();
    await expectCompleted(f, out.report);
  });
});

describe("a sprint's item list and counts match its board: no archived items", () => {
  type Counted = { id: string; _count: { workItems: number } };
  const countOf = (rows: Counted[], id: string) => rows.find((r) => r.id === id)?._count.workItems;
  const expected = () => [[sprint.active, 2], [sprint.closed, 1], [sprint.plain, 0]] as const;

  it("the sprint itself", async () => {
    const body = await call(getRoute, sprint.active);
    expect(names(body.workItems)).toEqual(["done", "open"]);
    expect(body._count.workItems).toBe(2);
    expect(names((await call(getRoute, sprint.closed)).workItems)).toEqual(["shipped"]);
  });

  it("the answer to an update", async () => {
    expect((await call(putRoute, sprint.active, "", "PUT", { goal: "x" }))._count.workItems).toBe(2);
  });

  it("the sprint list", async () => {
    const rows = await call(listRoute);
    for (const [id, n] of expected()) expect(countOf(rows, id)).toBe(n);
  });

  it("the assistant's list_intervals", async () => {
    const { intervals } = (await listTool({ projectId: P }, owner)) as { intervals: Counted[] };
    for (const [id, n] of expected()) expect(countOf(intervals, id)).toBe(n);
  });

  it("the assistant's query_intervals, with and without a project", async () => {
    for (const input of [{ projectId: P, limit: 20 }, { limit: 20 }]) {
      const { intervals } = (await executeTool("query_intervals", input, owner)) as { intervals: Counted[] };
      for (const [id, n] of expected()) expect(countOf(intervals, id)).toBe(n);
    }
  });
});

describe("Analytics and the assistant's brief", () => {
  it("sprint velocity", async () => {
    const rows = (await call(sprintsRoute, "", `?projectId=${P}&limit=50`)) as { sprintId: string }[];
    const row = (id: string) => rows.find((r) => r.sprintId === id);
    expect(row(sprint.closed)).toMatchObject({ velocity: 80, totalPoints: 80, completedItems: 2, totalItems: 2 });
    expect(row(sprint.plain)).toMatchObject({ velocity: 256, totalItems: 1 });
  });

  it("interval analytics", async () => {
    const rows = (await call(intervalsRoute, "", `?projectId=${P}&limit=50`)) as { intervalId: string }[];
    const row = (id: string) => rows.find((r) => r.intervalId === id);
    expect(row(sprint.closed)).toMatchObject({ velocity: 80, completedItems: 2, totalItems: 2 });
    expect(row(sprint.plain)).toMatchObject({ velocity: 256, totalItems: 1 });
  });

  it("generate_interval_brief", async () => {
    const brief = async (intervalId: string) =>
      ((await executeTool("generate_interval_brief", { projectId: P, intervalId }, owner)) as { progress: object }).progress;
    expect(await brief(sprint.active)).toMatchObject({ totalItems: 2, completedItems: 1, totalPoints: 5, completedPoints: 4 });
    expect(await brief(sprint.closed)).toMatchObject({ totalItems: 2, completedItems: 2, totalPoints: 80, completedPoints: 80 });
  });
});
