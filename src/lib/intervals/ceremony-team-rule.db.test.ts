// @vitest-environment node
//
// USMCPO-65: Planning and Review count a team's work by the board's team rule
// (itemMatchesTeam): items naming the team, plus team-less items assigned to
// its current members. Before this, both narrowed by assignee only, so an item
// on team A assigned to a team-B person counted as B's, and an item on team A
// with no assignee counted as nobody's.
//
// Against a real database, through the real routes. Only `getAuthContext`
// (handing each route the owner's real AuthContext) and next/cache's
// revalidate calls (which need a request) are stood in for. Each item has
// distinct story points (powers of two), so a total names its exact set. Every
// "none"/"never" assertion has a positive beside it: the same row is found
// under another team or "All teams", so an absence cannot pass on an empty
// fixture.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";

const { getAuthContext } = vi.hoisted(() => ({ getAuthContext: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import type { ToolContext } from "@/lib/ai/executors/_ctx";
import { GET as planningRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/planning/route";
import { GET as ceremonyRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/intervals/[intervalId]/ceremony/route";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const userIds: string[] = [];
let orgId = "";
let owner: ToolContext;
/** P is the project under test; Q is another project in the same org. */
let P = "";
let Q = "";
const team = { A: "", B: "", C: "", X: "" };
const user = { a1: "", b1: "", ab: "" };
/** S: the ACTIVE sprint. R: a COMPLETED sprint whose report records carried items. */
const sprint = { S: "", H: "", R: "" };
let boardId = "";
const item: Record<string, string> = {};

async function newUser(name: string) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}@team-rule.test`, displayName: `${name} ${stamp}` } });
  userIds.push(u.id);
  return u.id;
}

/** Call a route as the owner; returns the status and the parsed body. */
async function asOwner(
  handler: (r: NextRequest, c: never) => Promise<Response>,
  params: Record<string, string>,
  search: string,
) {
  getAuthContext.mockResolvedValue(owner.auth);
  const res = await handler(
    new NextRequest(`http://localhost/api/v1/orgs/${orgId}/x${search}`),
    { params: Promise.resolve({ orgId, ...params }) } as never,
  );
  return { status: res.status, body: await res.json() };
}

async function review(intervalId: string, teamId: string | null) {
  const r = await asOwner(
    ceremonyRoute,
    { projectId: P, intervalId },
    `?boardId=${boardId}${teamId ? `&teamId=${teamId}` : ""}`,
  );
  expect(r.status).toBe(200);
  return r.body as {
    metrics: { totalItems: number; totalPoints: number };
    shipped: unknown[];
    carried: { kind: string; items: { id: string }[] };
  };
}

async function planning(teamId: string | null) {
  const r = await asOwner(planningRoute, { projectId: P, intervalId: sprint.S }, teamId ? `?teamId=${teamId}` : "");
  expect(r.status).toBe(200);
  return r.body as {
    unit: string;
    committed: { total: number; itemCount: number };
    current: Record<string, number>;
    suggestions: Record<string, number>;
  };
}

/** The item names behind a list of ids, sorted. */
const names = (rows: { id: string }[]) =>
  rows.map((r) => Object.keys(item).find((k) => item[k] === r.id) ?? r.id).sort();

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `team rule ${stamp}`, slug: `tr-${stamp}` } })).id;
  const ownerId = await newUser("owner");
  const ownerMemberId = (await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } })).id;

  // A "software" template makes the capacity unit points.
  const templateId = (await prisma.projectTemplate.create({
    data: { orgId, slug: `tpl-${stamp}`, sector: "software", name: `Template ${stamp}`, defaultConfig: {} },
  })).id;
  const k = stamp.slice(-4).toUpperCase();
  P = (await prisma.project.create({ data: { orgId, name: "Team rule", key: `TRP${k}`, projectTemplateId: templateId } })).id;
  Q = (await prisma.project.create({ data: { orgId, name: "Elsewhere", key: `TRQ${k}` } })).id;
  await prisma.projectMember.create({ data: { projectId: P, orgMemberId: ownerMemberId, role: "MANAGER" } });

  const projectMemberId: Record<string, string> = {};
  for (const name of ["a1", "b1", "ab"] as const) {
    user[name] = await newUser(name);
    const memberId = (await prisma.orgMember.create({ data: { orgId, userId: user[name], role: "MEMBER" } })).id;
    projectMemberId[name] = (await prisma.projectMember.create({ data: { projectId: P, orgMemberId: memberId, role: "MEMBER" } })).id;
  }

  team.A = (await prisma.team.create({ data: { orgId, projectId: P, name: "Alpha" } })).id;
  team.B = (await prisma.team.create({ data: { orgId, projectId: P, name: "Bravo" } })).id;
  team.C = (await prisma.team.create({ data: { orgId, projectId: P, name: "Charlie" } })).id; // no members
  team.X = (await prisma.team.create({ data: { orgId, projectId: Q, name: "X-ray" } })).id;
  for (const [t, who] of [[team.A, "a1"], [team.A, "ab"], [team.B, "b1"], [team.B, "ab"]] as const) {
    await prisma.teamMember.create({ data: { teamId: t, projectMemberId: projectMemberId[who] } });
  }

  const day = 86_400_000;
  const sprintData = (number: number, status: "ACTIVE" | "COMPLETED", startsIn: number) => ({
    orgId, projectId: P, number, name: `Sprint ${number}`, status,
    startDate: new Date(Date.now() + startsIn * day), endDate: new Date(Date.now() + (startsIn + 14) * day),
  });
  sprint.H = (await prisma.interval.create({ data: sprintData(1, "COMPLETED", -42) })).id;
  sprint.R = (await prisma.interval.create({ data: sprintData(2, "COMPLETED", -28) })).id;
  sprint.S = (await prisma.interval.create({ data: sprintData(3, "ACTIVE", -7) })).id;

  const typeP = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  async function make(
    name: string,
    projectId: string,
    data: { teamId?: string; assigneeId?: string; intervalId: string; storyPoints: number; completedAt?: Date },
  ) {
    const row = await createFixtureWorkItem({ orgId, projectId, workItemTypeId: typeP, createdById: ownerId, title: name, columnKey: "todo" });
    await prisma.workItem.update({ where: { id: row.id }, data });
    item[name] = row.id;
  }
  const S = sprint.S;
  await make("i1", P, { teamId: team.A, assigneeId: user.b1, intervalId: S, storyPoints: 1 });
  await make("i2", P, { teamId: team.A, intervalId: S, storyPoints: 2 });
  await make("i3", P, { assigneeId: user.a1, intervalId: S, storyPoints: 4 });
  await make("i4", P, { assigneeId: user.ab, intervalId: S, storyPoints: 8 });
  await make("i5", P, { intervalId: S, storyPoints: 16 });
  await make("i6", P, { teamId: team.B, assigneeId: user.a1, intervalId: S, storyPoints: 32 });
  // Another project's item pointing at this sprint, written directly.
  await make("i7", Q, { assigneeId: user.a1, intervalId: S, storyPoints: 64 });
  // An item in P naming Q's team, as rows written before COSMOS-204's check can.
  await make("i8", P, { teamId: team.X, assigneeId: user.a1, intervalId: S, storyPoints: 128 });
  await make("i9", P, { teamId: team.C, intervalId: S, storyPoints: 256 });

  // History for the velocity suggestions: completed work in sprint H.
  const done = new Date(Date.now() - 30 * day);
  for (const [who, points] of [["a1", 5], ["b1", 7], ["ab", 9]] as const) {
    await make(`h-${who}`, P, { assigneeId: user[who], intervalId: sprint.H, storyPoints: points, completedAt: done });
  }
  // a1's work on team B still counts toward a1's velocity under team A:
  // suggestions are per person, never filtered by the item's team.
  await make("h-a1-b", P, { teamId: team.B, assigneeId: user.a1, intervalId: sprint.H, storyPoints: 3, completedAt: done });
  await prisma.interval.update({ where: { id: sprint.R }, data: { report: { carriedItemIds: [item.i1, item.i3, item.i6, item.i7] } } });

  for (const who of ["a1", "b1", "ab"] as const) {
    await prisma.intervalCapacity.create({ data: { intervalId: S, userId: user[who], capacity: 10 } });
  }
  boardId = (await prisma.board.create({ data: { orgId, projectId: P, name: "Review", type: "SPRINT_REVIEW" } })).id;
  owner = await memberToolCtx(orgId, ownerId);
}, 120_000);

