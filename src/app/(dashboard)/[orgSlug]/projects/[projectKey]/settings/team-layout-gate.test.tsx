// @vitest-environment node
//
// USMCPO-58 1b: who sees the Team layout toggle. Exactly those the project PUT
// would let change `settings.teamLayout`: its general gate
// (`canAdministerProject`) AND the teamLayout gate (`canManageProject` with
// PROJECT_MANAGE), never an API key. The real gates run; only the database is mocked.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { OrgRole } from "@prisma/client";
import { Permission, RolePermissions } from "@/lib/rbac/permissions";

const { prisma, getAuthContext } = vi.hoisted(() => ({
  prisma: {
    project: { findFirst: vi.fn() },
    orgMember: { findUnique: vi.fn() },
    projectMember: { findFirst: vi.fn() },
  },
  getAuthContext: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("REDIRECT");
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/lib/rbac/project-access", async (orig) => ({
  ...((await orig()) as object),
  canReadProject: vi.fn(async () => true),
}));
vi.mock("@/lib/rbac/board-access", () => ({ narrowBoards: vi.fn(async (_c: unknown, _p: string, b: unknown[]) => b) }));
vi.mock("./project-settings-client", () => ({ ProjectSettingsClient: () => null }));
vi.mock("@/components/mentions/mentioned-in", () => ({ MentionedIn: () => null }));
vi.mock("@/components/finance/project-fee-terms", () => ({ ProjectFeeTerms: () => null }));

import ProjectSettingsPage from "./page";
import { ProjectSettingsClient } from "./project-settings-client";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = find(n, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node as ReactElement<Record<string, unknown>>;
  return find((node.props as { children?: ReactNode }).children, type);
}

async function propsFor(ctx: Record<string, unknown>, isManager: boolean, settings: unknown = {}) {
  getAuthContext.mockResolvedValue({ userId: USER, orgId: ORG, abacRules: [], ...ctx });
  prisma.project.findFirst.mockResolvedValue({
    id: PROJECT,
    name: "P",
    key: "P",
    description: null,
    enabledFeatures: [],
    krLinkTypeId: null,
    objectiveLinkTypeId: null,
    settings,
    boards: [],
    teamScopedAccess: false,
  });
  prisma.orgMember.findUnique.mockResolvedValue({ id: "om1" });
  prisma.projectMember.findFirst.mockResolvedValue(isManager ? { id: "pm1" } : null);
  const el = await ProjectSettingsPage({ params: Promise.resolve({ orgSlug: "acme", projectKey: "P" }) });
  return find(el, ProjectSettingsClient)!.props as { teamLayout: boolean; canManageTeamLayout: boolean };
}

const member = { orgRole: OrgRole.MEMBER, permissions: RolePermissions.MEMBER, basePermissions: RolePermissions.MEMBER };
const admin = { orgRole: OrgRole.ADMIN, permissions: RolePermissions.ADMIN, basePermissions: RolePermissions.ADMIN };

beforeEach(() => vi.clearAllMocks());

describe("project settings: canManageTeamLayout", () => {
  it("a MANAGER of this project without the org-wide PROJECT_UPDATE bit: true", async () => {
    expect((member.permissions & Permission.PROJECT_UPDATE) === 0n).toBe(true);
    expect((await propsFor(member, true)).canManageTeamLayout).toBe(true);
  });

  it("an org admin: true", async () => {
    expect((await propsFor(admin, false)).canManageTeamLayout).toBe(true);
  });

  it("an API key (even an admin's): false", async () => {
    expect((await propsFor({ ...admin, isApiKey: true, scopes: ["admin"] }, true)).canManageTeamLayout).toBe(false);
  });

  it("an org admin whose org restriction removes PROJECT_UPDATE, not a manager here: false", async () => {
    const restricted = admin.permissions & ~Permission.PROJECT_UPDATE;
    expect((await propsFor({ ...admin, permissions: restricted }, false)).canManageTeamLayout).toBe(false);
  });

  it("an org-wide PROJECT_UPDATE holder who is not a manager here: false", async () => {
    const holder = { ...member, permissions: member.permissions | Permission.PROJECT_UPDATE };
    expect((await propsFor(holder, false)).canManageTeamLayout).toBe(false);
  });

  it("passes teamLayout from settings", async () => {
    expect((await propsFor(admin, false, { teamLayout: true })).teamLayout).toBe(true);
    expect((await propsFor(admin, false, null)).teamLayout).toBe(false);
  });
});
