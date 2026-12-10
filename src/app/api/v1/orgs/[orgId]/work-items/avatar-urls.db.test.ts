// @vitest-environment node
//
// Avatars are stored as `data:` URIs. Every work-item response that names a
// person (an item's assignees, comment authors, the Issues rows, the filter
// members) used to carry the image itself, and base64 does not compress. Each
// must now carry a URL to the avatar endpoint, and that URL must serve the
// same image to the same caller.
//
// One test per response path, asserting the EXACT field for the seeded user
// (not merely "no data:"), then following it through the real avatar route.
// Against a real database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { OrgRole } from "@prisma/client";

import type { AuthContext } from "@/lib/rbac/check";
import { prisma, prismaUnfiltered } from "@/lib/db/client";
import { Permission, RolePermissions } from "@/lib/rbac/permissions";
import { noisePngDataUri } from "@/lib/users/__tests__/noise-png";
import { avatarSrcs } from "@/lib/users/avatar-srcs.server";
import { avatarSrc } from "@/lib/users/avatar-url.server";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import * as orgItem from "./[itemId]/route";
import * as orgComments from "./[itemId]/comments/route";
import * as row from "./[itemId]/row/route";
import * as orgList from "./route";
import * as query from "./query/route";
import * as search from "./search/route";
import * as facets from "./facets/route";
import * as projectItems from "../projects/[projectId]/work-items/route";
import * as projectItem from "../projects/[projectId]/work-items/[itemId]/route";
import * as projectComments from "../projects/[projectId]/work-items/[itemId]/comments/route";
import * as merge from "../projects/[projectId]/work-items/[itemId]/merge/route";
import { GET as getAvatar } from "../users/[userId]/avatar/route";

const stamp = Math.random().toString(36).slice(2, 8);
const HOLDER_PNG = noisePngDataUri(64);
const VIEWER_PNG = noisePngDataUri(64);
const OFF_PNG = noisePngDataUri(64);

let orgId = "", projectId = "", otherProjectId = "", typeId = "";
let holder = "", viewer = "", offRoster = "";
let itemA = "", itemB = "", dupe = "";

const session = (): AuthContext => ({
  userId: viewer, orgId, orgRole: OrgRole.ADMIN, abacRules: [],
  permissions: RolePermissions.ADMIN, basePermissions: RolePermissions.ADMIN,
});
/** A key limited to `projectId`, holding `read`. */
const projectKey = (): AuthContext => ({
  ...session(),
  orgRole: OrgRole.OWNER,
  permissions: Permission.PROJECT_READ | Permission.ITEM_READ | Permission.COMMENT_READ,
  basePermissions: Permission.PROJECT_READ | Permission.ITEM_READ | Permission.COMMENT_READ,
  isApiKey: true,
  scopes: ["read"],
  projectScope: [projectId],
});

const PNG_OF: Record<string, () => string> = {};
const bytesOf = (dataUri: string) => Buffer.from(dataUri.split(",")[1], "base64");

type Json = Record<string, unknown>;
async function call(
  handler: (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>,
  path: string,
  params: Record<string, string>,
  init: { method?: string; body?: unknown; ctx?: AuthContext } = {},
): Promise<{ status: number; body: Json }> {
  h.ctx = init.ctx ?? session();
  const req = new NextRequest(`http://localhost/api/v1/orgs/${orgId}${path}`, {
    method: init.method ?? "GET",
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } }),
  });
  const res = await handler(req, { params: Promise.resolve(params) as Promise<never> });
  const text = await res.text();
  expect(res.status, text).toBeLessThan(300);
  return { status: res.status, body: JSON.parse(text) as Json };
}

/**
 * The field is exactly the endpoint URL for `userId`, and that URL serves the
 * user's original bytes to the same caller.
 */
