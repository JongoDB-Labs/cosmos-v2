// @vitest-environment node
//
// RBAC privilege-escalation regression lock for the org-member PUT handler.
// Pattern mirrors the reference harness at
//   src/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/route.test.ts
// — mock ONLY the I/O boundaries (`@/lib/auth/session`, `@/lib/db/client`,
// `@/lib/audit`); leave the authz primitives (`requirePermission`,
// `resolvePermissions`, `hasPermission`) UNMOCKED so the real OWNER-escalation
// guard runs against a crafted AuthContext.
//
// Locks the fix in route.ts where:
//   - a non-OWNER cannot grant `role:"OWNER"` to anyone (lines 48-53)
//   - a non-OWNER cannot change their OWN role (lines 56-61)
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Permission, RolePermissions, type PermissionKey } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { OrgRole } from "@prisma/client";

// --- I/O boundary mocks ------------------------------------------------------
const { getAuthContext, prisma, logAudit, publishToOrg } = vi.hoisted(() => {
  const prisma = {
    organization: { findUnique: vi.fn() },
    // `count` answers the last-owner check: another owner exists unless a test says not.
    orgMember: { findUnique: vi.fn(), update: vi.fn(), count: vi.fn(async () => 1) },
    teamsConversation: { deleteMany: vi.fn() },
    // A removal deletes the member's keys in its transaction (member-keys.db.test.ts drives it for real).
    apiKey: { findMany: vi.fn(async () => [] as { id: string; prefix: string }[]), deleteMany: vi.fn() },
    // ...and revokes their calendar links in it (lifecycle.db.test.ts drives that for real).
    calendarFeed: { findMany: vi.fn(async () => [] as { id: string }[]), updateMany: vi.fn() },
    // ...and ends the apps they connected (oauth/__tests__/flow.db.test.ts drives that for real).
    oAuthGrant: { findMany: vi.fn(async () => [] as { id: string }[]) },
    // ...and ends their invitations to the org (consume-invitations.db.test.ts drives that for real).
    invitation: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    // ...and deletes their email-notification choices and waiting emails there.
    emailNotifyPrefs: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    emailNotifyOutbox: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    $queryRaw: vi.fn(async () => []),
    // The role change runs in a transaction; the mock runs it on this same client.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return { getAuthContext: vi.fn(), prisma, logAudit: vi.fn(), publishToOrg: vi.fn() };
});

vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/audit", () => ({ logAudit }));
// Realtime publish is a best-effort side-effect (COSMOS-130); mock it so we can
// assert a member.updated event fires on a successful role change and never on a
// rejected one.
vi.mock("@/lib/realtime/broker", () => ({ publishToOrg }));

import { DELETE, PUT } from "./route";

// --- ctx + fixture helpers ---------------------------------------------------
const ORG_ID = "11111111-1111-1111-1111-111111111111";
const MEMBER_ID = "22222222-2222-2222-2222-222222222222"; // target member row id
const ACTOR_ID = "44444444-4444-4444-4444-444444444444"; // the caller's userId
const TARGET_USER_ID = "55555555-5555-5555-5555-555555555555"; // target's userId

/** Build a permission bitfield from real Permission bits (no magic numbers). */
function bits(...keys: PermissionKey[]): bigint {
  return keys.reduce((acc, k) => acc | Permission[k], 0n);
}

function ctxWith(opts: {
  permissions: bigint;
  orgRole?: OrgRole;
  userId?: string;
}): AuthContext {
  return {
    userId: opts.userId ?? ACTOR_ID,
    orgId: ORG_ID,
    orgRole: opts.orgRole ?? OrgRole.MEMBER,
    permissions: opts.permissions,
    // What getAuthContext really computes: the role's own mask plus any
    // override. The grant ceiling reads it, so a bare two-bit base would
    // make an OWNER unable to grant anything.
    basePermissions: RolePermissions[opts.orgRole ?? OrgRole.MEMBER] | opts.permissions,
    abacRules: [],
  };
}

/** ORG_MANAGE_MEMBERS is the gate `requirePermission` enforces — every actor
 *  in these tests holds it, so we exercise the OWNER-escalation guard BEYOND it. */
function manageMembers(): bigint {
  return bits("ORG_READ", "ORG_MANAGE_MEMBERS");
}

function putRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest(`http://localhost/api/v1/orgs/o/members/m`, {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ orgId: ORG_ID, memberId: MEMBER_ID });

/** Set up the target member row the route reads via orgMember.findUnique. */
function mockTargetMember(opts: { role: OrgRole; userId?: string }) {
  prisma.orgMember.findUnique.mockResolvedValue({
    id: MEMBER_ID,
    orgId: ORG_ID,
    userId: opts.userId ?? TARGET_USER_ID,
    role: opts.role,
    // What the route selects: the stored override and the work roles it holds.
    permissions: "0",
    workRoles: [],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // org resolves (so the route reaches the auth/authz stage)
  prisma.organization.findUnique.mockResolvedValue({ id: ORG_ID, slug: "acme" });
  // the update, when reached, returns a member-shaped row (permissions excluded)
  prisma.orgMember.update.mockResolvedValue({
    id: MEMBER_ID,
    orgId: ORG_ID,
    userId: TARGET_USER_ID,
    role: OrgRole.ADMIN,
    joinedAt: new Date(),
    user: { id: TARGET_USER_ID, email: "t@x.io", displayName: "T", avatarUrl: null },
  });
  logAudit.mockResolvedValue(undefined);
});

describe("PUT /orgs/[orgId]/members/[memberId] — OWNER-escalation guard", () => {
  it("(a) non-OWNER ADMIN setting role:OWNER on another member → 403, no update", async () => {
    getAuthContext.mockResolvedValue(
      ctxWith({ permissions: manageMembers(), orgRole: OrgRole.ADMIN }),
    );
    // Target is a different user (so it's not a self-change), currently a MEMBER.
    mockTargetMember({ role: OrgRole.MEMBER });

    const res = await PUT(putRequest({ role: "OWNER" }), { params });

    expect(res.status).toBe(403);
    expect(prisma.orgMember.update).not.toHaveBeenCalled();
    // A rejected change must NOT emit a live-update event.
    expect(publishToOrg).not.toHaveBeenCalled();
  });

  it("(b) non-OWNER changing their OWN role (member.userId === ctx.userId) → 403, no update", async () => {
    getAuthContext.mockResolvedValue(
      ctxWith({ permissions: manageMembers(), orgRole: OrgRole.ADMIN, userId: ACTOR_ID }),
    );
    // The target member row belongs to the actor themselves; they try MEMBER→ADMIN.
    mockTargetMember({ role: OrgRole.MEMBER, userId: ACTOR_ID });

    const res = await PUT(putRequest({ role: "ADMIN" }), { params });

    expect(res.status).toBe(403);
    expect(prisma.orgMember.update).not.toHaveBeenCalled();
  });

  it("(c) OWNER granting OWNER to another member → succeeds (200)", async () => {
    getAuthContext.mockResolvedValue(
      ctxWith({
        // OWNER's permission bitfield holds every bit, incl. ORG_MANAGE_MEMBERS.
        permissions: Permission.ORG_READ | Permission.ORG_MANAGE_MEMBERS,
        orgRole: OrgRole.OWNER,
      }),
    );
    mockTargetMember({ role: OrgRole.MEMBER });

    const res = await PUT(putRequest({ role: "OWNER" }), { params });

    expect(res.status).toBe(200);
    expect(prisma.orgMember.update).toHaveBeenCalledTimes(1);
    expect(prisma.orgMember.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: MEMBER_ID },
        data: { role: "OWNER" },
      }),
    );
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "member.role_changed", entityId: MEMBER_ID }),
    );
  });

  it("(d) ADMIN promoting another member MEMBER→ADMIN → succeeds (200)", async () => {
    getAuthContext.mockResolvedValue(
      ctxWith({ permissions: manageMembers(), orgRole: OrgRole.ADMIN }),
    );
    mockTargetMember({ role: OrgRole.MEMBER });

    const res = await PUT(putRequest({ role: "ADMIN" }), { params });

    expect(res.status).toBe(200);
    expect(prisma.orgMember.update).toHaveBeenCalledTimes(1);
    expect(prisma.orgMember.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { role: "ADMIN" } }),
    );
    // A successful role change publishes a member.updated event, org-scoped, so
    // open members/roles views in another tab refresh live (COSMOS-130).
    expect(publishToOrg).toHaveBeenCalledWith(
      ORG_ID,
      "member.updated",
      expect.objectContaining({ orgId: ORG_ID, memberId: MEMBER_ID, role: "ADMIN" }),
    );
  });
});

