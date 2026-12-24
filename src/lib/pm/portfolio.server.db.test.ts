// @vitest-environment node
//
// USMCPO-60: the Portfolio page's Projects and People loaders against a real
// database. Names only projects the viewer may name (the staffing screen's
// rule); counts by each project's own statuses; sprint facts only with
// SPRINT_READ and only from the sprint's own project.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import type { AbacRule } from "@/lib/abac/engine";
import { Permission, type PermissionKey } from "@/lib/rbac/permissions";
import { loadAllocationTotals } from "./allocation-totals.server";
import { loadPortfolioPeople, loadProjectCards, portfolioScope, type PortfolioCard } from "./portfolio.server";

const stamp = Math.random().toString(36).slice(2, 8);
const K = stamp.slice(0, 4).toUpperCase().replace(/[^A-Z]/g, "X");
const NOW = new Date("2026-03-05T12:00:00.000Z");
const PAST = new Date("2026-02-01T00:00:00.000Z");

let orgId = "", viewer = "", typeId = "", creator = "";
// USMCPO-93: a second org. `org2` is a normal org the viewer is also in, with
// the same project keys and team names; its hand-made rows below point at org
// 1's projects, which the schema allows (separate orgId and projectId keys).
let org2 = "", org2Proj = "", foreignTeam = "", org2Team = "";
const users: string[] = [];
const om: Record<string, string> = {};
const proj: Record<string, string> = {};
const key: Record<string, string> = {};
const team: Record<string, string> = {};
let ticket = 0;

const READ = Permission.ORG_READ | Permission.PROJECT_READ | Permission.ANALYTICS_READ | Permission.SPRINT_READ;
const denyOn = (action: PermissionKey, projectId: string): AbacRule => ({
  effect: "deny", actions: [action], conditions: [{ attr: "projectId", op: "eq", value: projectId }],
});
const viewerCtx = (extra: AbacRule[] = []): AuthContext => ({
  userId: viewer, orgId, orgRole: "MEMBER", permissions: READ, basePermissions: READ,
  abacRules: [
    denyOn("SPRINT_READ", proj.S),
    denyOn("PROJECT_READ", proj.PRD),
    denyOn("ANALYTICS_READ", proj.AND),
    ...extra,
  ],
});

async function person(name: string) {
  const u = (await prisma.user.create({ data: { email: `${name}-${stamp}@portfolio.test`, displayName: `${name} ${stamp}` } })).id;
  users.push(u);
  return (await prisma.orgMember.create({ data: { orgId, userId: u, role: "MEMBER", permissions: "0" } })).id;
}
const on = (p: string, orgMemberId: string, allocationPercent: number | null) =>
  prisma.projectMember.create({ data: { projectId: proj[p], orgMemberId, allocationPercent } }).then((r) => r.id);
const status = (p: string, k: string, category: "TODO" | "IN_PROGRESS" | "DONE" | "CANCELLED", archived = false) =>
  prisma.workflowStatus.create({
    data: { orgId, projectId: proj[p], key: k, name: k, category, archivedAt: archived ? PAST : null },
  });
const item = (
  p: string,
  columnKey: string,
  extra: { dueDate?: Date; completedAt?: Date; intervalId?: string; storyPoints?: number; archivedAt?: Date } = {},
) =>
  prisma.workItem.create({
    data: {
      orgId, projectId: proj[p], workItemTypeId: typeId, createdById: creator,
      title: `item ${++ticket}`, columnKey, ticketNumber: ticket, ...extra,
    },
  });