async function expectServed(src: unknown, userId: string, ctx: AuthContext = session()) {
  const stored = PNG_OF[userId]();
  expect(src).toBe(avatarSrc(orgId, userId, stored));
  h.ctx = ctx;
  const res = await getAvatar(new NextRequest(`http://localhost${src as string}`), {
    params: Promise.resolve({ orgId, userId }),
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("cache-control")).toContain("immutable");
  expect(Buffer.from(await res.arrayBuffer()).equals(bytesOf(stored))).toBe(true);
}

type User = { id: string; avatarUrl: string | null };
const assigneeOf = (item: Json, userId: string) =>
  (item.assignees as Array<{ user: User }>).find((a) => a.user.id === userId)!.user;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `wiav ${stamp}`, slug: `wiav-${stamp}` } })).id;
  const mk = async (name: string, avatarUrl: string) =>
    (await prisma.user.create({ data: { email: `${name}-${stamp}@wiav.test`, displayName: name, avatarUrl } })).id;
  holder = await mk("holder", HOLDER_PNG);
  viewer = await mk("viewer", VIEWER_PNG);
  offRoster = await mk("offroster", OFF_PNG);
  PNG_OF[holder] = () => HOLDER_PNG;
  PNG_OF[viewer] = () => VIEWER_PNG;
  PNG_OF[offRoster] = () => OFF_PNG;
  for (const [userId, role] of [[holder, "MEMBER"], [viewer, "ADMIN"], [offRoster, "MEMBER"]] as const) {
    await prisma.orgMember.create({ data: { orgId, userId, role, permissions: "0" } });
  }
  const key = `WV${stamp.slice(0, 4).toUpperCase()}`;
  projectId = (await prisma.project.create({ data: { orgId, name: `wiav ${stamp}`, key } })).id;
  // offRoster works only here, so a key scoped to `projectId` cannot see them.
  otherProjectId = (await prisma.project.create({ data: { orgId, name: `wiav2 ${stamp}`, key: `${key}X` } })).id;
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  for (const p of [projectId, otherProjectId]) {
    await prisma.workflowStatus.create({ data: { orgId, projectId: p, key: "todo", name: "To Do", category: "TODO" } });
  }
  const mkItem = async (n: number, p = projectId, who = holder) => {
    const item = await prisma.workItem.create({
      data: {
        orgId, projectId: p, workItemTypeId: typeId, createdById: who, assigneeId: who,
        title: `item ${n}`, description: "", columnKey: "todo", ticketNumber: n,
      },
    });
    await prisma.workItemAssignee.create({ data: { workItemId: item.id, userId: who, sortOrder: 0 } });
    return item.id;
  };
  itemA = await mkItem(1);
  itemB = await mkItem(2);
  dupe = await mkItem(3);
  await mkItem(1, otherProjectId, offRoster);
  await prisma.comment.create({ data: { orgId, workItemId: itemA, authorId: holder, content: "hello" } });
});

afterAll(async () => {
  await prisma.comment.deleteMany({ where: { orgId } });
  await prisma.workItem.deleteMany({ where: { orgId } });
  await prisma.project.deleteMany({ where: { orgId } });
  await prisma.workItemType.deleteMany({ where: { orgId } });
  await prismaUnfiltered.orgMember.deleteMany({ where: { orgId } });
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [holder, viewer, offRoster] } } }).catch(() => undefined);
});

describe("a single work item", () => {
  it("GET by project address: assignee avatar is a URL that serves the image", async () => {
    const { body } = await call(projectItem.GET, `/projects/${projectId}/work-items/${itemA}`, { orgId, projectId, itemId: itemA });
    expect(JSON.stringify(body)).not.toContain("data:image");
    await expectServed(assigneeOf(body, holder).avatarUrl, holder);
  });

  it("GET by org address", async () => {
    const { body } = await call(orgItem.GET, `/work-items/${itemA}`, { orgId, itemId: itemA });
    await expectServed(assigneeOf(body, holder).avatarUrl, holder);
  });

  it("GET as a project-scoped key: a URL the same key can fetch", async () => {
    const ctx = projectKey();
    const { body } = await call(projectItem.GET, `/projects/${projectId}/work-items/${itemA}`, { orgId, projectId, itemId: itemA }, { ctx });
    await expectServed(assigneeOf(body, holder).avatarUrl, holder, ctx);
  });
});

