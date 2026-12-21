// @vitest-environment node
//
// USMCPO-59 through the real routes, against a real database:
//  - GET  …/staffing/allocation            (staffing screen totals)
//  - GET  …/members/allocation-preview      (Members "Add" row warning)
//  - PATCH …/staffing/[memberId] teamAllocations
//  - PUT  …/members allocationPercent (+ `created`)
// Each refusal sits beside a positive control.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import type { AbacRule } from "@/lib/abac/engine";
import { Permission, type PermissionKey } from "@/lib/rbac/permissions";
import { scopeMask } from "@/lib/auth/api-key";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { GET as getAllocation } from "./route";
import { GET as getPreview } from "../../members/allocation-preview/route";
import { PATCH as patchStaff } from "../[memberId]/route";
import { PUT as putMember, DELETE as deleteMember } from "../../members/route";
import { GET as listAudit } from "@/app/api/v1/orgs/[orgId]/audit-logs/route";
import { GET as exportAudit } from "@/app/api/v1/orgs/[orgId]/audit-logs/export/route";

const stamp = Math.random().toString(36).slice(2, 8);
const K = stamp.slice(0, 4).toUpperCase().replace(/[^A-Z]/g, "X");

let orgId = "";
const users: string[] = [];
let admin = "", viewer = "", manager = "", plain = "", auditor = "";
let pid = "", pOther = "", pArchived = "", pHidden = "";
const om: Record<string, string> = {};
const pm: Record<string, string> = {};
let t1 = "", t2 = "", tOther = "";

const READ = Permission.ORG_READ | Permission.PROJECT_READ;
const ALL = READ | Permission.ANALYTICS_READ | Permission.PROJECT_UPDATE | Permission.PROJECT_MANAGE | Permission.AUDIT_LOG_READ;
const ctxOf = (userId: string, permissions: bigint, orgRole: AuthContext["orgRole"] = "MEMBER", abacRules: AbacRule[] = []): AuthContext => ({
  userId, orgId, orgRole, permissions, basePermissions: permissions, abacRules,
});
const denyOn = (action: PermissionKey, projectId: string): AbacRule => ({
  effect: "deny", actions: [action], conditions: [{ attr: "projectId", op: "eq", value: projectId }],
});
const adminCtx = () => ctxOf(admin, ALL, "ADMIN");
const keyCtx = (): AuthContext => ({
  userId: admin, orgId, orgRole: "OWNER", abacRules: [],
  permissions: scopeMask(["read", "items:write"]), basePermissions: scopeMask(["read", "items:write"]),
  isApiKey: true, scopes: ["read", "items:write"],
});

const req = (url: string, init?: { method?: string; body?: unknown }) =>
  new NextRequest(`http://localhost${url}`, {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined && { body: JSON.stringify(init.body), headers: { "Content-Type": "application/json" } }),
  });

