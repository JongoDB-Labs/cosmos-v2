// @vitest-environment node
//
// USMCPO-59: the cross-project allocation loader against a real database.
// Sums across the org's active projects; names only projects the viewer may
// read (visibility AND policy-aware PROJECT_READ AND ANALYTICS_READ); folds the
// rest into "Other"; reads teams of THIS project only.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import type { AbacRule } from "@/lib/abac/engine";
import { Permission, type PermissionKey } from "@/lib/rbac/permissions";
import * as readScope from "@/lib/work-items/query/scope";
import { loadAllocationTotals } from "./allocation-totals.server";

const stamp = Math.random().toString(36).slice(2, 8);
const K = stamp.slice(0, 4).toUpperCase().replace(/[^A-Z]/g, "X");

let orgId = "", org2 = "";
let viewer = "";
const users: string[] = [];
const om: Record<string, string> = {};
const proj: Record<string, string> = {};
let foreignOm = "";
let t1 = "", t2 = "", tB = "";

const READ = Permission.ORG_READ | Permission.PROJECT_READ | Permission.ANALYTICS_READ;
const denyOn = (action: PermissionKey, projectId: string): AbacRule => ({
  effect: "deny", actions: [action], conditions: [{ attr: "projectId", op: "eq", value: projectId }],
});
const viewerCtx = (): AuthContext => ({
  userId: viewer, orgId, orgRole: "MEMBER", permissions: READ, basePermissions: READ,
  abacRules: [denyOn("ANALYTICS_READ", proj.F), denyOn("PROJECT_READ", proj.G)],
});

async function person(name: string, org = orgId) {
  const u = (await prisma.user.create({ data: { email: `${name}-${stamp}@alloc.test`, displayName: name } })).id;
  users.push(u);
  return (await prisma.orgMember.create({ data: { orgId: org, userId: u, role: "MEMBER", permissions: "0" } })).id;
}
const on = (projectId: string, orgMemberId: string, allocationPercent: number | null) =>
  prisma.projectMember.create({ data: { projectId, orgMemberId, allocationPercent } }).then((r) => r.id);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `alloc ${stamp}`, slug: `alloc-${stamp}` } })).id;
  org2 = (await prisma.organization.create({ data: { name: `alloc2 ${stamp}`, slug: `alloc2-${stamp}` } })).id;
  const vu = (await prisma.user.create({ data: { email: `viewer-${stamp}@alloc.test`, displayName: "Viewer" } })).id;
  users.push(vu);
  viewer = vu;
  const viewerOm = (await prisma.orgMember.create({ data: { orgId, userId: vu, role: "MEMBER", permissions: "0" } })).id;

  const project = async (k: string, extra: Record<string, unknown> = {}) =>
    (proj[k] = (await prisma.project.create({ data: { orgId, name: `Proj ${k}`, key: `${k}${K}`, ...extra } })).id);
  await project("A");
  await project("B", { teamScopedAccess: true }); // hidden: viewer not a member
  await project("C");
  await project("D");
  await project("E", { archived: true });
  await project("F"); // ANALYTICS_READ denied by policy
  await project("G"); // PROJECT_READ denied by policy
  await project("H", { teamScopedAccess: true }); // hidden
  await on(proj.A, viewerOm, null);

  om.P = await person("P");
  await on(proj.A, om.P, 60);
  await on(proj.B, om.P, 50);
  await on(proj.D, om.P, 20);
  await on(proj.E, om.P, 30);
  await on(proj.H, om.P, null);

  om.Q = await person("Q");
  await on(proj.C, om.Q, 80);

  om.Z = await person("Z");
  await on(proj.A, om.Z, 0);

  om.N = await person("N");
  await on(proj.E, om.N, 40); // archived only

  om.W = await person("W");
  await on(proj.A, om.W, 10);
  await on(proj.F, om.W, 10);
  await on(proj.G, om.W, 15);

  om.Y = await person("Y");
  await on(proj.A, om.Y, null);
  await on(proj.B, om.Y, 0); // hidden 0%

  om.R = await person("R");
  const rA = await on(proj.A, om.R, 50);
  const rB = await on(proj.B, om.R, null);
  t1 = (await prisma.team.create({ data: { orgId, projectId: proj.A, name: "T1" } })).id;
  t2 = (await prisma.team.create({ data: { orgId, projectId: proj.A, name: "T2" } })).id;
  tB = (await prisma.team.create({ data: { orgId, projectId: proj.B, name: "Secret team" } })).id;
  await prisma.teamMember.create({ data: { teamId: t1, projectMemberId: rA, allocationPercent: 30 } });
  await prisma.teamMember.create({ data: { teamId: t2, projectMemberId: rA, allocationPercent: null } });
  // Hand-made rows that cross projects: never read.
  await prisma.teamMember.create({ data: { teamId: tB, projectMemberId: rA, allocationPercent: 99 } });
  await prisma.teamMember.create({ data: { teamId: t1, projectMemberId: rB, allocationPercent: 77 } });

  om.S = await person("S");
  await on(proj.A, om.S, 50);
  await prisma.orgMember.update({ where: { id: om.S }, data: { removedAt: new Date() } });

  foreignOm = await person("Foreign", org2);
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, org2] } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

