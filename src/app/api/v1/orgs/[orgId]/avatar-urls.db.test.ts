// @vitest-environment node
//
// Avatars are stored as `data:` URIs. People, activity, chat, files, sprint
// capacity, deliverables, the Team page and the project cards used to carry
// the image itself on every row that names a person, and base64 does not
// compress. Each must now carry a URL to the avatar endpoint, and that URL must
// serve the same image to the same caller. (Work items: work-items/avatar-urls.db.test.ts.)
//
// One test per response path, asserting the EXACT field for the seeded user
// (not merely "no data:"), then following it through the real avatar route.
// Against a real database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { OrgRole } from "@prisma/client";
import type { ReactElement, ReactNode } from "react";

import type { AuthContext } from "@/lib/rbac/check";
import { prisma, prismaUnfiltered } from "@/lib/db/client";
import { Permission, RolePermissions } from "@/lib/rbac/permissions";
import { noisePngDataUri } from "@/lib/users/__tests__/noise-png";
import { avatarSrc } from "@/lib/users/avatar-url.server";
import { FEEDBACK_SUBJECT } from "@/lib/feedback/subject";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/auth/api-key", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/api-key")>()),
  resolveAuth: async () => h.ctx,
}));
// Attachments store their bytes; nothing here reads them back.
vi.mock("@/lib/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage")>()),
  getStorage: () => ({ put: async () => undefined, delete: async () => undefined }),
}));
vi.mock("@/lib/internal/require-system-admin", () => ({ requireSystemAdmin: async () => null }));
// `"use cache"` is a compiler directive; outside Next it is a string, and these
// two must not complain about being called outside a cache scope.
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  cacheLife: () => undefined,
  cacheTag: () => undefined,
}));

import * as org from "./route";
import * as member from "./members/[memberId]/route";
import * as members from "./members/route";
import * as project from "./projects/[projectId]/route";
import * as projectMembers from "./projects/[projectId]/members/route";
import * as capacity from "./projects/[projectId]/intervals/[intervalId]/capacity/route";
import * as activity from "./activity/route";
import * as pmComments from "./projects/[projectId]/pm-comments/route";
import * as deliverables from "./projects/[projectId]/deliverables/route";
import * as deliverable from "./projects/[projectId]/deliverables/[deliverableId]/route";
import * as orgDocs from "./documents/route";
import * as projectDocs from "./projects/[projectId]/documents/route";
import * as doc from "./documents/[docId]/route";
import * as docComments from "./documents/[docId]/comments/route";
import * as shares from "./documents/[docId]/shares/route";
import * as attachments from "./projects/[projectId]/work-items/[itemId]/attachments/route";
import * as fbComments from "./feedback/[feedbackId]/comments/route";
import * as fbComment from "./feedback/[feedbackId]/comments/[commentId]/route";
import * as fbRevisions from "./feedback/[feedbackId]/comments/[commentId]/revisions/route";
import * as channels from "./chat/channels/route";
import * as channel from "./chat/channels/[channelId]/route";
import * as channelMembers from "./chat/channels/[channelId]/members/route";
import { GET as getAvatar } from "./users/[userId]/avatar/route";
import TeamPage from "@/app/(dashboard)/[orgSlug]/team/page";
import { getActiveProjectsForOrg } from "@/lib/cache/queries";

const stamp = Math.random().toString(36).slice(2, 8);
const PNG: Record<string, string> = {};

let orgId = "", orgSlug = "", projectId = "", otherProjectId = "", typeId = "", itemId = "";
let intervalId = "", docId = "", feedbackId = "", dmId = "";
/** holder: on the project's roster. viewer: the session. offRoster: works only on the other project. */
let holder = "", viewer = "", offRoster = "", newcomer = "", returning = "", failing = "";

const session = (): AuthContext => ({
  userId: viewer, orgId, orgRole: OrgRole.ADMIN, abacRules: [],
  permissions: RolePermissions.ADMIN, basePermissions: RolePermissions.ADMIN,
});
/** A key limited to `projectId`, holding `read` (as the token would). */
const projectKey = (): AuthContext => ({
  ...session(),
  orgRole: OrgRole.OWNER,
  permissions: Permission.PROJECT_READ | Permission.ITEM_READ | Permission.COMMENT_READ,
  basePermissions: Permission.PROJECT_READ | Permission.ITEM_READ | Permission.COMMENT_READ,
  isApiKey: true,
  scopes: ["read"],
  projectScope: [projectId],
});
/** A `time:read` key: it reads the activity feed's time half, and the avatar endpoint would refuse it. */
const timeKey = (): AuthContext => ({
  ...session(),
  orgRole: OrgRole.OWNER,
  permissions: Permission.TIME_READ,
  basePermissions: Permission.TIME_READ,
  isApiKey: true,
  scopes: ["time:read"],
});

