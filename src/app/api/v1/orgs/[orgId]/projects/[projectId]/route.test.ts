// @vitest-environment node
//
// FR "Default view" (COSMOS-7): a manager/owner/admin sets the PROJECT-WIDE
// default view by PUTting `{ settings: { defaultTab } }`, which merges into
// Project.settings (persisted, shared). This test pins the write contract the
// UI depends on:
//   - the elevated-role GATE (org PROJECT_UPDATE OR project MANAGER), so a plain
//     member cannot change what everyone else lands on;
//   - the settings MERGE, so setting the default doesn't clobber other settings.
//
// The authz helpers (hasPermission / canManageProject) run FOR REAL against a
// crafted AuthContext + mocked prisma — that decision is the whole point.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Permission } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { OrgRole, ProjectRole } from "@prisma/client";

const { getAuthContext, prisma, logAudit, revalidateOrgProjects } = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  prisma: {
    organization: { findUnique: vi.fn() },
    project: { findFirst: vi.fn(), update: vi.fn() },
    orgMember: { findUnique: vi.fn() },
    projectMember: { findFirst: vi.fn() },
    $executeRaw: vi.fn(),
    // The batch form: the route hands over the two root calls' results.
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  logAudit: vi.fn(),
  revalidateOrgProjects: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/audit", () => ({ logAudit }));
vi.mock("@/lib/cache/queries", () => ({ revalidateOrgProjects }));
// The real canManageProject runs in every case; one case overrides it.
vi.mock("@/lib/rbac/scope", async (orig) => {
  const real = await orig<typeof import("@/lib/rbac/scope")>();
  return { ...real, canManageProject: vi.fn(real.canManageProject) };
});

import { PUT } from "./route";
import { projectRow } from "@/lib/openapi/testing/rows";
import { canManageProject } from "@/lib/rbac/scope";
import { scopeMask } from "@/lib/auth/api-key";
import { RolePermissions } from "@/lib/rbac/permissions";
import { Prisma } from "@prisma/client";

const ORG_ID = "11111111-1111-1111-1111-111111111111";
const PROJECT_ID = "22222222-2222-2222-2222-222222222222";
const ACTOR_ID = "33333333-3333-3333-3333-333333333333";
const ORG_MEMBER_ID = "44444444-4444-4444-4444-444444444444";
const BOARD_ID = "55555555-5555-5555-5555-555555555555";

function ctxWith(permissions: bigint): AuthContext {
  return {
    userId: ACTOR_ID,
    orgId: ORG_ID,
    orgRole: OrgRole.MEMBER,
    permissions,
    basePermissions: permissions,
    abacRules: [],
  };
}

function putRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/v1/orgs/o/projects/p", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ orgId: ORG_ID, projectId: PROJECT_ID });

beforeEach(() => {
  vi.clearAllMocks();
  prisma.organization.findUnique.mockResolvedValue({ id: ORG_ID, slug: "acme" });
  // Existing project already carries an unrelated setting — the merge must keep it.
  prisma.project.findFirst.mockResolvedValue({
    id: PROJECT_ID,
    orgId: ORG_ID,
    settings: { hiddenFeatureTabs: ["kpi"] },
  });
  prisma.project.update.mockResolvedValue(projectRow({ id: PROJECT_ID, orgId: ORG_ID }));
  // canManageProject resolves the actor's OrgMember, then looks for a MANAGER
  // ProjectMember row. Default: they are NOT a project manager.
  prisma.orgMember.findUnique.mockResolvedValue({ id: ORG_MEMBER_ID });
  prisma.projectMember.findFirst.mockResolvedValue(null);
  logAudit.mockResolvedValue(undefined);
  prisma.$executeRaw.mockResolvedValue(1);
});

/** The settings patch the route merged in SQL: the one value bound into the statement. */
function patchOf(): Record<string, unknown> {
  expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  const sql = prisma.$executeRaw.mock.calls[0][0] as Prisma.Sql;
  return JSON.parse(sql.values[0] as string);
}

/** The settings path ran: one batch transaction of two steps, with the explicit limits. */
function expectMergePath() {
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  const [ops, opts] = prisma.$transaction.mock.calls[0] as unknown as [unknown[], unknown];
  expect(ops).toHaveLength(2);
  expect(opts).toEqual({ maxWait: 10_000, timeout: 30_000 });
  expect(prisma.project.update).toHaveBeenCalledTimes(1);
  expect(prisma.project.update.mock.calls[0][0].data).not.toHaveProperty("settings");
}

function expectNoWrite() {
  expect(prisma.$executeRaw).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(prisma.project.update).not.toHaveBeenCalled();
}

describe("PUT /projects/[projectId] — set project-wide default view (COSMOS-7)", () => {
  it("a plain member (no PROJECT_UPDATE, not a manager) is forbidden and never writes", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_READ));

    const res = await PUT(putRequest({ settings: { defaultTab: `board:${BOARD_ID}` } }), {
      params,
    });

    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it("an org PROJECT_UPDATE holder sets the default, merged into existing settings", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));

    const res = await PUT(putRequest({ settings: { defaultTab: `board:${BOARD_ID}` } }), {
      params,
    });

    expect(res.status).toBe(200);
    expectMergePath();
    // Only the sent key goes in the patch; the database merges it into the
    // stored settings, so the existing key is kept (no clobber).
    expect(patchOf()).toEqual({ defaultTab: `board:${BOARD_ID}` });
    expect(prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: PROJECT_ID } }));
    expect(revalidateOrgProjects).toHaveBeenCalledWith(ORG_ID);
  });

  it("a project MANAGER without any org-wide grant may also set the default", async () => {
    getAuthContext.mockResolvedValue(ctxWith(0n));
    // This actor IS a MANAGER of this project.
    prisma.projectMember.findFirst.mockResolvedValue({ id: "pm-1" });

    const res = await PUT(putRequest({ settings: { defaultTab: "feature:okr" } }), { params });

    expect(res.status).toBe(200);
    expect(prisma.projectMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ projectId: PROJECT_ID, role: ProjectRole.MANAGER }),
      }),
    );
    expectMergePath();
    expect(patchOf()).toEqual({ defaultTab: "feature:okr" });
  });
});