afterAll(async () => {
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

describe("the fixture", () => {
  it("put another project's item in this sprint and in R's carried list", async () => {
    // Without these, "i7 never appears" would prove nothing.
    const i7 = await prisma.workItem.findUniqueOrThrow({ where: { id: item.i7 } });
    expect([i7.projectId, i7.intervalId]).toEqual([Q, sprint.S]);
    const r = await prisma.interval.findUniqueOrThrow({ where: { id: sprint.R } });
    expect((r.report as { carriedItemIds: string[] }).carriedItemIds).toContain(item.i7);
  });
});

describe("Review, sprint S", () => {
  // The set is read from the live carried list (every item is TODO); the
  // metrics come from the sprint read alone, so both are asserted.
  const cases: [string, () => string | null, string[], number, number][] = [
    ["team A: its own items plus team-less work of its people", () => team.A, ["i1", "i2", "i3", "i4"], 4, 15],
    ["team B", () => team.B, ["i4", "i6"], 2, 40],
    ["team C, with no members: the items naming it", () => team.C, ["i9"], 1, 256],
    ["All teams: this project's items only", () => null, ["i1", "i2", "i3", "i4", "i5", "i6", "i8", "i9"], 8, 447],
    ["an unknown team: nothing", () => randomUUID(), [], 0, 0],
    ["another project's team: nothing, though i8 names it", () => team.X, [], 0, 0],
  ];
  it.each(cases)("%s", async (_label, teamId, expected, count, points) => {
    const body = await review(sprint.S, teamId());
    expect(body.carried.kind).toBe("live");
    expect(body.shipped).toEqual([]);
    expect(names(body.carried.items)).toEqual(expected);
    expect([body.metrics.totalItems, body.metrics.totalPoints]).toEqual([count, points]);
  });
});

describe("Review, completed sprint R: the recorded carried items", () => {
  const cases: [string, () => string | null, string[]][] = [
    ["team A: its own item plus team-less work of its people", () => team.A, ["i1", "i3"]],
    ["team B", () => team.B, ["i6"]],
    ["All teams: never another project's item", () => null, ["i1", "i3", "i6"]],
  ];
  it.each(cases)("%s", async (_label, teamId, expected) => {
    const body = await review(sprint.R, teamId());
    expect(body.carried.kind).toBe("recorded");
    expect(names(body.carried.items)).toEqual(expected);
  });
});

describe("Planning, sprint S", () => {
  const cases: [string, () => string | null, number, number, (keyof typeof user)[]][] = [
    ["team A", () => team.A, 4, 15, ["a1", "ab"]],
    ["team B", () => team.B, 2, 40, ["b1", "ab"]],
    ["team C, with no members", () => team.C, 1, 256, []],
    ["All teams", () => null, 8, 447, ["a1", "b1", "ab"]],
    ["an unknown team", () => randomUUID(), 0, 0, []],
    ["another project's team", () => team.X, 0, 0, []],
  ];
  it.each(cases)("%s", async (_label, teamId, count, total, who) => {
    const members = who.map((w) => user[w]).sort();
    const body = await planning(teamId());
    expect(body.unit).toBe("points");
    expect([body.committed.itemCount, body.committed.total]).toEqual([count, total]);
    // Capacity and suggestions stay the team's current members.
    expect(Object.keys(body.current).sort()).toEqual(members);
    expect(Object.keys(body.suggestions).sort()).toEqual(members);
  });

  it("keeps capacity and suggestions per person", async () => {
    const a = await planning(team.A);
    const all = await planning(null);
    expect(a.current[user.a1]).toBe(all.current[user.a1]);
    expect(a.suggestions[user.a1]).toBe(all.suggestions[user.a1]);
    expect(a.suggestions[user.a1]).toBeGreaterThan(0);
  });
});

// USMCPO-66: a non-UUID id reached a uuid column and came back as a 500.
describe("a malformed team id", () => {
  it("is a 400 on Review", async () => {
    const r = await asOwner(ceremonyRoute, { projectId: P, intervalId: sprint.S }, `?boardId=${boardId}&teamId=not-a-uuid`);
    expect([r.status, r.body.code]).toEqual([400, "invalid_request"]);
  });

  it("is a 400 on Planning", async () => {
    const r = await asOwner(planningRoute, { projectId: P, intervalId: sprint.S }, "?teamId=not-a-uuid");
    expect([r.status, r.body.code]).toEqual([400, "invalid_request"]);
  });
});