async function allocation(ctx: AuthContext, projectId = pid) {
  h.ctx = ctx;
  const res = await getAllocation(req("/x"), { params: Promise.resolve({ orgId, projectId }) });
  return { status: res.status, body: await res.json(), res };
}
async function preview(ctx: AuthContext, orgMemberId: string, projectId = pid) {
  h.ctx = ctx;
  const res = await getPreview(req(`/x?orgMemberId=${orgMemberId}`), { params: Promise.resolve({ orgId, projectId }) });
  return { status: res.status, body: await res.json(), res };
}
async function patch(ctx: AuthContext, memberId: string, body: unknown) {
  h.ctx = ctx;
  const res = await patchStaff(req("/x", { method: "PATCH", body }), { params: Promise.resolve({ orgId, projectId: pid, memberId }) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function put(ctx: AuthContext, body: unknown, projectId = pid) {
  h.ctx = ctx;
  const res = await putMember(req("/x", { method: "PUT", body }), { params: Promise.resolve({ orgId, projectId }) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function del(ctx: AuthContext, body: unknown, projectId = pid) {
  h.ctx = ctx;
  const res = await deleteMember(req("/x", { method: "DELETE", body }), { params: Promise.resolve({ orgId, projectId }) });
  return { status: res.status };
}

async function person(name: string, role: "OWNER" | "ADMIN" | "MEMBER" = "MEMBER") {
  const u = (await prisma.user.create({ data: { email: `${name}-${stamp}@alloc-routes.test`, displayName: name } })).id;
  users.push(u);
  const o = (await prisma.orgMember.create({ data: { orgId, userId: u, role, permissions: "0" } })).id;
  return { u, o };
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `allocr ${stamp}`, slug: `allocr-${stamp}` } })).id;
  const project = (k: string, extra: Record<string, unknown> = {}) =>
    prisma.project.create({ data: { orgId, name: `Proj ${k}`, key: `${k}${K}`, ...extra } }).then((p) => p.id);
  pid = await project("A");
  pOther = await project("O");
  pArchived = await project("R", { archived: true });
  pHidden = await project("H", { teamScopedAccess: true });

  ({ u: admin } = await person("admin", "ADMIN"));
  let o: string;
  ({ u: viewer, o } = await person("viewer"));
  pm.viewer = (await prisma.projectMember.create({ data: { projectId: pid, orgMemberId: o } })).id;
  ({ u: manager, o } = await person("manager"));
  pm.manager = (await prisma.projectMember.create({ data: { projectId: pid, orgMemberId: o, role: "MANAGER" } })).id;
  await prisma.projectMember.create({ data: { projectId: pArchived, orgMemberId: o, role: "MANAGER" } });
  ({ u: plain } = await person("plain"));
  ({ u: auditor } = await person("auditor"));

  // P: 60% here, 50% on a hidden project.
  ({ o } = await person("P"));
  om.P = o;
  pm.P = (await prisma.projectMember.create({ data: { projectId: pid, orgMemberId: o, allocationPercent: 60 } })).id;
  await prisma.projectMember.create({ data: { projectId: pHidden, orgMemberId: o, allocationPercent: 50 } });
  // Q: 80% elsewhere, not on A.
  ({ o } = await person("Q"));
  om.Q = o;
  pm.Q_other = (await prisma.projectMember.create({ data: { projectId: pOther, orgMemberId: o, allocationPercent: 80 } })).id;
  // On the archived project's roster.
  ({ o } = await person("Arc"));
  om.Arc = o;
  await prisma.projectMember.create({ data: { projectId: pArchived, orgMemberId: o, allocationPercent: 10 } });
  // R: teams T1, T2 here; T-other of another project.
  ({ o } = await person("R"));
  om.R = o;
  pm.R = (await prisma.projectMember.create({ data: { projectId: pid, orgMemberId: o, allocationPercent: 50 } })).id;
  t1 = (await prisma.team.create({ data: { orgId, projectId: pid, name: "T1" } })).id;
  t2 = (await prisma.team.create({ data: { orgId, projectId: pid, name: "T2" } })).id;
  tOther = (await prisma.team.create({ data: { orgId, projectId: pOther, name: "TO" } })).id;
  await prisma.teamMember.create({ data: { teamId: t1, projectMemberId: pm.R } });
  // Someone new to add.
  ({ o } = await person("New"));
  om.New = o;
  ({ o } = await person("Race"));
  om.Race = o;
  ({ o } = await person("Flip"));
  om.Flip = o;
  ({ o } = await person("Empty"));
  om.Empty = o;
  ({ o } = await person("Gone"));
  om.Gone = o;
  await prisma.orgMember.update({ where: { id: o }, data: { removedAt: new Date() } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

// ─── GET staffing/allocation ────────────────────────────────────────────────

describe("GET staffing/allocation", () => {
  it("returns this project's current members with totals, hidden projects as Other, no-store", async () => {
    const r = await allocation(ctxOf(viewer, READ | Permission.ANALYTICS_READ));
    expect(r.status).toBe(200);
    expect(r.res.headers.get("cache-control")).toBe("private, no-store");
    const rows = r.body as { orgMemberId: string; total: number; other: number; projects: { name: string }[] }[];
    const ids = rows.map((x) => x.orgMemberId);
    expect(ids).toContain(om.P);
    expect(ids).not.toContain(om.Q); // not on this project
    const p = rows.find((x) => x.orgMemberId === om.P)!;
    expect(p.total).toBe(110);
    expect(p.other).toBe(50);
    expect(JSON.stringify(r.body)).not.toContain("Proj H");
  });

  it("refuses without ANALYTICS_READ (403), without PROJECT_READ (404), an archived project (404) and an API key", async () => {
    expect((await allocation(ctxOf(viewer, READ))).status).toBe(403);
    expect((await allocation(ctxOf(viewer, Permission.ORG_READ | Permission.ANALYTICS_READ))).status).toBe(404);
    expect((await allocation(adminCtx(), pArchived)).status).toBe(404);
    const k = await allocation(keyCtx());
    expect(k.status).toBe(403);
    expect(k.body.code).toBe("insufficient_scope");
    expect((await allocation(adminCtx())).status).toBe(200);
  });

  it("checks an upper-case path id against the stored id, so a project deny still denies", async () => {
    const deny = ctxOf(viewer, READ | Permission.ANALYTICS_READ, "MEMBER", [denyOn("ANALYTICS_READ", pid)]);
    expect((await allocation(deny, pid.toUpperCase())).status).toBe(403);
    expect((await allocation(ctxOf(viewer, READ | Permission.ANALYTICS_READ), pid.toUpperCase())).status).toBe(200);
  });
});

// ─── GET members/allocation-preview ─────────────────────────────────────────

describe("GET members/allocation-preview", () => {
  it("gives a roster manager the total only, even with ANALYTICS_READ denied", async () => {
    const mgr = ctxOf(manager, READ, "MEMBER", [denyOn("ANALYTICS_READ", pid)]);
    const r = await preview(mgr, om.Q);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ total: 80, anySet: true });
    expect(r.res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses a non-manager (403), an API key, a foreign or removed id (404), and someone already here (409)", async () => {
    expect((await preview(ctxOf(plain, ALL & ~Permission.PROJECT_MANAGE), om.Q)).status).toBe(403);
    expect((await preview(keyCtx(), om.Q)).body.code).toBe("insufficient_scope");
    expect((await preview(adminCtx(), "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await preview(adminCtx(), om.Gone)).status).toBe(404);
    expect((await preview(adminCtx(), om.P)).status).toBe(409);
    expect((await preview(adminCtx(), om.Q)).status).toBe(200);
  });

  it("an active person with no memberships reads 'not set'", async () => {
    expect((await preview(adminCtx(), om.Empty)).body).toEqual({ total: 0, anySet: false });
  });

  it("decides 409 from the loader's own read (a membership added just before it)", async () => {
    const { o } = await person("Late");
    expect((await preview(adminCtx(), o)).status).toBe(200);
    await prisma.projectMember.create({ data: { projectId: pid, orgMemberId: o } });
    expect((await preview(adminCtx(), o)).status).toBe(409);
  });

  it("404s on an archived project, even for someone already on its roster", async () => {
    const mgr = ctxOf(manager, READ);
    expect((await preview(mgr, om.Arc, pArchived)).status).toBe(404);
  });

  it("follows the roster gate: an org admin without PROJECT_MANAGE is refused; without only PROJECT_UPDATE is not", async () => {
    expect((await preview(ctxOf(admin, ALL & ~Permission.PROJECT_MANAGE, "ADMIN"), om.Q)).status).toBe(403);
    expect((await preview(ctxOf(admin, ALL & ~Permission.PROJECT_UPDATE, "ADMIN"), om.Q)).status).toBe(200);
  });
});

// ─── PATCH staffing/[memberId] teamAllocations ──────────────────────────────

describe("PATCH staffing teamAllocations", () => {
  it("saves a team % even above the project %, logs it by team name, response unchanged", async () => {
    const r = await patch(adminCtx(), pm.R, { teamAllocations: [{ teamId: t1, allocationPercent: 70 }] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ id: pm.R });
    const tm = await prisma.teamMember.findFirstOrThrow({ where: { teamId: t1, projectMemberId: pm.R } });
    expect(tm.allocationPercent).toBe(70);
    const act = await prisma.activity.findFirst({ where: { subjectType: "staff", subjectId: pm.R, field: 'Team "T1" %' } });
    expect(act?.newValue).toBe("70");
    // Clearing sends null.
    expect((await patch(adminCtx(), pm.R, { teamAllocations: [{ teamId: t1, allocationPercent: null }] })).status).toBe(200);
    expect((await prisma.teamMember.findFirstOrThrow({ where: { teamId: t1, projectMemberId: pm.R } })).allocationPercent).toBeNull();
  });

  it("refuses another project's team, a team the person isn't on, a repeated team, and 101 — changing nothing", async () => {
    expect((await patch(adminCtx(), pm.R, { teamAllocations: [{ teamId: tOther, allocationPercent: 10 }] })).status).toBe(400);
    expect((await patch(adminCtx(), pm.R, { teamAllocations: [{ teamId: t2, allocationPercent: 10 }] })).status).toBe(400);
    expect(
      (await patch(adminCtx(), pm.R, { teamAllocations: [{ teamId: t1, allocationPercent: 10 }, { teamId: t1, allocationPercent: 20 }] })).status,
    ).toBe(400);
    expect((await patch(adminCtx(), pm.R, { teamAllocations: [{ teamId: t1, allocationPercent: 101 }] })).status).toBe(400);
    expect((await prisma.teamMember.findFirstOrThrow({ where: { teamId: t1, projectMemberId: pm.R } })).allocationPercent).toBeNull();
  });

  it("keeps its gate: a plain member may not", async () => {
    expect((await patch(ctxOf(plain, READ | Permission.ANALYTICS_READ), pm.R, { teamAllocations: [{ teamId: t1, allocationPercent: 5 }] })).status).toBe(403);
  });
});

// ─── PUT members allocationPercent ──────────────────────────────────────────

describe("PUT members allocationPercent", () => {
  it("saves the % on create, says created, logs the value to Activity and not to the audit log", async () => {
    const r = await put(adminCtx(), { orgMemberId: om.New, role: "MEMBER", allocationPercent: 37 });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(["created", "id", "orgMemberId", "role"]);
    expect(r.body.created).toBe(true);
    const row = await prisma.projectMember.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(row.allocationPercent).toBe(37);
    const act = await prisma.activity.findFirst({ where: { subjectType: "staff", subjectId: row.id, field: "allocationPercent" } });
    expect(act?.newValue).toBe("37");

    // An audit reader outside the project sees that a % was set, never the number.
    const reader = ctxOf(auditor, Permission.ORG_READ | Permission.AUDIT_LOG_READ);
    h.ctx = reader;
    const list = await (await listAudit(req("/x?action=project_member.set&limit=100"), { params: Promise.resolve({ orgId }) })).json();
    const entry = list.data.find((e: { metadata: Record<string, string> }) => e.metadata.orgMemberId === om.New);
    expect(entry.metadata).toEqual({ orgMemberId: om.New, role: "MEMBER", allocationSet: "true" });
    h.ctx = reader;
    const csv = await (await exportAudit(req("/x?format=csv&action=project_member.set"), { params: Promise.resolve({ orgId }) })).text();
    // The export row for this add: its metadata carries the flag, not the number.
    const line = csv.split("\n").find((l) => l.includes(om.New))!;
    const meta = line.slice(line.indexOf("{"), line.lastIndexOf("}") + 1);
    // Compare the parsed object, not a substring: a random id can contain "37".
    expect(JSON.parse(meta.replace(/""/g, '"'))).toEqual({ orgMemberId: om.New, role: "MEMBER", allocationSet: "true" });
  });

  it("ignores the key on a role change and keeps the stored %", async () => {
    const r = await put(adminCtx(), { orgMemberId: om.P, role: "LEAD", allocationPercent: 5 });
    expect(r.body.created).toBe(false);
    expect((await prisma.projectMember.findUniqueOrThrow({ where: { id: pm.P } })).allocationPercent).toBe(60);
    expect((await prisma.projectMember.findUniqueOrThrow({ where: { id: pm.P } })).role).toBe("LEAD");
  });

  it("refuses 101", async () => {
    expect((await put(adminCtx(), { orgMemberId: om.Flip, role: "MEMBER", allocationPercent: 101 })).status).toBe(400);
  });

  it("two concurrent adds of one person: both succeed, exactly one created, only its % stored and logged", async () => {
    const [a, b] = await Promise.all([
      put(adminCtx(), { orgMemberId: om.Race, role: "MEMBER", allocationPercent: 11 }),
      put(adminCtx(), { orgMemberId: om.Race, role: "MEMBER", allocationPercent: 22 }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const created = [a, b].filter((x) => x.body.created);
    expect(created.length).toBe(1);
    const winner = created[0] === a ? 11 : 22;
    const row = await prisma.projectMember.findFirstOrThrow({ where: { projectId: pid, orgMemberId: om.Race } });
    expect(row.allocationPercent).toBe(winner);
    const acts = await prisma.activity.findMany({ where: { subjectType: "staff", subjectId: row.id, field: "allocationPercent" } });
    expect(acts.map((x) => x.newValue)).toEqual([String(winner)]);
  });

  it("an Add racing a Remove: whenever the row survives, created and the stored % agree", async () => {
    for (let i = 0; i < 6; i++) {
      await put(adminCtx(), { orgMemberId: om.Flip, role: "MEMBER" });
      const [, add] = await Promise.all([
        del(adminCtx(), { orgMemberId: om.Flip }),
        put(adminCtx(), { orgMemberId: om.Flip, role: "MEMBER", allocationPercent: 44 }),
      ]);
      expect(add.status).toBe(200);
      const row = await prisma.projectMember.findFirst({ where: { projectId: pid, orgMemberId: om.Flip } });
      if (add.body.created) {
        // Created after the remove: the row is there with the %.
        expect(row?.allocationPercent).toBe(44);
      } else if (row) {
        // Updated the old row, so its % (unset) is kept.
        expect(row.allocationPercent).toBeNull();
      }
    }
  });
});