const load = (ids: string[], opts?: { totalOnly?: boolean }) => loadAllocationTotals(viewerCtx(), proj.A, ids, opts);

describe("loadAllocationTotals", () => {
  it("sums active projects, names the readable ones, and puts hidden ones in Other", async () => {
    const t = (await load([om.P])).get(om.P)!;
    // A 60 + B 50 (hidden) + D 20; E archived and H empty are not counted.
    expect(t.total).toBe(130);
    expect(t.other).toBe(50);
    expect(t.anySet).toBe(true);
    expect(t.projects.map((p) => [p.name, p.percent, p.isThisProject])).toEqual([
      ["Proj A", 60, true],
      ["Proj D", 20, false],
    ]);
    expect(JSON.stringify(t)).not.toContain("Proj B");
    expect(JSON.stringify(t)).not.toContain("Proj H");
    expect(t.projectMemberId).not.toBeNull();
  });

  it("folds a project with a policy denial on ANALYTICS_READ or PROJECT_READ into Other", async () => {
    const t = (await load([om.W])).get(om.W)!;
    expect(t.other).toBe(25);
    expect(t.total).toBe(35);
    expect(t.projects.map((p) => p.name)).toEqual(["Proj A"]);
  });

  it("reads 'not set' for no membership or only archived ones, and 0% for an explicit 0", async () => {
    const m = await load([om.N, om.Z]);
    expect(m.get(om.N)).toMatchObject({ total: 0, anySet: false, projectMemberId: null, projects: [] });
    expect(m.get(om.Z)).toMatchObject({ total: 0, anySet: true });
  });

  it("a hidden project with an empty or 0% row reveals nothing", async () => {
    const t = (await load([om.Y])).get(om.Y)!;
    expect(t.anySet).toBe(false);
    expect(t.other).toBe(0);
  });

  it("drops removed and foreign people", async () => {
    const m = await load([om.S, foreignOm, om.Q]);
    expect(m.has(om.S)).toBe(false);
    expect(m.has(foreignOm)).toBe(false);
    expect(m.get(om.Q)).toMatchObject({ total: 80, projectMemberId: null });
  });

  it("reads teams of this project only, ignoring rows that cross projects", async () => {
    const t = (await load([om.R])).get(om.R)!;
    expect(t.teams).toEqual([
      { teamId: t1, name: "T1", percent: 30 },
      { teamId: t2, name: "T2", percent: null },
    ]);
    expect(t.teamSum).toBe(30);
    expect(JSON.stringify(t)).not.toContain("Secret team");
    // R's hidden B row is empty: no Other, no inflation from the crossed rows.
    expect(t.total).toBe(50);
  });

  it("normal mode asks the access check (the control for the next test)", async () => {
    const spy = vi.spyOn(readScope, "getReadableProjectIds");
    try {
      await load([om.Q]);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("total-only mode names nothing and asks no access question", async () => {
    const spy = vi.spyOn(readScope, "getReadableProjectIds");
    let m!: Awaited<ReturnType<typeof load>>;
    try {
      m = await load([om.Q, om.Y, om.P], { totalOnly: true });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(m.get(om.Q)).toMatchObject({ total: 80, anySet: true, projects: [] });
    expect(m.get(om.Y)!.anySet).toBe(false);
    expect(m.get(om.P)!.total).toBe(130);
  });
});