describe("item writes echo URLs", () => {
  it("POST (create)", async () => {
    const { status, body } = await call(projectItems.POST, `/projects/${projectId}/work-items`, { orgId, projectId }, {
      method: "POST",
      body: { title: "new", columnKey: "todo", workItemTypeId: typeId, assigneeIds: [holder] },
    });
    expect(status).toBe(201);
    await expectServed(assigneeOf(body, holder).avatarUrl, holder);
  });

  it("POST still answers 201 with the stored image when the avatar lookup fails", async () => {
    const real = prismaUnfiltered.orgMember.findMany.bind(prismaUnfiltered.orgMember);
    const spy = vi.spyOn(prismaUnfiltered.orgMember, "findMany").mockImplementation(((args: { select?: unknown }) =>
      JSON.stringify(args?.select) === '{"userId":true}' ? Promise.reject(new Error("forced")) : real(args as never)) as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { status, body } = await call(projectItems.POST, `/projects/${projectId}/work-items`, { orgId, projectId }, {
        method: "POST",
        body: { title: "new 2", columnKey: "todo", workItemTypeId: typeId, assigneeIds: [holder] },
      });
      expect(status).toBe(201);
      expect(assigneeOf(body, holder).avatarUrl).toBe(HOLDER_PNG);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it("PUT by project address", async () => {
    const { body } = await call(projectItem.PUT, `/projects/${projectId}/work-items/${itemA}`, { orgId, projectId, itemId: itemA }, {
      method: "PUT", body: { title: "renamed" },
    });
    await expectServed(assigneeOf(body, holder).avatarUrl, holder);
  });

  it("PATCH by org address", async () => {
    const { body } = await call(orgItem.PATCH, `/work-items/${itemA}`, { orgId, itemId: itemA }, {
      method: "PATCH", body: { title: "renamed again" },
    });
    await expectServed(assigneeOf(body, holder).avatarUrl, holder);
  });

  it("PUT by org address", async () => {
    const { body } = await call(orgItem.PUT, `/work-items/${itemA}`, { orgId, itemId: itemA }, {
      method: "PUT", body: { title: "renamed by org PUT" },
    });
    await expectServed(assigneeOf(body, holder).avatarUrl, holder);
  });

  it("merge: both the merged item and the survivor", async () => {
    const { body } = await call(merge.POST, `/projects/${projectId}/work-items/${dupe}/merge`, { orgId, projectId, itemId: dupe }, {
      method: "POST", body: { intoId: itemB },
    });
    await expectServed(assigneeOf(body.merged as Json, holder).avatarUrl, holder);
    await expectServed(assigneeOf(body.into as Json, holder).avatarUrl, holder);
  });
});

describe("comments", () => {
  type Comment = { authorId: string; authorAvatarUrl: string | null };
  const authored = (body: Json, userId: string) => (body as unknown as Comment[]).find((c) => c.authorId === userId)!;

  it("GET by project address", async () => {
    const { body } = await call(projectComments.GET, `/projects/${projectId}/work-items/${itemA}/comments`, { orgId, projectId, itemId: itemA });
    await expectServed(authored(body, holder).authorAvatarUrl, holder);
  });

  it("GET by org address", async () => {
    const { body } = await call(orgComments.GET, `/work-items/${itemA}/comments`, { orgId, itemId: itemA });
    await expectServed(authored(body, holder).authorAvatarUrl, holder);
  });

  it("POST by project address echoes the author's URL", async () => {
    const { body } = await call(projectComments.POST, `/projects/${projectId}/work-items/${itemA}/comments`, { orgId, projectId, itemId: itemA }, {
      method: "POST", body: { content: "from project" },
    });
    await expectServed((body as unknown as Comment).authorAvatarUrl, viewer);
  });

  it("POST by org address", async () => {
    const { body } = await call(orgComments.POST, `/work-items/${itemA}/comments`, { orgId, itemId: itemA }, {
      method: "POST", body: { content: "from org" },
    });
    await expectServed((body as unknown as Comment).authorAvatarUrl, viewer);
  });
});

describe("the Issues list", () => {
  type IssueRow = { id: string; assignee: User | null; assignees: User[]; reporter: User | null };
  /** All three person fields on the row for itemA. */
  async function expectRow(r: IssueRow | undefined, ctx: AuthContext = session()) {
    expect(r, "row for itemA").toBeDefined();
    await expectServed(r!.assignee?.avatarUrl, holder, ctx);
    await expectServed(r!.assignees.find((a) => a.id === holder)?.avatarUrl, holder, ctx);
    await expectServed(r!.reporter?.avatarUrl, holder, ctx);
  }
  const rowsOf = (body: Json) => body.data as IssueRow[];

  it("POST /work-items/query (CQL)", async () => {
    const { body } = await call(query.POST, "/work-items/query", { orgId }, {
      method: "POST", body: { cql: `project = ${(await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).key}` },
    });
    expect(JSON.stringify(body)).not.toContain("data:image");
    await expectRow(rowsOf(body).find((r) => r.id === itemA));
  });

  it("GET /work-items/search (filter params)", async () => {
    const { body } = await call(search.GET, `/work-items/search?project=${projectId}`, { orgId });
    await expectRow(rowsOf(body).find((r) => r.id === itemA));
  });

  it("GET /work-items/search?cql=", async () => {
    const { body } = await call(search.GET, `/work-items/search?cql=${encodeURIComponent(`assignee = "${holder}"`)}`, { orgId });
    await expectRow(rowsOf(body).find((r) => r.id === itemA));
  });

  it("POST /work-items/search (filter body)", async () => {
    const { body } = await call(search.POST, "/work-items/search", { orgId }, {
      method: "POST", body: { filter: { projectIds: [projectId] } },
    });
    await expectRow(rowsOf(body).find((r) => r.id === itemA));
  });

  it("GET /work-items (the org collection)", async () => {
    const { body } = await call(orgList.GET, `/work-items?project=${projectId}`, { orgId });
    await expectRow(rowsOf(body).find((r) => r.id === itemA));
  });

  it("GET /work-items/{itemId}/row", async () => {
    const { body } = await call(row.GET, `/work-items/${itemA}/row`, { orgId, itemId: itemA });
    await expectRow(body as unknown as IssueRow);
  });

  it("as a project-scoped key: URLs the same key can fetch", async () => {
    const ctx = projectKey();
    const { body } = await call(search.GET, `/work-items/search?project=${projectId}`, { orgId }, { ctx });
    await expectRow(rowsOf(body).find((r) => r.id === itemA), ctx);
  });
});

describe("the Issues filter members (facets)", () => {
  const memberOf = (body: Json, userId: string) => (body.members as User[]).find((m) => m.id === userId);

  it("sends each member a URL", async () => {
    const { body } = await call(facets.GET, "/work-items/facets", { orgId });
    await expectServed(memberOf(body, holder)?.avatarUrl, holder);
    await expectServed(memberOf(body, offRoster)?.avatarUrl, offRoster);
  });

  it("a project-scoped key sees only its roster, each as a URL it can fetch", async () => {
    const ctx = projectKey();
    const { body } = await call(facets.GET, "/work-items/facets", { orgId }, { ctx });
    expect(memberOf(body, offRoster)).toBeUndefined();
    await expectServed(memberOf(body, holder)?.avatarUrl, holder, ctx);
  });
});

// The caller rule, against the real roster: a URL only where the same caller
// can fetch it, and the stored value (today's behaviour) everywhere else.
describe("avatarSrcs: who gets a URL", () => {
  const users = () => [{ id: holder, avatarUrl: HOLDER_PNG }, { id: offRoster, avatarUrl: OFF_PNG }];

  it("a project-scoped key: URL for a roster user, stored value for one off its roster", async () => {
    const ctx = projectKey();
    const out = await avatarSrcs(ctx, orgId, users());
    await expectServed(out.get(holder), holder, ctx);
    expect(out.has(offRoster)).toBe(false);
    // ...which is right: the endpoint would refuse this key that avatar.
    h.ctx = ctx;
    const refused = await getAvatar(new NextRequest(`http://localhost${avatarSrc(orgId, offRoster, OFF_PNG)}`), {
      params: Promise.resolve({ orgId, userId: offRoster }),
    });
    expect(refused.status).toBe(404);
  });

  it("a key without `read` (time:read): stored values for everyone", async () => {
    const out = await avatarSrcs({ ...session(), isApiKey: true, scopes: ["time:read"] }, orgId, users());
    expect(out.size).toBe(0);
  });

  it("a browser session: URLs for every member", async () => {
    const out = await avatarSrcs(session(), orgId, users());
    expect([...out.keys()].sort()).toEqual([holder, offRoster].sort());
  });
});