describe("PUT teamScopedAccess — stricter than an ordinary settings edit", () => {
  it("403s a PROJECT_UPDATE holder who does not administer the project", async () => {
    // The general PUT gate admits PROJECT_UPDATE alone. This flag decides who
    // can SEE the project, so it must not ride that gate: turning it on could
    // hide a live project from everyone who is not a member.
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    prisma.organization.findUnique.mockResolvedValue({ id: ORG_ID, slug: "acme" });
    prisma.orgMember.findUnique.mockResolvedValue({ id: ORG_MEMBER_ID });
    prisma.projectMember.findFirst.mockResolvedValue(null); // not a MANAGER
    prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, orgId: ORG_ID, settings: {} });

    const res = await PUT(putRequest({ teamScopedAccess: true }), {
      params: Promise.resolve({ orgId: ORG_ID, projectId: PROJECT_ID }),
    });

    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it("allows a MANAGER of the project", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    prisma.organization.findUnique.mockResolvedValue({ id: ORG_ID, slug: "acme" });
    prisma.orgMember.findUnique.mockResolvedValue({ id: ORG_MEMBER_ID });
    prisma.projectMember.findFirst.mockResolvedValue({ id: "pm1", role: ProjectRole.MANAGER });
    prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, orgId: ORG_ID, settings: {} });
    prisma.project.update.mockResolvedValue(projectRow({ id: PROJECT_ID, orgId: ORG_ID, teamScopedAccess: true }));

    const res = await PUT(putRequest({ teamScopedAccess: true }), {
      params: Promise.resolve({ orgId: ORG_ID, projectId: PROJECT_ID }),
    });

    expect(res.status).toBe(200);
    expect(prisma.project.update).toHaveBeenCalled();
    // No settings in the body: the plain single update, no merge.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("PUT number — numbering an existing project", () => {
  /**
   * Answer `project.findFirst` by what it asks, not by call order: the gate's
   * visibility lookup, the project itself and the uniqueness check are all
   * `findFirst`, and a queue of answers would hand each to the wrong one.
   */
  function projectsWhere(holder: { id: string } | null, number: string | null = null) {
    prisma.project.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      "number" in where ? holder : { id: PROJECT_ID, orgId: ORG_ID, settings: {}, number, teamScopedAccess: false },
    );
  }
  const uniquenessCalls = () =>
    prisma.project.findFirst.mock.calls.filter((call) => "number" in (call[0] as { where: Record<string, unknown> }).where);

  it("sets the number when no other project holds it", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    projectsWhere(null);

    const res = await PUT(putRequest({ number: "26-014" }), { params });

    expect(res.status).toBe(200);
    expect(prisma.project.update.mock.calls[0][0].data.number).toBe("26-014");
    // The uniqueness check excludes the project being edited.
    expect(uniquenessCalls()).toHaveLength(1);
    expect(uniquenessCalls()[0][0].where).toMatchObject({
      orgId: ORG_ID,
      number: "26-014",
      id: { not: PROJECT_ID },
    });
  });

  it("409s when another project in the org holds it, and never writes", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    projectsWhere({ id: "someone-else" });

    const res = await PUT(putRequest({ number: "26-001" }), { params });

    expect(res.status).toBe(409);
    expect(uniquenessCalls()).toHaveLength(1);
    expectNoWrite();
  });

  it("null clears it", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    projectsWhere(null, "26-001");

    const res = await PUT(putRequest({ number: null }), { params });

    expect(res.status).toBe(200);
    expect(prisma.project.update.mock.calls[0][0].data.number).toBeNull();
  });
});