// COSMOS-202 T2: a removed member gets nothing more in Teams from this org.
describe("DELETE /members/[memberId]: Teams chat forgotten", () => {
  it("soft-removes the member and deletes their Teams conversation in this org only", async () => {
    vi.clearAllMocks();
    prisma.organization.findUnique.mockResolvedValue({ id: ORG_ID, slug: "acme" });
    getAuthContext.mockResolvedValue(ctxWith({ permissions: manageMembers(), orgRole: OrgRole.ADMIN }));
    prisma.orgMember.findUnique.mockResolvedValue({
      id: MEMBER_ID, orgId: ORG_ID, userId: TARGET_USER_ID, role: "MEMBER", permissions: "0", workRoles: [],
      user: { email: "Target_Person@example.test" },
    });
    prisma.orgMember.update.mockResolvedValue({});
    prisma.teamsConversation.deleteMany.mockResolvedValue({ count: 1 });
    const res = await DELETE(new NextRequest("http://localhost/api/v1/orgs/o/members/m", { method: "DELETE" }), {
      params: Promise.resolve({ orgId: ORG_ID, memberId: MEMBER_ID }),
    });
    expect(res.status).toBe(204);
    expect(prisma.teamsConversation.deleteMany).toHaveBeenCalledWith({ where: { orgId: ORG_ID, userId: TARGET_USER_ID } });
    // Their keys in this org are looked up for deletion, scoped to them and the org.
    expect(prisma.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: ORG_ID, createdById: TARGET_USER_ID } }),
    );
    // So are their live calendar links, for revoking.
    expect(prisma.calendarFeed.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: ORG_ID, userId: TARGET_USER_ID, revokedAt: null } }),
    );
    // Their email-notification choices and waiting emails in this org go, after
    // the membership row is written (the lock order the email sender relies on).
    for (const d of [prisma.emailNotifyPrefs.deleteMany, prisma.emailNotifyOutbox.deleteMany]) {
      expect(d).toHaveBeenCalledWith({ where: { orgId: ORG_ID, userId: TARGET_USER_ID } });
      expect(d.mock.invocationCallOrder[0]).toBeGreaterThan(prisma.orgMember.update.mock.invocationCallOrder[0]);
    }
    // And their invitations to this org: the exact address, ignoring case.
    expect(prisma.invitation.deleteMany).toHaveBeenCalledWith({
      where: { orgId: ORG_ID, email: { equals: "Target\\_Person@example.test", mode: "insensitive" } },
    });
  });
});
