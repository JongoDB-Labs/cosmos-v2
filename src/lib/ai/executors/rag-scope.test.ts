// @vitest-environment node
//
// The assistant's semantic search over work items used to scope by the DB role
// alone (OWNER/ADMIN = every project, else memberships): an ADMIN session
// searched projects an ABAC deny on ITEM_READ had taken away, and a
// project-scoped API key searched every project its minter could (defence in
// depth: no real key holds ORG_READ, and the assistant needs CHAT_USE). It now intersects with getReadableProjectIds on the
// CALLER's context, the rule GET /work-items uses. Narrowing only.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OrgRole } from "@prisma/client";
import type { AuthContext } from "@/lib/rbac/check";

const ORG = "11111111-1111-4111-8111-111111111111";
const ME = "88888888-8888-4888-8888-888888888888";
const P1 = "a1111111-1111-4111-8111-111111111111";
const P2 = "a2222222-2222-4222-8222-222222222222";
const P3 = "a3333333-3333-4333-8333-333333333333";

const h = vi.hoisted(() => ({
  role: { value: "MEMBER" as string },
  memberOf: { value: [] as string[] },
  projects: { value: [] as { id: string; teamScopedAccess: boolean }[] },
  queries: [] as unknown[][],
  listWheres: [] as [string, unknown][],
}));
vi.mock("@/lib/rag/embed", () => ({ embedText: async () => [0.1, 0.2], toVectorLiteral: () => "[0.1,0.2]" }));
vi.mock("@/lib/db/client", () => ({
  prisma: {
    organization: { findUnique: async () => ({ slug: "acme" }) },
    orgMember: { findUnique: async () => ({ id: "om1", role: h.role.value }) },
    projectMember: { findMany: async () => h.memberOf.value.map((projectId) => ({ projectId })) },
    project: { findMany: async () => h.projects.value },
    contract: { findMany: async (args: { where: unknown }) => { h.listWheres.push(["contract", args.where]); return [{ id: "c0000000-0000-4000-8000-000000000001" }]; } },
    syncMeeting: { findMany: async (args: { where: unknown }) => { h.listWheres.push(["meeting", args.where]); return [{ id: "d0000000-0000-4000-8000-000000000001" }]; } },
    $queryRawUnsafe: async (...args: unknown[]) => { h.queries.push(args); return []; },
  },
}));

import { semanticSearch } from "./rag";
import { Permission } from "@/lib/rbac/permissions";

const auth = (over: Partial<AuthContext> = {}): AuthContext => ({
  userId: ME, orgId: ORG, orgRole: OrgRole.MEMBER,
  permissions: Permission.ORG_READ | Permission.ITEM_READ | Permission.PROJECT_READ,
  basePermissions: Permission.ORG_READ | Permission.ITEM_READ | Permission.PROJECT_READ,
  abacRules: [], ...over,
});
const search = (a: AuthContext | undefined) =>
  semanticSearch({ query: "deploy", types: ["work_item"] }, { orgId: ORG, userId: ME, auth: a as AuthContext });
/** The project ids the work-item query was bound to, or null when it never ran. */
const searched = () => (h.queries.length ? (h.queries[0][3] as string[]) : null);

beforeEach(() => {
  h.queries.length = 0;
  h.listWheres.length = 0;
  h.role.value = "MEMBER";
  h.memberOf.value = [];
  h.projects.value = [P1, P2, P3].map((id) => ({ id, teamScopedAccess: false }));
});