describe("PUT settings — merged in the database", () => {
  it("disabledBoardTypes alone takes the merge path, and wins over settings.disabledBoardTypes", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));

    const res = await PUT(
      putRequest({ settings: { disabledBoardTypes: ["GANTT"], a: 1 }, disabledBoardTypes: ["KANBAN"] }),
      { params },
    );

    expect(res.status).toBe(200);
    expectMergePath();
    expect(patchOf()).toEqual({ a: 1, disabledBoardTypes: ["KANBAN"] });
  });

  it("disabledBoardTypes with no settings still merges", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));

    const res = await PUT(putRequest({ disabledBoardTypes: ["KANBAN"] }), { params });

    expect(res.status).toBe(200);
    expectMergePath();
    expect(patchOf()).toEqual({ disabledBoardTypes: ["KANBAN"] });
  });

  it("drops an incoming legacy settings.status", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));

    const res = await PUT(putRequest({ settings: { status: "ACTIVE", a: 1 } }), { params });

    expect(res.status).toBe(200);
    expect(patchOf()).toEqual({ a: 1 });
  });

  it("a name-only PUT keeps the single update and never touches settings", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));

    const res = await PUT(putRequest({ name: "Renamed" }), { params });

    expect(res.status).toBe(200);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.project.update).toHaveBeenCalledTimes(1);
    expect(prisma.project.update.mock.calls[0][0].data).toEqual({ name: "Renamed" });
  });

  it("a save stuck on the database past its limit is a retryable 503, not audited", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        "Transaction API error: Unable to start a transaction in the given time.",
        { code: "P2028", clientVersion: "test" },
      ),
    );

    const res = await PUT(putRequest({ settings: { a: 1 } }), { params });

    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("server_busy");
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(logAudit).not.toHaveBeenCalled();
  });
});