const bytesOf = (dataUri: string) => Buffer.from(dataUri.split(",")[1], "base64");

type Json = Record<string, unknown>;
type Handler = (req: NextRequest, ctx: { params: Promise<never> }) => Promise<Response>;
async function call(
  handler: Handler,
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
  const stored = PNG[userId];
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

/** Make the membership lookup inside `avatarSrcs` fail, for the length of `fn`. */
async function withFailingLookup(fn: () => Promise<void>) {
  const real = prismaUnfiltered.orgMember.findMany.bind(prismaUnfiltered.orgMember);
  const spy = vi.spyOn(prismaUnfiltered.orgMember, "findMany").mockImplementation(((args: { select?: unknown }) =>
    JSON.stringify(args?.select) === '{"userId":true}' ? Promise.reject(new Error("forced")) : real(args as never)) as never);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await fn();
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
    warn.mockRestore();
  }
}

type Person = { id: string; avatarUrl: string | null };

beforeAll(async () => {
  orgSlug = `avu-${stamp}`;
  orgId = (await prisma.organization.create({ data: { name: `avu ${stamp}`, slug: orgSlug } })).id;
  const mk = async (name: string) => {
    const png = noisePngDataUri(64);
    const id = (await prisma.user.create({ data: { email: `${name}-${stamp}@avu.test`, displayName: name, avatarUrl: png } })).id;
    PNG[id] = png;
    return id;
  };
  holder = await mk("holder");
  viewer = await mk("viewer");
  offRoster = await mk("offroster");
  newcomer = await mk("newcomer");
  returning = await mk("returning");
  failing = await mk("failing");
  const om: Record<string, string> = {};
  for (const [userId, role] of [[holder, "MEMBER"], [viewer, "ADMIN"], [offRoster, "MEMBER"]] as const) {
    om[userId] = (await prisma.orgMember.create({ data: { orgId, userId, role, permissions: "0" } })).id;
  }
  // Removed earlier: adding them again reinstates this row.
  await prismaUnfiltered.orgMember.create({ data: { orgId, userId: returning, role: "MEMBER", permissions: "0", removedAt: new Date() } });

  const key = `AV${stamp.slice(0, 4).toUpperCase()}`;
  projectId = (await prisma.project.create({ data: { orgId, name: `avu ${stamp}`, key } })).id;
  // offRoster works only here, so a key scoped to `projectId` cannot see them.
  otherProjectId = (await prisma.project.create({ data: { orgId, name: `avu2 ${stamp}`, key: `${key}X` } })).id;
  await prisma.projectMember.create({ data: { projectId, orgMemberId: om[holder], role: "MANAGER" } });
  await prisma.projectMember.create({ data: { projectId, orgMemberId: om[viewer], role: "MEMBER" } });
  await prisma.projectMember.create({ data: { projectId: otherProjectId, orgMemberId: om[offRoster], role: "MEMBER" } });

  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  await prisma.workflowStatus.create({ data: { orgId, projectId, key: "todo", name: "To Do", category: "TODO" } });
  itemId = (await prisma.workItem.create({
    data: {
      orgId, projectId, workItemTypeId: typeId, createdById: holder, assigneeId: holder,
      title: "item 1", description: "", columnKey: "todo", ticketNumber: 1,
    },
  })).id;
  await prisma.workItemAssignee.create({ data: { workItemId: itemId, userId: holder, sortOrder: 0 } });

  // Activity: one by a roster user, one by someone off the key's roster.
  await prisma.activity.create({ data: { orgId, workItemId: itemId, userId: holder, action: "updated" } });
  await prisma.activity.create({ data: { orgId, workItemId: itemId, userId: offRoster, action: "updated" } });
  // The key's owner's own hours: a time:read key always reads its owner's time.
  await prisma.timeEntry.create({ data: { orgId, userId: viewer, date: new Date("2026-01-05"), hours: 2, status: "SUBMITTED" } });

  // PM comments on the project itself.
  await prisma.comment.create({ data: { orgId, subjectType: "project", subjectId: projectId, authorId: holder, content: "pm by holder" } });
  await prisma.comment.create({ data: { orgId, subjectType: "project", subjectId: projectId, authorId: offRoster, content: "pm by offroster" } });

  intervalId = (await prisma.interval.create({
    data: { orgId, projectId, number: 1, name: "Sprint 1", startDate: new Date("2026-01-01"), endDate: new Date("2026-01-14") },
  })).id;
  await prisma.intervalCapacity.create({ data: { intervalId, userId: holder, capacity: 3 } });

  await prisma.deliverable.create({ data: { orgId, projectId, code: `CDRL-A900`, title: "seeded", ownerUserId: holder } });

  docId = (await prisma.document.create({
    data: {
      orgId, projectId, workItemId: itemId, uploadedById: holder, title: "spec", storageKey: `k/${stamp}`,
      filename: "spec.bin", contentType: "application/octet-stream", size: 1, status: "UPLOADED",
    },
  })).id;
  await prisma.comment.create({ data: { orgId, subjectType: "document", subjectId: docId, authorId: holder, content: "doc note" } });
  await prisma.documentShare.create({ data: { orgId, documentId: docId, userId: holder, grantedById: viewer } });

  feedbackId = (await prisma.feedbackItem.create({ data: { orgId, authorId: holder, title: "a request" } })).id;
  await prisma.comment.create({ data: { orgId, subjectType: FEEDBACK_SUBJECT, subjectId: feedbackId, authorId: holder, content: "fb by holder" } });

  dmId = (await prisma.chatChannel.create({
    data: { orgId, kind: "DM", createdById: viewer, dmKey: [viewer, holder].sort().join(":") },
  })).id;
  for (const userId of [viewer, holder]) await prisma.chatChannelMember.create({ data: { channelId: dmId, userId } });
});