describe("assistant work-item search follows the caller's readable projects", () => {
  it("an OWNER's key scoped to one project searches that project only", async () => {
    h.role.value = "OWNER";
    await search(auth({ orgRole: OrgRole.OWNER, isApiKey: true, scopes: ["read"], projectScope: [P1] }));
    expect(searched()).toEqual([P1]);
  });

  it("a member's key scoped to one of their projects searches only that one", async () => {
    h.memberOf.value = [P1, P2];
    await search(auth({ isApiKey: true, scopes: ["read"], projectScope: [P2] }));
    expect(searched()).toEqual([P2]);
  });

  it("an ADMIN session loses a project an ABAC deny on ITEM_READ takes away", async () => {
    // The role path alone (OWNER/ADMIN = every project) never consulted policy;
    // getReadableProjectIds does, as GET /work-items always has.
    h.role.value = "ADMIN";
    await search(auth({
      orgRole: OrgRole.ADMIN,
      abacRules: [{ effect: "deny", actions: ["ITEM_READ"], conditions: [{ attr: "projectId", op: "eq", value: P2 }] }],
    } as Partial<AuthContext>));
    expect(searched()).toEqual([P1, P3]);
  });

  it("an OWNER's browser session still searches every project", async () => {
    h.role.value = "OWNER";
    await search(auth({ orgRole: OrgRole.OWNER }));
    expect(searched()).toEqual([P1, P2, P3]);
  });

  it("nobody gains a project: a member still searches only their memberships", async () => {
    h.memberOf.value = [P1];
    await search(auth());
    expect(searched()).toEqual([P1]);
  });

  it("without a caller context it refuses", async () => {
    expect(await search(undefined)).toHaveProperty("error");
    expect(searched()).toBeNull();
  });
});

describe("each result type asks its own read action, as its REST list does", () => {
  const ALL = Permission.ORG_READ | Permission.ITEM_READ | Permission.PROJECT_READ;
  const searchAll = (a: AuthContext) =>
    semanticSearch({ query: "deploy" }, { orgId: ORG, userId: ME, auth: a });
  /** The tables the vector search ran against. */
  const tables = () => h.queries.map((q) => /FROM "(\w+)"/.exec(q[0] as string)?.[1]);
  const queryOn = (table: string) => h.queries.find((q) => (q[0] as string).includes(`FROM "${table}"`));

  beforeEach(() => {
    h.memberOf.value = [P1];
  });

  it("a member without NOTE_READ, CRM_READ or MEETING_READ gets none of those, org-level rows included", async () => {
    await searchAll(auth({ permissions: ALL, basePermissions: ALL }));
    expect(tables()).toEqual(["work_items"]);
    expect(h.listWheres).toEqual([]);
  });

  it("with every bit, each type is searched", async () => {
    const all = ALL | Permission.NOTE_READ | Permission.CRM_READ | Permission.MEETING_READ;
    await searchAll(auth({ permissions: all, basePermissions: all }));
    expect(tables().sort()).toEqual(["contracts", "notes", "sync_meetings", "work_items"]);
  });

  it("contracts and meetings are searched only within the ids their list helpers return", async () => {
    const all = ALL | Permission.CRM_READ | Permission.MEETING_READ;
    await searchAll(auth({ permissions: all, basePermissions: all }));
    expect(queryOn("contracts")![4]).toEqual(["c0000000-0000-4000-8000-000000000001"]);
    expect(queryOn("sync_meetings")![4]).toEqual(["d0000000-0000-4000-8000-000000000001"]);
    // Org-level rows are in the list filter only when the action allows them.
    expect(JSON.stringify(h.listWheres.find(([k]) => k === "meeting")![1])).toContain('"projectId":null');
  });

  it("a rule denying MEETING_READ drops meetings, org-level ones included", async () => {
    const all = ALL | Permission.MEETING_READ;
    await searchAll(auth({
      permissions: all, basePermissions: all,
      abacRules: [{ effect: "deny", actions: ["MEETING_READ"], conditions: [] }],
    } as Partial<AuthContext>));
    const where = h.listWheres.find(([k]) => k === "meeting");
    expect(where).toBeDefined();
    expect(JSON.stringify(where![1])).not.toContain('"projectId":null');
    expect(JSON.stringify(where![1])).toContain('"in":[]');
  });

  it("archived work items are left out", async () => {
    await searchAll(auth());
    expect(queryOn("work_items")![0]).toMatch(/"archived_at" IS NULL/);
  });
});