const interval = (
  p: string,
  number: number,
  name: string,
  extra: { kind?: "SPRINT" | "PROGRAM_INCREMENT"; status?: "ACTIVE" | "PLANNED"; parentId?: string } = {},
) =>
  prisma.interval
    .create({
      data: {
        orgId, projectId: proj[p], number, name: `${name} ${stamp}`,
        intervalKind: extra.kind ?? "SPRINT", status: extra.status ?? "ACTIVE", parentId: extra.parentId,
        startDate: new Date("2026-03-02T00:00:00.000Z"), endDate: new Date("2026-03-15T00:00:00.000Z"),
      },
    })
    .then((r) => r.id);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `pf ${stamp}`, slug: `pf-${stamp}` } })).id;
  const vu = (await prisma.user.create({ data: { email: `viewer-${stamp}@portfolio.test`, displayName: "Viewer" } })).id;
  users.push(vu);
  viewer = vu;
  creator = vu;
  await prisma.orgMember.create({ data: { orgId, userId: vu, role: "MEMBER", permissions: "0" } });
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;

  const project = async (k: string, extra: Record<string, unknown> = {}) => {
    key[k] = `${k}${K}`;
    proj[k] = (await prisma.project.create({ data: { orgId, name: `Proj ${k} ${stamp}`, key: key[k], ...extra } })).id;
  };
  await project("A");
  await project("B");
  await project("H", { teamScopedAccess: true }); // hidden: viewer not a member
  await project("S"); // SPRINT_READ denied by a rule
  await project("PRD"); // PROJECT_READ denied by a rule
  await project("AND"); // ANALYTICS_READ denied by a rule
  await project("AR", { archived: true });
  await project("RA"); // staffing regression, PROJECT_READ denied in one test
  await project("RB");

  // ── Statuses: the same key `qa` is DONE on A and IN_PROGRESS on B ──
  for (const [k, c] of [["todo", "TODO"], ["qa", "DONE"], ["doing", "IN_PROGRESS"], ["Completed", "TODO"], ["cancelled", "CANCELLED"]] as const)
    await status("A", k, c);
  await status("A", "released_to_customer", "DONE", true);
  await status("A", "withdrawn", "CANCELLED", true);
  for (const [k, c] of [["todo", "TODO"], ["qa", "IN_PROGRESS"], ["done", "DONE"]] as const) await status("B", k, c);
  for (const p of ["H", "S", "PRD", "AND", "AR", "RA", "RB"]) await status(p, "todo", "TODO");

  // ── Intervals ──
  const pi1 = await interval("A", 1, "PI one", { kind: "PROGRAM_INCREMENT" });
  await interval("A", 2, "PI two", { kind: "PROGRAM_INCREMENT" });
  const sa = await interval("A", 3, "Sprint A", { parentId: pi1 });
  await interval("A", 4, "Planned A", { status: "PLANNED" });
  const sb = await interval("B", 1, "Sprint B");
  await interval("S", 1, "Sprint S");

  // ── Items on A ──
  await item("A", "todo", { completedAt: PAST, dueDate: PAST }); // reopened: open AND overdue
  await item("A", "qa", { intervalId: sa, storyPoints: 5 }); // DONE lane, no completedAt: done
  await item("A", "qa", { intervalId: sa, dueDate: PAST }); // done, so not overdue
  await item("A", "cancelled", { completedAt: PAST }); // cancelled only
  await item("A", "released_to_customer"); // archived DONE status: done
  await item("A", "withdrawn", { dueDate: PAST }); // archived CANCELLED status: neither open nor overdue
  await item("A", "doing", { intervalId: sa, storyPoints: 8 }); // open, in progress
  await item("A", "todo", { intervalId: sa }); // open, unestimated
  await item("A", "Completed"); // TODO-category lane named Completed: done
  await item("A", "todo", { intervalId: sa, storyPoints: 3, archivedAt: PAST }); // archived: nowhere
  // Items of other projects pointing at A's sprint: never A's.
  await item("H", "todo", { intervalId: sa, storyPoints: 21 });
  await item("B", "todo", { intervalId: sa, storyPoints: 13 }); // B's work, on B's card
  // ── Items on B ──
  await item("B", "qa", { intervalId: sb, dueDate: PAST }); // IN_PROGRESS on B: open, overdue
  await item("B", "done", { intervalId: sb });
  await item("S", "todo");

  // ── People ──
  om.P = await person("P");
  const pA = await on("A", om.P, 60);
  await on("B", om.P, 50);
  await on("AR", om.P, 30); // archived project: not counted
  om.Q = await person("Q");
  await on("A", om.Q, 60);
  const qB = await on("B", om.Q, 40);
  om.R = await person("R");
  await on("A", om.R, null);
  await on("B", om.R, 0);
  om.X = await person("X");
  await on("H", om.X, 70); // only on a hidden project: not listed
  om.Z = await person("Z");
  await on("B", om.Z, 20);
  await on("H", om.Z, 0); // hidden 0%
  om.W = await person("W");
  await on("B", om.W, null);
  await on("H", om.W, null); // hidden empty
  om.V = await person("V");
  await on("B", om.V, 10);
  await on("PRD", om.V, 20);
  await on("AND", om.V, 30);
  om.Gone = await person("Gone");
  await on("A", om.Gone, 50);
  await prisma.orgMember.update({ where: { id: om.Gone }, data: { removedAt: new Date() } });

  // Two teams named Engineering, one per project, plus hand-made rows that cross projects.
  team.A = (await prisma.team.create({ data: { orgId, projectId: proj.A, name: "Engineering" } })).id;
  team.B = (await prisma.team.create({ data: { orgId, projectId: proj.B, name: "Engineering" } })).id;
  team.H = (await prisma.team.create({ data: { orgId, projectId: proj.H, name: `Hidden team ${stamp}` } })).id;
  await prisma.teamMember.create({ data: { teamId: team.A, projectMemberId: pA } });
  await prisma.teamMember.create({ data: { teamId: team.B, projectMemberId: pA } }); // B's team on an A row
  await prisma.teamMember.create({ data: { teamId: team.A, projectMemberId: qB } }); // A's team on a B row
  await prisma.teamMember.create({ data: { teamId: team.B, projectMemberId: qB } });

  // Staffing regression: P2 is on RA at 60% and RB at 20%, with a team on RA.
  om.P2 = await person("P2");
  const p2a = await on("RA", om.P2, 60);
  await on("RB", om.P2, 20);
  team.RA = (await prisma.team.create({ data: { orgId, projectId: proj.RA, name: "RA team" } })).id;
  await prisma.teamMember.create({ data: { teamId: team.RA, projectMemberId: p2a, allocationPercent: 40 } });

  // ── USMCPO-93: 0 points and the sort ──
  // ZP is created last but sorts between RB and S by name.
  await project("ZP");
  await prisma.project.update({ where: { id: proj.ZP }, data: { name: `Proj RC ${stamp}` } });
  await status("ZP", "todo", "TODO");
  const szp = await interval("ZP", 1, "Sprint ZP");
  await item("ZP", "todo", { intervalId: szp, storyPoints: 0 }); // estimated at 0: points 0 of 0, not "no estimates"

  // ── USMCPO-91: cancelled items stay out of the card's sprint ──
  // CX: one done item and one cancelled item, both with points. CA: a running
  // sprint whose only items are cancelled. The cancelled column has a custom
  // key, so only its CANCELLED category (not the seeded "cancelled" key) marks it.
  await project("CX");
  await project("CA");
  for (const p of ["CX", "CA"]) {
    await status(p, "done", "DONE");
    await status(p, "dropped", "CANCELLED");
  }
  const scx = await interval("CX", 1, "Sprint CX");
  await item("CX", "done", { intervalId: scx, storyPoints: 3 });
  await item("CX", "dropped", { intervalId: scx, storyPoints: 5 });
  const sca = await interval("CA", 1, "Sprint CA");
  await item("CA", "dropped", { intervalId: sca, storyPoints: 2 });
  await item("CA", "dropped", { intervalId: sca });

  // ── USMCPO-93: a second org ──
  org2 = (await prisma.organization.create({ data: { name: `pf2 ${stamp}`, slug: `pf2-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId: org2, userId: viewer, role: "MEMBER", permissions: "0" } });
  const type2 = (await prisma.workItemType.create({ data: { orgId: org2, key: `task-${stamp}`, name: "Task" } })).id;
  // A normal org-2 project with org 1's A key, a todo status, an overdue item and an Engineering team.
  org2Proj = (await prisma.project.create({ data: { orgId: org2, name: `Org2 A ${stamp}`, key: key.A } })).id;
  await prisma.workflowStatus.create({ data: { orgId: org2, projectId: org2Proj, key: "todo", name: "todo", category: "TODO" } });
  org2Team = (await prisma.team.create({ data: { orgId: org2, projectId: org2Proj, name: "Engineering" } })).id;
  const foreignItem = (projectId: string, columnKey: string, extra: { dueDate?: Date; intervalId?: string; storyPoints?: number } = {}) =>
    prisma.workItem.create({
      data: {
        orgId: org2, projectId, workItemTypeId: type2, createdById: creator,
        title: `foreign ${++ticket}`, columnKey, ticketNumber: ticket, ...extra,
      },
    });
  await foreignItem(org2Proj, "todo", { dueDate: PAST });
  // P (an org-1 person) on org 2's project at 40%: org 1's totals must not count it.
  await prisma.projectMember.create({ data: { projectId: org2Proj, orgMemberId: om.P, allocationPercent: 40 } });
  // Hand-made rows with org 2's orgId on org 1's project A:
  await foreignItem(proj.A, "todo", { dueDate: PAST }); // would add 1 open and 1 overdue to A
  await foreignItem(proj.A, "todo", { intervalId: sa, storyPoints: 34 }); // would join A's sprint
  const fPi = (
    await prisma.interval.create({
      data: {
        orgId: org2, projectId: proj.A, number: 8, name: `Foreign PI ${stamp}`, intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE",
        startDate: new Date("2026-03-02T00:00:00.000Z"), endDate: new Date("2026-03-15T00:00:00.000Z"),
      },
    })
  ).id;
  await prisma.interval.create({
    data: {
      orgId: org2, projectId: proj.A, number: 9, name: `Foreign sprint ${stamp}`, intervalKind: "SPRINT", status: "ACTIVE", parentId: fPi,
      startDate: new Date("2026-03-02T00:00:00.000Z"), endDate: new Date("2026-03-15T00:00:00.000Z"),
    },
  });
  foreignTeam = (await prisma.team.create({ data: { orgId: org2, projectId: proj.A, name: `Foreign team ${stamp}` } })).id;
  await prisma.teamMember.create({ data: { teamId: foreignTeam, projectMemberId: pA, allocationPercent: 25 } });
  // An org-2 status `zz` on org 1's project ZZ, and an org-1 item in column
  // `zz`: read without the org filter, that item flips from Open to In progress.
  await project("ZZ");
  await status("ZZ", "todo", "TODO");
  await prisma.workflowStatus.create({ data: { orgId: org2, projectId: proj.ZZ, key: "zz", name: "zz", category: "IN_PROGRESS" } });
  await item("ZZ", "zz");
});

afterAll(async () => {
  vi.restoreAllMocks();
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, org2] } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

async function cards(ctx = viewerCtx(), requestedKey: string | null = null): Promise<Map<string, PortfolioCard>> {
  const scope = await portfolioScope(ctx, requestedKey);
  const { people } = await loadPortfolioPeople(ctx, scope);
  const out = await loadProjectCards(ctx, scope, people, NOW);
  return new Map(out.map((c) => [c.key, c]));
}
async function peopleOf(ctx = viewerCtx(), requestedKey: string | null = null) {
  const scope = await portfolioScope(ctx, requestedKey);
  return loadPortfolioPeople(ctx, scope);
}

describe("portfolioScope", () => {
  it("names visible, readable, live projects only", async () => {
    const scope = await portfolioScope(viewerCtx(), null);
    const names = scope.nameable.map((p) => p.key);
    expect(names).toEqual(expect.arrayContaining([key.A, key.B, key.S, key.RA, key.RB]));
    for (const k of ["H", "PRD", "AND", "AR"]) expect(names).not.toContain(key[k]);
    expect(scope.sprintReadable.has(proj.A)).toBe(true);
    expect(scope.sprintReadable.has(proj.S)).toBe(false);
  });

  it("?project= narrows only to a nameable project", async () => {
    expect((await portfolioScope(viewerCtx(), key.A)).scopeIds).toEqual([proj.A]);
    const hidden = await portfolioScope(viewerCtx(), key.H);
    expect(hidden.selected).toBeNull();
    expect(hidden.scopeIds.length).toBeGreaterThan(1);
  });
});

describe("Projects view: counts", () => {
  it("each project's own statuses decide; archived statuses count; archived items don't", async () => {
    const a = (await cards()).get(key.A)!;
    // open: reopened todo, doing, todo = 3; done: qa, qa, released, Completed = 4;
    // cancelled: cancelled, withdrawn = 2; overdue: only the reopened todo.
    expect(a.counts).toEqual({ open: 3, inProgress: 1, done: 4, cancelled: 2, overdue: 1 });
  });

  it("`qa` is IN_PROGRESS on B, so B's past-due qa item is open and overdue; B counts its own item in A's sprint", async () => {
    const b = (await cards()).get(key.B)!;
    expect(b.counts).toEqual({ open: 2, inProgress: 1, done: 1, cancelled: 0, overdue: 1 });
  });

  it("no card for a hidden, denied or archived project", async () => {
    const all = await cards();
    for (const k of ["H", "PRD", "AND", "AR"]) expect(all.has(key[k])).toBe(false);
  });
});

describe("Projects view: PI and sprint", () => {
  it("the sprint's own PI, +1 more active PI, and only A's own live items in A's sprint", async () => {
    const a = (await cards()).get(key.A)!;
    expect(a.sprintAccess).toBe(true);
    expect(a.pi).toMatchObject({ name: `PI one ${stamp}`, moreActive: 1 });
    expect(a.sprint).toMatchObject({
      name: `Sprint A ${stamp}`,
      day: 4,
      days: 14,
      // qa (5 pts, done), qa (done), doing (8 pts), todo: not the archived
      // item, not H's 21 pts, not B's 13 pts.
      total: 4,
      done: 2,
      points: { done: 5, total: 13 },
      health: "on_track",
    });
  });

  it("a sprint with no estimates shows no points; a standalone sprint has no PI", async () => {
    const b = (await cards()).get(key.B)!;
    expect(b.pi).toBeNull();
    expect(b.sprint).toMatchObject({ name: `Sprint B ${stamp}`, total: 2, done: 1, points: null });
  });

  it("without SPRINT_READ: counts and load, but no PI or sprint data at all", async () => {
    const s = (await cards()).get(key.S)!;
    expect(s.sprintAccess).toBe(false);
    expect(s.pi).toBeNull();
    expect(s.sprint).toBeNull();
    expect(s.counts.open).toBe(1);
    expect(JSON.stringify(s)).not.toContain(`Sprint S ${stamp}`);
  });
});

describe("Projects view: cancelled items in the sprint (USMCPO-91)", () => {
  // Noon of day 11 of the 14-day sprint: 75% of the time gone.
  const DAY11 = new Date("2026-03-12T12:00:00.000Z");
  async function cardsAt(now: Date) {
    const ctx = viewerCtx();
    const scope = await portfolioScope(ctx, null);
    const { people } = await loadPortfolioPeople(ctx, scope);
    return new Map((await loadProjectCards(ctx, scope, people, now)).map((c) => [c.key, c]));
  }

  it("a cancelled item is out of the total, done count, points and health", async () => {
    const cx = (await cardsAt(DAY11)).get(key.CX)!;
    // With the cancelled item: 1 of 2 done (50%) < 75% → Behind. Without: 1 of 1.
    expect(cx.sprint).toMatchObject({ day: 11, days: 14, total: 1, done: 1, points: { done: 3, total: 3 }, health: "on_track" });
  });

  it("a running sprint whose items are all cancelled reads No items", async () => {
    const ca = (await cardsAt(DAY11)).get(key.CA)!;
    expect(ca.sprint).toMatchObject({ total: 0, done: 0, points: null, health: "empty" });
  });

  it("the project's own counts still count the cancelled items", async () => {
    const cx = (await cardsAt(DAY11)).get(key.CX)!;
    expect(cx.counts).toMatchObject({ done: 1, cancelled: 1 });
  });
});

describe("Projects view: load", () => {
  it("A: 3 people · 1.2 FTE, 1 not set, 1 over 100% (Q at exactly 100% is not over; R's 0% elsewhere doesn't set A)", async () => {
    const a = (await cards()).get(key.A)!;
    expect(a.load).toEqual({ people: 3, fte: 1.2, notSet: 1, over: 1 });
  });
});

describe("People view", () => {
  it("lists people on a project in scope, with hidden projects only as Other", async () => {
    const { people } = await peopleOf();
    const by = new Map(people.map((p) => [p.orgMemberId, p]));
    expect(by.has(om.X)).toBe(false); // only on a hidden project
    expect(by.has(om.Gone)).toBe(false); // removed from the org
    expect(by.get(om.P)).toMatchObject({ total: 110, other: 0 });
    expect(by.get(om.P)!.projects.map((p) => [p.key, p.percent])).toEqual([[key.A, 60], [key.B, 50]]);
    // Denied by a rule: in Other, not named.
    expect(by.get(om.V)).toMatchObject({ total: 60, other: 50 });
    expect(by.get(om.V)!.projects.map((p) => p.key)).toEqual([key.B]);
    // Hidden 0% and hidden empty reveal nothing.
    expect(by.get(om.Z)).toMatchObject({ total: 20, other: 0, anySet: true });
    expect(by.get(om.W)).toMatchObject({ total: 0, other: 0, anySet: false });
    expect(JSON.stringify(people)).not.toContain(`Proj H ${stamp}`);
    expect(JSON.stringify(people)).not.toContain(proj.H);
  });

  it("sorted by total, highest first", async () => {
    const { people } = await peopleOf();
    const totals = people.map((p) => p.total);
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
  });

  it("?project=A narrows the rows, but each bar still names every nameable project", async () => {
    const { people } = await peopleOf(viewerCtx(), key.A);
    expect(people.map((p) => p.orgMemberId).sort()).toEqual([om.P, om.Q, om.R].sort());
    expect(people.find((p) => p.orgMemberId === om.P)!.projects.map((p) => p.key)).toEqual([key.A, key.B]);
  });

  it("teams: only a membership's own project's teams; two Engineering teams are two options", async () => {
    const { people, teams } = await peopleOf();
    expect(people.find((p) => p.orgMemberId === om.P)!.teamIds).toEqual([team.A]);
    expect(people.find((p) => p.orgMemberId === om.Q)!.teamIds).toEqual([team.B]);
    const eng = teams.filter((t) => t.name === "Engineering");
    expect(eng.map((t) => t.projectKey).sort()).toEqual([key.A, key.B].sort());
    expect(JSON.stringify(teams)).not.toContain("Hidden team");
  });

  it("race: removed from A between the candidate read and the snapshot, still on hidden H, is not listed", async () => {
    const racer = await person("Racer");
    await on("H", racer, 40);
    const real = prisma.projectMember.findMany.bind(prisma.projectMember);
    const spy = vi.spyOn(prisma.projectMember, "findMany");
    // The candidate read (the one asking for distinct people) is answered as
    // if it ran while the racer was still on A. Every other read is real.
    let raced = 0;
    spy.mockImplementation(((args: Parameters<typeof real>[0]) => {
      const rows = real(args);
      if (!args?.distinct) return rows;
      raced += 1;
      return rows.then((r) => [...r, { orgMemberId: racer }]);
    }) as unknown as typeof real);
    try {
      const { people } = await peopleOf(viewerCtx(), key.A);
      expect(raced).toBe(1);
      expect(people.map((p) => p.orgMemberId)).not.toContain(racer);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("staffing regression: the loader refactor keeps THIS project named", () => {
  it("with PROJECT_READ denied on RA, staffing still names RA; Portfolio shows no RA card and puts it in Other", async () => {
    const ctx = viewerCtx([denyOn("PROJECT_READ", proj.RA)]);
    const t = (await loadAllocationTotals(ctx, proj.RA, [om.P2])).get(om.P2)!;
    expect(t.projectMemberId).not.toBeNull();
    expect(t.total).toBe(80);
    expect(t.projects.map((p) => [p.key, p.percent, p.isThisProject])).toEqual([
      [key.RA, 60, true],
      [key.RB, 20, false],
    ]);
    expect(t.teams).toEqual([{ teamId: team.RA, name: "RA team", percent: 40 }]);

    const all = await cards(ctx);
    expect(all.has(key.RA)).toBe(false);
    const row = (await peopleOf(ctx)).people.find((p) => p.orgMemberId === om.P2)!;
    expect(row).toMatchObject({ total: 80, other: 60 });
    expect(row.projects.map((p) => [p.key, p.percent])).toEqual([[key.RB, 20]]);
  });
});

describe("USMCPO-93: another org's rows never show", () => {
  const foreign = () => [org2Proj, foreignTeam, org2Team, `Org2 A ${stamp}`, `Foreign PI ${stamp}`, `Foreign sprint ${stamp}`, `Foreign team ${stamp}`, "foreign "];

  it("scope: only org 1's projects, though org 2 has a project with A's key", async () => {
    const scope = await portfolioScope(viewerCtx(), key.A);
    expect(scope.selected?.id).toBe(proj.A);
    const all = await portfolioScope(viewerCtx(), null);
    expect(all.nameable.map((p) => p.id)).not.toContain(org2Proj);
    const org1 = new Set(Object.values(proj));
    for (const p of all.nameable) expect(org1.has(p.id)).toBe(true);
  });

  it("A's counts ignore org 2's items on A (both count queries)", async () => {
    const a = (await cards()).get(key.A)!;
    expect(a.counts).toEqual({ open: 3, inProgress: 1, done: 4, cancelled: 2, overdue: 1 });
  });

  it("a status of org 2 on an org-1 project does not change how an org-1 item counts", async () => {
    const zz = (await cards()).get(key.ZZ)!;
    expect(zz.counts).toEqual({ open: 1, inProgress: 0, done: 0, cancelled: 0, overdue: 0 });
  });

  it("A's sprint and PI: org 2's higher-numbered sprint and PI on A, and its item in A's sprint, are ignored", async () => {
    const a = (await cards()).get(key.A)!;
    expect(a.sprint).toMatchObject({ name: `Sprint A ${stamp}`, total: 4, done: 2, points: { done: 5, total: 13 } });
    expect(a.pi).toMatchObject({ name: `PI one ${stamp}`, moreActive: 1 });
  });

  it("people and teams: org 2's team on A is not P's team, not a filter option, and not in staffing", async () => {
    const { people, teams } = await peopleOf();
    expect(people.find((p) => p.orgMemberId === om.P)!.teamIds).toEqual([team.A]);
    expect(teams.map((t) => t.teamId)).not.toContain(foreignTeam);
    expect(teams.map((t) => t.teamId)).not.toContain(org2Team);
    const t = (await loadAllocationTotals(viewerCtx(), proj.A, [om.P])).get(om.P)!;
    expect(t.teams).toEqual([{ teamId: team.A, name: "Engineering", percent: null }]);
    expect(t.teamSum).toBe(0);
  });

  it("an org-1 person's membership in an org-2 project counts nowhere: not in People, not in staffing", async () => {
    const p = (await peopleOf()).people.find((x) => x.orgMemberId === om.P)!;
    expect(p).toMatchObject({ total: 110, other: 0 });
    const t = (await loadAllocationTotals(viewerCtx(), proj.A, [om.P])).get(om.P)!;
    expect(t).toMatchObject({ total: 110, other: 0 });
    expect(t.projects.map((x) => x.projectId)).not.toContain(org2Proj);
  });

  it("nothing of org 2 anywhere in the page's data", async () => {
    const scope = await portfolioScope(viewerCtx(), null);
    const { people, teams } = await loadPortfolioPeople(viewerCtx(), scope);
    const cardList = await loadProjectCards(viewerCtx(), scope, people, NOW);
    const blob = JSON.stringify({ scope: scope.nameable, people, teams, cardList });
    for (const f of foreign()) expect(blob).not.toContain(f);
  });
});

describe("USMCPO-93: planned tests that were missing", () => {
  it("a 0-point item counts as estimated: points 0 of 0, not null", async () => {
    const zp = (await cards()).get(key.ZP)!;
    expect(zp.sprint).toMatchObject({ total: 1, done: 0, points: { done: 0, total: 0 } });
  });

  it("cards come back sorted by name, whatever order the projects were made in", async () => {
    const list = [...(await cards()).values()];
    const byName = [...list].sort((a, b) => a.name.localeCompare(b.name));
    expect(list.map((c) => c.key)).toEqual(byName.map((c) => c.key));
    // The fixture really is out of order: S was made before RB and ZP, yet comes after them by name.
    const at = (k: string) => list.findIndex((c) => c.key === key[k]);
    expect(at("S")).toBeGreaterThan(at("RB"));
    expect(at("S")).toBeGreaterThan(at("ZP"));
  });

  it("?project= narrows the cards to exactly that project", async () => {
    const only = await cards(viewerCtx(), key.A);
    expect([...only.keys()]).toEqual([key.A]);
  });
});