afterAll(async () => {
  const users = [holder, viewer, offRoster, newcomer, returning, failing];
  await prisma.chatChannelMember.deleteMany({ where: { channel: { orgId } } }).catch(() => undefined);
  await prisma.chatChannel.deleteMany({ where: { orgId } }).catch(() => undefined);
  await prisma.comment.deleteMany({ where: { orgId } });
  await prisma.documentShare.deleteMany({ where: { orgId } });
  await prisma.document.deleteMany({ where: { orgId } });
  await prisma.feedbackItem.deleteMany({ where: { orgId } });
  await prisma.deliverable.deleteMany({ where: { orgId } });
  await prisma.timeEntry.deleteMany({ where: { orgId } });
  await prisma.activity.deleteMany({ where: { orgId } });
  await prisma.workItem.deleteMany({ where: { orgId } });
  await prisma.project.deleteMany({ where: { orgId } });
  await prisma.workItemType.deleteMany({ where: { orgId } });
  await prismaUnfiltered.orgMember.deleteMany({ where: { orgId } });
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

describe("people", () => {
  type OrgMemberRow = { user: Person & { email?: string } };
  const userIn = (list: unknown, userId: string) => (list as OrgMemberRow[]).find((m) => m.user.id === userId)!.user;

  it("org GET: members[].user", async () => {
    const { body } = await call(org.GET, "", { orgId });
    expect(JSON.stringify(body)).not.toContain("data:image");
    await expectServed(userIn(body.members, holder).avatarUrl, holder);
    await expectServed(userIn(body.members, offRoster).avatarUrl, offRoster);
  });

  it("members POST (add) echoes a URL", async () => {
    const { status, body } = await call(members.POST, "/members", { orgId }, { method: "POST", body: { userId: newcomer, role: "MEMBER" } });
    expect(status).toBe(201);
    await expectServed((body.user as Person).avatarUrl, newcomer);
  });

  it("members POST (reinstate) echoes a URL", async () => {
    const { status, body } = await call(members.POST, "/members", { orgId }, { method: "POST", body: { userId: returning, role: "MEMBER" } });
    expect(status).toBe(201);
    await expectServed((body.user as Person).avatarUrl, returning);
  });

  it("members POST still answers 201 with the stored image when the avatar lookup fails", async () => {
    await withFailingLookup(async () => {
      const { status, body } = await call(members.POST, "/members", { orgId }, { method: "POST", body: { userId: failing, role: "MEMBER" } });
      expect(status).toBe(201);
      expect((body.user as Person).avatarUrl).toBe(PNG[failing]);
    });
  });

  it("member PUT (role change) echoes a URL", async () => {
    const row = await prisma.orgMember.findFirstOrThrow({ where: { orgId, userId: newcomer } });
    const { body } = await call(member.PUT, `/members/${row.id}`, { orgId, memberId: row.id }, { method: "PUT", body: { role: "VIEWER" } });
    await expectServed((body.user as Person).avatarUrl, newcomer);
  });

  type ProjectMemberRow = { orgMember: { user: Person & { email?: string } } };
  const pmUser = (body: Json, userId: string) =>
    (body.members as ProjectMemberRow[]).find((m) => m.orgMember.user.id === userId)!.orgMember.user;

  it("project GET: members[].orgMember.user", async () => {
    const { body } = await call(project.GET, `/projects/${projectId}`, { orgId, projectId });
    await expectServed(pmUser(body, holder).avatarUrl, holder);
  });

  it("project GET as a key without members:read: a URL it can fetch, and still no email", async () => {
    const ctx = projectKey();
    const { body } = await call(project.GET, `/projects/${projectId}`, { orgId, projectId }, { ctx });
    const user = pmUser(body, holder);
    expect(user.email).toBeUndefined();
    await expectServed(user.avatarUrl, holder, ctx);
  });

  it("project members GET", async () => {
    const { body } = await call(projectMembers.GET, `/projects/${projectId}/members`, { orgId, projectId });
    const row = (body as unknown as Array<{ userId: string; avatarUrl: string }>).find((m) => m.userId === holder)!;
    await expectServed(row.avatarUrl, holder);
  });

  type Cap = { userId: string; user: Person };
  it("sprint capacity GET", async () => {
    const { body } = await call(capacity.GET, `/projects/${projectId}/intervals/${intervalId}/capacity`, { orgId, projectId, intervalId });
    await expectServed((body as unknown as Cap[]).find((c) => c.userId === holder)!.user.avatarUrl, holder);
  });

  it("sprint capacity PUT echo", async () => {
    const { body } = await call(capacity.PUT, `/projects/${projectId}/intervals/${intervalId}/capacity`, { orgId, projectId, intervalId }, {
      method: "PUT", body: { entries: [{ userId: holder, capacity: 5 }] },
    });
    await expectServed((body as unknown as Cap[]).find((c) => c.userId === holder)!.user.avatarUrl, holder);
  });

  it("the Team page hands the table a URL", async () => {
    h.ctx = session();
    // Walk the server component: <Suspense><TeamPageContent/></Suspense>, then the TeamTable inside PageShell.
    const outer = TeamPage({ params: Promise.resolve({ orgSlug }) }) as ReactElement<{ children: ReactElement<{ params: unknown }> }>;
    const inner = outer.props.children;
    const shell = (await (inner.type as (p: unknown) => Promise<ReactElement<{ children: ReactNode[] }>>)(inner.props));
    const table = shell.props.children.find(
      (c): c is ReactElement<{ rows: Array<{ userId: string | null; avatarUrl: string | null }> }> =>
        !!c && typeof c === "object" && "props" in c && "rows" in (c.props as object),
    )!;
    await expectServed(table.props.rows.find((r) => r.userId === holder)!.avatarUrl, holder);
  });

  it("project cards: the managers' avatars (getActiveProjectsForOrg)", async () => {
    const rows = await getActiveProjectsForOrg(orgId);
    const card = rows.find((p) => p.id === projectId)!;
    expect(card.managers).toHaveLength(1);
    expect(Object.keys(card.managers[0]).sort()).toEqual(["avatarUrl", "displayName"]);
    await expectServed(card.managers[0].avatarUrl, holder);
  });
});

describe("activity", () => {
  type Row = { actor: Person };
  const actorOf = (body: Json, userId: string) => (body.data as Row[]).find((r) => r.actor.id === userId)?.actor;

  it("a session: each actor a URL", async () => {
    const { body } = await call(activity.GET, "/activity?sources=work", { orgId });
    await expectServed(actorOf(body, holder)?.avatarUrl, holder);
    await expectServed(actorOf(body, offRoster)?.avatarUrl, offRoster);
  });

  it("a time:read key: the stored value (it could not fetch the URL)", async () => {
    const { body } = await call(activity.GET, "/activity", { orgId }, { ctx: timeKey() });
    expect(actorOf(body, viewer)?.avatarUrl).toBe(PNG[viewer]);
  });

  it("a project-scoped key: a URL for its roster, the stored value off it", async () => {
    const ctx = projectKey();
    const { body } = await call(activity.GET, "/activity?sources=work", { orgId }, { ctx });
    await expectServed(actorOf(body, holder)?.avatarUrl, holder, ctx);
    expect(actorOf(body, offRoster)?.avatarUrl).toBe(PNG[offRoster]);
  });
});

describe("PM comments", () => {
  type Row = { authorId: string; authorAvatarUrl: string | null };
  const path = () => `/projects/${projectId}/pm-comments?subjectType=project&subjectId=${projectId}`;
  const by = (body: Json, userId: string) => (body as unknown as Row[]).find((c) => c.authorId === userId)!.authorAvatarUrl;

  it("a session: each author a URL", async () => {
    const { body } = await call(pmComments.GET, path(), { orgId, projectId });
    await expectServed(by(body, holder), holder);
    await expectServed(by(body, offRoster), offRoster);
  });

  it("a project-scoped key: a URL for its roster, the stored value off it", async () => {
    const ctx = projectKey();
    const { body } = await call(pmComments.GET, path(), { orgId, projectId }, { ctx });
    await expectServed(by(body, holder), holder, ctx);
    expect(by(body, offRoster)).toBe(PNG[offRoster]);
  });

  it("a key whose scopes lack `read`: the stored value", async () => {
    // No real scope grants COMMENT_READ without `read` (a time:read key gets a
    // 403 here), so the mask is set by hand to reach the avatar rule.
    const ctx: AuthContext = { ...projectKey(), projectScope: undefined, scopes: ["time:read"] };
    const { body } = await call(pmComments.GET, path(), { orgId, projectId }, { ctx });
    expect(by(body, holder)).toBe(PNG[holder]);
  });
});

describe("deliverables", () => {
  type D = { id: string; ownerUser: Person | null };
  let created = "";

  it("GET list", async () => {
    const { body } = await call(deliverables.GET, `/projects/${projectId}/deliverables`, { orgId, projectId });
    await expectServed((body as unknown as D[]).find((d) => d.ownerUser?.id === holder)!.ownerUser!.avatarUrl, holder);
  });

  it("POST echo", async () => {
    const { body } = await call(deliverables.POST, `/projects/${projectId}/deliverables`, { orgId, projectId }, {
      method: "POST", body: { title: "new one", ownerUserId: holder },
    });
    created = (body as unknown as D).id;
    await expectServed((body as unknown as D).ownerUser!.avatarUrl, holder);
  });

  it("PATCH echo", async () => {
    const { body } = await call(deliverable.PATCH, `/projects/${projectId}/deliverables/${created}`, { orgId, projectId, deliverableId: created }, {
      method: "PATCH", body: { title: "renamed" },
    });
    await expectServed((body as unknown as D).ownerUser!.avatarUrl, holder);
  });
});

describe("files", () => {
  type Doc = { id: string; uploadedBy: Person };
  const uploaderOf = (list: unknown) => (list as Doc[]).find((d) => d.id === docId)!.uploadedBy;

  it("org documents list", async () => {
    const { body } = await call(orgDocs.GET, "/documents", { orgId });
    await expectServed(uploaderOf(body).avatarUrl, holder);
  });

  it("project documents list", async () => {
    const { body } = await call(projectDocs.GET, `/projects/${projectId}/documents`, { orgId, projectId });
    await expectServed(uploaderOf(body).avatarUrl, holder);
  });

  it("document GET", async () => {
    const { body } = await call(doc.GET, `/documents/${docId}`, { orgId, docId });
    await expectServed((body.uploadedBy as Person).avatarUrl, holder);
  });

  it("document PATCH echo", async () => {
    const { body } = await call(doc.PATCH, `/documents/${docId}`, { orgId, docId }, { method: "PATCH", body: { title: "spec v2" } });
    await expectServed((body.uploadedBy as Person).avatarUrl, holder);
  });

  it("attachments GET", async () => {
    const { body } = await call(attachments.GET, `/projects/${projectId}/work-items/${itemId}/attachments`, { orgId, projectId, itemId });
    await expectServed(uploaderOf(body).avatarUrl, holder);
  });

  it("attachments POST echo", async () => {
    const { status, body } = await call(attachments.POST, `/projects/${projectId}/work-items/${itemId}/attachments`, { orgId, projectId, itemId }, {
      method: "POST", body: { filename: "note.txt", contentType: "text/plain", dataBase64: "aGVsbG8=" },
    });
    expect(status).toBe(201);
    await expectServed((body.uploadedBy as Person).avatarUrl, viewer);
  });

  type DocComment = { author: Person };
  it("document comments GET", async () => {
    const { body } = await call(docComments.GET, `/documents/${docId}/comments`, { orgId, docId });
    await expectServed((body as unknown as DocComment[]).find((c) => c.author.id === holder)!.author.avatarUrl, holder);
  });

  it("document comments POST echo", async () => {
    const { status, body } = await call(docComments.POST, `/documents/${docId}/comments`, { orgId, docId }, { method: "POST", body: { content: "hi" } });
    expect(status).toBe(201);
    await expectServed((body as unknown as DocComment).author.avatarUrl, viewer);
  });

  type Share = { user: Person; grantedBy: Person };
  it("shares GET: the person and who granted it", async () => {
    const { body } = await call(shares.GET, `/documents/${docId}/shares`, { orgId, docId });
    const row = (body as unknown as Share[]).find((s) => s.user.id === holder)!;
    await expectServed(row.user.avatarUrl, holder);
    await expectServed(row.grantedBy.avatarUrl, viewer);
  });

  it("shares POST echo", async () => {
    const { status, body } = await call(shares.POST, `/documents/${docId}/shares`, { orgId, docId }, { method: "POST", body: { userId: offRoster } });
    expect(status).toBe(201);
    await expectServed((body as unknown as Share).user.avatarUrl, offRoster);
    await expectServed((body as unknown as Share).grantedBy.avatarUrl, viewer);
  });
});

describe("feedback comments", () => {
  type C = { id: string; author: Person | null };
  let mine = "";
  const one = (path: string) => `/feedback/${feedbackId}/comments${path}`;

  it("list", async () => {
    const { body } = await call(fbComments.GET, one(""), { orgId, feedbackId });
    await expectServed((body as unknown as C[]).find((c) => c.author?.id === holder)!.author!.avatarUrl, holder);
  });

  it("create echo", async () => {
    const { status, body } = await call(fbComments.POST, one(""), { orgId, feedbackId }, { method: "POST", body: { content: "first" } });
    expect(status).toBe(201);
    mine = (body as unknown as C).id;
    await expectServed((body as unknown as C).author!.avatarUrl, viewer);
  });

  it("PATCH with unchanged words echoes a URL", async () => {
    const { body } = await call(fbComment.PATCH, one(`/${mine}`), { orgId, feedbackId, commentId: mine }, { method: "PATCH", body: { content: "first" } });
    await expectServed((body as unknown as C).author!.avatarUrl, viewer);
  });

  it("PATCH (edit) echoes a URL", async () => {
    const { body } = await call(fbComment.PATCH, one(`/${mine}`), { orgId, feedbackId, commentId: mine }, { method: "PATCH", body: { content: "second" } });
    await expectServed((body as unknown as C).author!.avatarUrl, viewer);
  });

  it("PATCH (staff: pin as official) echoes a URL", async () => {
    const { body } = await call(fbComment.PATCH, one(`/${mine}`), { orgId, feedbackId, commentId: mine }, { method: "PATCH", body: { official: true } });
    await expectServed((body as unknown as C).author!.avatarUrl, viewer);
  });

  it("revisions: who edited", async () => {
    const { body } = await call(fbRevisions.GET, one(`/${mine}/revisions`), { orgId, feedbackId, commentId: mine });
    await expectServed((body as unknown as Array<{ editedBy: Person }>)[0].editedBy.avatarUrl, viewer);
  });
});

describe("chat", () => {
  it("channels list: a DM's other participant", async () => {
    const { body } = await call(channels.GET, "/chat/channels", { orgId });
    const dm = (body.channels as Array<{ id: string; otherParticipants: Person[] }>).find((c) => c.id === dmId)!;
    await expectServed(dm.otherParticipants.find((p) => p.id === holder)!.avatarUrl, holder);
  });

  it("channel GET: members[].user", async () => {
    const { body } = await call(channel.GET, `/chat/channels/${dmId}`, { orgId, channelId: dmId });
    const m = (body.members as Array<{ userId: string; user: Person }>).find((x) => x.userId === holder)!;
    await expectServed(m.user.avatarUrl, holder);
  });

  it("channel members GET", async () => {
    const { body } = await call(channelMembers.GET, `/chat/channels/${dmId}/members`, { orgId, channelId: dmId });
    const m = (body as unknown as Array<{ userId: string; avatarUrl: string }>).find((x) => x.userId === holder)!;
    await expectServed(m.avatarUrl, holder);
  });
});
