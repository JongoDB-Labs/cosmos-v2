// @vitest-environment node
//
// list_org_members applies the members routes' disclosure rule
// (`memberDisclosure`): email addresses are shown, and searched, only for a
// caller who may read them. A browser session may; an API key only with
// `members:read`. The roster ceiling for a project-scoped key still applies.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OrgRole } from "@prisma/client";
import type { AuthContext } from "@/lib/rbac/check";

const ORG = "11111111-1111-4111-8111-111111111111";
const ME = "88888888-8888-4888-8888-888888888888";
const P1 = "a1111111-1111-4111-8111-111111111111";
const ROSTER_USER = "b1111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({ wheres: [] as unknown[] }));
vi.mock("@/lib/db/client", () => ({
  prisma: {
    orgMember: {
      findMany: async (args: { where: unknown }) => {
        h.wheres.push(args.where);
        return [{ userId: ROSTER_USER, role: "MEMBER", user: { displayName: "Sam", email: "sam@example.com" } }];
      },
    },
    project: { findMany: async () => [{ id: P1, teamScopedAccess: false }] },
    projectMember: { findMany: async () => [{ orgMember: { userId: ROSTER_USER } }] },
    workItem: { findMany: async () => [] },
    workItemAssignee: { findMany: async () => [] },
    comment: { findMany: async () => [] },
  },
}));

import { listOrgMembers } from "./compliance";
import { Permission } from "@/lib/rbac/permissions";

const auth = (over: Partial<AuthContext> = {}): AuthContext => ({
  userId: ME, orgId: ORG, orgRole: OrgRole.MEMBER,
  permissions: Permission.ORG_READ | Permission.PROJECT_READ | Permission.ITEM_READ,
  basePermissions: Permission.ORG_READ | Permission.PROJECT_READ | Permission.ITEM_READ,
  abacRules: [], ...over,
});
const list = (a: AuthContext, input: Record<string, unknown> = {}) =>
  listOrgMembers(input, { orgId: ORG, userId: ME, auth: a }) as Promise<{ members: Record<string, unknown>[] }>;

beforeEach(() => {
  h.wheres.length = 0;
});

describe("list_org_members discloses emails as the members routes do", () => {
  it("a browser session gets emails and can search by email", async () => {
    const out = await list(auth(), { query: "sam@" });
    expect(out.members[0]).toMatchObject({ email: "sam@example.com" });
    expect(JSON.stringify(h.wheres[0])).toContain('"email"');
  });

  it("an API key without members:read gets no emails", async () => {
    const out = await list(auth({ isApiKey: true, scopes: ["read"] }));
    expect(out.members[0]).not.toHaveProperty("email");
    expect(JSON.stringify(out)).not.toContain("sam@example.com");
  });

  it("an API key without members:read cannot search by email", async () => {
    await list(auth({ isApiKey: true, scopes: ["read"] }), { query: "sam@" });
    expect(JSON.stringify(h.wheres[0])).not.toContain('"email"');
    expect(JSON.stringify(h.wheres[0])).toContain('"displayName"');
  });

  it("an API key with members:read gets emails", async () => {
    const out = await list(auth({ isApiKey: true, scopes: ["read", "members:read"] }));
    expect(out.members[0]).toMatchObject({ email: "sam@example.com" });
  });

  it("a project-scoped key still lists only its projects' people", async () => {
    await list(auth({ isApiKey: true, scopes: ["read"], projectScope: [P1] }));
    expect(h.wheres[0]).toMatchObject({ orgId: ORG, userId: { in: [ROSTER_USER] } });
  });
});