describe("PUT settings.teamLayout — project manager or org admin only (USMCPO-58)", () => {
  const ADMIN_CTX: AuthContext = {
    ...ctxWith(RolePermissions.ADMIN),
    orgRole: OrgRole.ADMIN,
  };
  const managerOfProject = () => prisma.projectMember.findFirst.mockResolvedValue({ id: "pm-1" });
  const stored = (settings: unknown) =>
    prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, orgId: ORG_ID, settings });
  function apiKeyCtx(): AuthContext {
    const scopes = ["items:write"];
    return {
      ...ADMIN_CTX,
      isApiKey: true,
      scopes,
      permissions: scopeMask(scopes) & RolePermissions.ADMIN,
      ownerPermissions: RolePermissions.ADMIN,
    };
  }

  it("a plain member is refused by the ordinary gate", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_READ));
    const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it.each([true, "yes"])("an org-wide PROJECT_UPDATE holder who is not a manager gets 403 (%j)", async (v) => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    const res = await PUT(putRequest({ settings: { teamLayout: v } }), { params });
    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it("a project MANAGER turns it on", async () => {
    getAuthContext.mockResolvedValue(ctxWith(0n));
    managerOfProject();
    const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
    expect(res.status).toBe(200);
    expectMergePath();
    expect(patchOf()).toEqual({ teamLayout: true });
  });

  it("an org ADMIN turns it on", async () => {
    getAuthContext.mockResolvedValue(ADMIN_CTX);
    const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
    expect(res.status).toBe(200);
    expect(patchOf()).toEqual({ teamLayout: true });
  });

  it("an org ADMIN whose org restriction removes PROJECT_MANAGE gets 403", async () => {
    getAuthContext.mockResolvedValue({ ...ADMIN_CTX, permissions: RolePermissions.ADMIN & ~Permission.PROJECT_MANAGE });
    const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it("the delegated PROJECT_MANAGE bit alone is not authority over this project", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE | Permission.PROJECT_MANAGE));

    const ok = await PUT(putRequest({ settings: { a: 1 } }), { params });
    expect(ok.status).toBe(200);

    vi.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(1);
    stored({});
    const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it("a manager sending a non-boolean gets 400", async () => {
    getAuthContext.mockResolvedValue(ctxWith(0n));
    managerOfProject();
    const res = await PUT(putRequest({ settings: { teamLayout: "yes" } }), { params });
    expect(res.status).toBe(400);
    expectNoWrite();
  });

  it("an API key edits ordinary settings but never teamLayout", async () => {
    getAuthContext.mockResolvedValue(apiKeyCtx());

    const ok = await PUT(putRequest({ settings: { a: 1 } }), { params });
    expect(ok.status).toBe(200);

    vi.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(1);
    stored({});
    const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
    expect(res.status).toBe(403);
    expectNoWrite();
  });

  it("an API key is refused even if canManageProject would say yes", async () => {
    const real = (await vi.importActual<typeof import("@/lib/rbac/scope")>("@/lib/rbac/scope")).canManageProject;
    getAuthContext.mockResolvedValue(apiKeyCtx());
    try {
      vi.mocked(canManageProject).mockResolvedValue(true);
      const res = await PUT(putRequest({ settings: { teamLayout: true } }), { params });
      expect(res.status).toBe(403);
      expectNoWrite();
    } finally {
      vi.mocked(canManageProject).mockImplementation(real);
    }
  });

  it("a non-manager echoing a stored non-boolean is not refused, and it is not written", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    stored({ teamLayout: "yes" });
    const res = await PUT(putRequest({ settings: { teamLayout: "yes", a: 1 } }), { params });
    expect(res.status).toBe(200);
    expect(patchOf()).toEqual({ a: 1 });
  });

  it("a non-manager sending false where none is stored is not refused, and it is not written", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    stored({});
    const res = await PUT(putRequest({ settings: { teamLayout: false, a: 1 } }), { params });
    expect(res.status).toBe(200);
    expect(patchOf()).toEqual({ a: 1 });
  });

  it("a non-manager echoing a stored true is not refused, and it is not written", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    stored({ teamLayout: true });
    const res = await PUT(putRequest({ settings: { teamLayout: true, a: 1 } }), { params });
    expect(res.status).toBe(200);
    expect(patchOf()).toEqual({ a: 1 });
  });

  it("a non-manager turning a stored true off gets 403", async () => {
    getAuthContext.mockResolvedValue(ctxWith(Permission.PROJECT_UPDATE));
    stored({ teamLayout: true });
    const res = await PUT(putRequest({ settings: { teamLayout: false } }), { params });
    expect(res.status).toBe(403);
    expectNoWrite();
  });
});
