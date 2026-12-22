// @vitest-environment node
//
// A notification about a work item or a program-management (PM register)
// item reaches only people who can read that item, judged as the RECIPIENT,
// with the same check the item's own page makes (its permission, any policy
// that denies it, and the project's team scoping), on every channel at once:
// the bell (the notification row), live updates, web push, Teams, Slack and
// email.
// Driven through the real routes that notify: a work-item comment that
// @mentions, an assignment, and a PM-register comment that @mentions. The
// positive control on each: a member who can read it, in the same request,
// gets everything. When the item can't be told, nothing is sent, and a check
// that fails is logged.
//
// A meeting invitation is judged the way the meeting's own page judges it
// (canReadMeeting): its project's visibility and MEETING_READ, or MEETING_READ
// alone for a meeting under no project. Anything else that names a project
// (a plugin's notification, say) is held to that project's visibility.
//
// A mention in a note follows who can read the note (canReadNote): NOTE_READ,
// and for a private note, being its author.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { sealSecret } from "@/lib/crypto/vault";

process.env.SSO_VAULT_KEY = Buffer.alloc(32, 11).toString("base64");
delete process.env.SSO_VAULT_KEYS;
delete process.env.SSO_VAULT_ACTIVE_KID;

const h = vi.hoisted(() => ({ ctx: null as unknown, pushed: [] as string[], teams: [] as string[] }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/notifications/push", () => ({
  pushToUser: async (userId: string) => {
    h.pushed.push(userId);
  },
}));
// Teams is counted where the notification hands it over, not by its outbox
// rows: other test files drain the Teams outbox for every org on the shared
// database, and that drain deletes the conversations of an org with no Teams
// tenant (like this one) while these tests run. The real queue still runs.
vi.mock("@/lib/integrations/microsoft/teams-app/outbox.server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/integrations/microsoft/teams-app/outbox.server")>();
  return {
    ...real,
    queueTeamsNotification: async (n: Parameters<typeof real.queueTeamsNotification>[0]) => {
      if (n.relatedType === "work_item") h.teams.push(n.userId);
      return real.queueTeamsNotification(n);
    },
  };
});

// The note routes embed what they save; no model is needed to tell who hears of it.
vi.mock("@/lib/rag/embed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rag/embed")>()),
  storeEmbedding: async () => undefined,
}));

// The attendee route asks for a calendar push after it answers; there is no
// calendar here, and it would race the org's deletion at the end.
vi.mock("@/lib/integrations/microsoft/calendar-sync.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/integrations/microsoft/calendar-sync.server")>()),
  syncMeetingSoon: () => undefined,
}));

const { POST: comment } = await import("@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/comments/route");
const { PATCH: patchItem } = await import("@/app/api/v1/orgs/[orgId]/work-items/[itemId]/route");
const { POST: pmComment } = await import("@/app/api/v1/orgs/[orgId]/projects/[projectId]/pm-comments/route");
const { POST: addAttendee } = await import("@/app/api/v1/orgs/[orgId]/meetings/[meetingId]/attendees/route");
const { POST: postNote } = await import("@/app/api/v1/orgs/[orgId]/notes/route");
const { GET: getNote, PUT: putNote } = await import("@/app/api/v1/orgs/[orgId]/notes/[noteId]/route");
const { getBus } = await import("@/lib/realtime/bus");
const { createNotification } = await import("@/lib/notifications/create");
const { topics } = await import("@/lib/realtime/topics");

const stamp = Math.random().toString(36).slice(2, 8);
let orgId = "", projectId = "", openProjectId = "", typeId = "";
let owner = "", insider = "", outsider = "";
const users: string[] = [];
const published: string[] = [];

beforeAll(async () => {
  const mk = async (n: string) => {
    // A real-looking address: email notifications refuse test domains.
    const u = await prisma.user.create({ data: { email: `${n}-${stamp}-${crypto.randomUUID().slice(0, 8)}@example.com`, displayName: n } });
    users.push(u.id);
    return u.id;
  };
  [owner, insider, outsider] = await Promise.all(["owner", "insider", "outsider"].map(mk));
  orgId = (await prisma.organization.create({ data: { name: `vis ${stamp}`, slug: `vis-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: owner, role: "OWNER", permissions: "0" } });
  const insiderMember = await prisma.orgMember.create({ data: { orgId, userId: insider, role: "MEMBER", permissions: "0" } });
  await prisma.orgMember.create({ data: { orgId, userId: outsider, role: "MEMBER", permissions: "0" } });

  const key = `VS${stamp.slice(0, 3).toUpperCase()}`;
  projectId = (await prisma.project.create({ data: { orgId, name: "Restricted", key, teamScopedAccess: true } })).id;
  openProjectId = (await prisma.project.create({ data: { orgId, name: "Open", key: `${key}O` } })).id;
  await prisma.projectMember.create({ data: { projectId, orgMemberId: insiderMember.id } });
  await ensureFixtureStatuses(projectId);
  await ensureFixtureStatuses(openProjectId);
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: { endsWith: ".task" } } })).id;

  // Every channel switched on for both members: Teams chats that take
  // assignments and mentions, and Slack connected for the org.
  for (const [userId, n] of [[insider, "in"], [outsider, "out"]] as const) {
    await prisma.teamsConversation.create({
      data: { orgId, userId, tenantId: "t", serviceUrl: "https://smba.example/", conversationId: `a:${n}-${stamp}`, notifyTypes: ["assigned", "mentioned"] },
    });
  }
  await prisma.slackInstallation.create({
    data: { orgId, teamId: `T${stamp.toUpperCase()}`, teamName: "W", scopes: [], installedById: owner, publicOrigin: "https://cosmos.example.com" },
  });
  // Email: the org's own sender, the switch on before any notification, and
  // both members opted in to both types.
  await prisma.orgEmailSettings.create({ data: { orgId, enabled: true, fromAddress: "n@vis.example", apiKey: { sealed: sealSecret("re_vis") } } });
  await prisma.emailNotifySettings.create({ data: { orgId, enabled: true, enabledAt: new Date(Date.now() - 60_000), publicOrigin: "https://cosmos.example.com" } });
  for (const userId of [insider, outsider]) await optInToEmail(userId);

  const bus = getBus();
  const real = bus.publish.bind(bus);
  vi.spyOn(bus, "publish").mockImplementation(async (topic, type, data) => {
    published.push(topic);
    return real(topic, type, data);
  });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

beforeEach(async () => {
  h.ctx = { userId: owner, orgId, orgRole: "OWNER", permissions: -1n, basePermissions: -1n, abacRules: [] } satisfies AuthContext;
  h.pushed.length = 0;
  h.teams.length = 0;
  published.length = 0;
  await prisma.notification.deleteMany({ where: { orgId } });
  await prisma.teamsOutbox.deleteMany({ where: { orgId } });
  await prisma.slackOutbox.deleteMany({ where: { orgId } });
  await prisma.emailNotifyOutbox.deleteMany({ where: { orgId } });
});

const item = (pid = projectId) =>
  createFixtureWorkItem({ orgId, projectId: pid, workItemTypeId: typeId, createdById: owner, title: "Hidden roadmap", columnKey: "todo" });
const json = (method: string, body: unknown) =>
  new NextRequest("http://localhost/x", { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

/** Opted in to both email types, a minute ago, at their current address. */
async function optInToEmail(userId: string) {
  const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const at = new Date(Date.now() - 60_000).toISOString();
  await prisma.emailNotifyPrefs.create({
    data: { orgId, userId, notifyTypes: ["assigned", "mentioned"], typeOnAt: { assigned: at, mentioned: at }, optedInEmail: email.toLowerCase(), unsubscribeKey: "k" },
  });
}

/** Everything that reached `userId`, on every channel. */
async function reached(userId: string) {
  return {
    bell: await prisma.notification.count({ where: { orgId, userId } }),
    live: published.filter((t) => t === topics.user(userId)).length,
    push: h.pushed.filter((u) => u === userId).length,
    teams: h.teams.filter((u) => u === userId).length,
    slack: await prisma.slackOutbox.count({ where: { orgId, userId } }),
    email: await prisma.emailNotifyOutbox.count({ where: { orgId, userId } }),
  };
}
/** Another org member, with a role and any policy, and every channel switched on. */
async function member(name: string, role: string, abacRules: unknown[] = []) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}-${crypto.randomUUID().slice(0, 8)}@example.com`, displayName: name } });
  users.push(u.id);
  await prisma.orgMember.create({ data: { orgId, userId: u.id, role: role as "MEMBER", permissions: "0", abacRules: abacRules as never } });
  await optInToEmail(u.id);
  await prisma.teamsConversation.create({
    data: { orgId, userId: u.id, tenantId: "t", serviceUrl: "https://smba.example/", conversationId: `a:${name}-${stamp}`, notifyTypes: ["assigned", "mentioned"] },
  });
  return u.id;
}
const NOTHING = { bell: 0, live: 0, push: 0, teams: 0, slack: 0, email: 0 };
const ONCE = { bell: 1, live: 1, push: 1, teams: 1, slack: 1, email: 1 };

describe("notifications about a team-scoped project (e2e DB)", () => {
  it("an @mention in a work-item comment reaches the member on the project, and nobody outside it", async () => {
    const it1 = await item();
    const res = await comment(json("POST", { content: `<@${insider}> and <@${outsider}>, look` }), {
      params: Promise.resolve({ orgId, projectId, itemId: it1.id }),
    });
    expect(res.status).toBe(201);
    expect(await reached(insider)).toEqual(ONCE);
    expect(await reached(outsider)).toEqual(NOTHING);
  });

  it("an assignment reaches nobody outside the project; the same assignment to a member reaches them", async () => {
    const a = await item();
    expect((await patchItem(json("PATCH", { assigneeId: outsider }), { params: Promise.resolve({ orgId, itemId: a.id }) })).status).toBe(200);
    expect(await prisma.workItem.findUniqueOrThrow({ where: { id: a.id }, select: { assigneeId: true } })).toEqual({ assigneeId: outsider });
    expect(await reached(outsider)).toEqual(NOTHING);

    const b = await item();
    expect((await patchItem(json("PATCH", { assigneeId: insider }), { params: Promise.resolve({ orgId, itemId: b.id }) })).status).toBe(200);
    expect(await reached(insider)).toEqual(ONCE);
  });

  it("an @mention on a PM register item reaches the member on the project, and nobody outside it", async () => {
    const res = await pmComment(json("POST", { subjectType: "project", subjectId: projectId, content: `<@${insider}> <@${outsider}>` }), {
      params: Promise.resolve({ orgId, projectId }),
    });
    expect(res.status).toBe(201);
    // PM comments aren't work items, so Teams and Slack don't carry them; the bell, live and push do.
    expect(await reached(insider)).toEqual({ ...NOTHING, bell: 1, live: 1, push: 1 });
    expect(await reached(outsider)).toEqual(NOTHING);
  });

  it("in a project open to everyone, the same mention reaches both", async () => {
    const open = await item(openProjectId);
    const res = await comment(json("POST", { content: `<@${insider}> <@${outsider}>` }), {
      params: Promise.resolve({ orgId, projectId: openProjectId, itemId: open.id }),
    });
    expect(res.status).toBe(201);
    expect(await reached(insider)).toEqual(ONCE);
    expect(await reached(outsider)).toEqual(ONCE);
  });

  it("someone added to the project starts hearing about it", async () => {
    const x = await item();
    const m = await prisma.orgMember.findFirstOrThrow({ where: { orgId, userId: outsider } });
    await prisma.projectMember.create({ data: { projectId, orgMemberId: m.id } });
    try {
      await comment(json("POST", { content: `<@${outsider}>` }), { params: Promise.resolve({ orgId, projectId, itemId: x.id }) });
      expect(await reached(outsider)).toEqual(ONCE);
    } finally {
      await prisma.projectMember.deleteMany({ where: { projectId, orgMemberId: m.id } });
    }
  });

  it("someone a policy forbids reading a project's items hears nothing about them, on any channel", async () => {
    const denied = await member("denied", "MEMBER", [
      { effect: "deny", actions: ["ITEM_READ"], conditions: [{ attr: "projectId", op: "eq", value: openProjectId }] },
    ]);
    const x = await item(openProjectId);
    const res = await comment(json("POST", { content: `<@${denied}> <@${insider}> the plan` }), {
      params: Promise.resolve({ orgId, projectId: openProjectId, itemId: x.id }),
    });
    expect(res.status).toBe(201);
    expect(await reached(insider)).toEqual(ONCE);
    expect(await reached(denied)).toEqual(NOTHING);
  });

  it("someone whose role can't read work items (a billing admin) hears nothing about one, even in an open project", async () => {
    const billing = await member("billing", "BILLING_ADMIN");
    const x = await item(openProjectId);
    await comment(json("POST", { content: `<@${billing}> <@${insider}>` }), { params: Promise.resolve({ orgId, projectId: openProjectId, itemId: x.id }) });
    expect(await reached(insider)).toEqual(ONCE);
    expect(await reached(billing)).toEqual(NOTHING);
  });

  it("a PM register mention reaches only people who can read that register item (a guest can't read the project's page)", async () => {
    const guest = await member("guest", "GUEST");
    const res = await pmComment(json("POST", { subjectType: "project", subjectId: openProjectId, content: `<@${guest}> <@${insider}>` }), {
      params: Promise.resolve({ orgId, projectId: openProjectId }),
    });
    expect(res.status).toBe(201);
    expect(await reached(insider)).toEqual({ ...NOTHING, bell: 1, live: 1, push: 1 });
    expect(await reached(guest)).toEqual(NOTHING);
  });

  it("sends nothing when it can't tell which item it's about, and logs the caller's mistake", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const base = { orgId, userId: insider, type: "comment.mentioned", title: "Mentioned" };
    // A PM register item with no project named,
    expect(await createNotification({ ...base, relatedType: "pm_risk", relatedId: crypto.randomUUID() })).toBeNull();
    // one naming a project that doesn't exist,
    expect(await createNotification({ ...base, relatedType: "pm_project", relatedId: openProjectId, projectId: crypto.randomUUID() })).toBeNull();
    // one that isn't in the project it names (one the recipient can see),
    expect(await createNotification({ ...base, relatedType: "pm_project", relatedId: openProjectId, projectId })).toBeNull();
    // and a work item with no id, or one that isn't there.
    expect(await createNotification({ ...base, relatedType: "work_item" })).toBeNull();
    expect(await createNotification({ ...base, relatedType: "work_item", relatedId: crypto.randomUUID() })).toBeNull();
    expect(await reached(insider)).toEqual(NOTHING);
    expect(warned.mock.calls.flat().join(" ")).toMatch(/pm_risk.*no project/);
    // Positive control: the same call, complete, goes through.
    expect(await createNotification({ ...base, relatedType: "pm_project", relatedId: projectId, projectId })).not.toBeNull();
    warned.mockRestore();
  });

  it("a check that fails sends nothing and is logged, never swallowed by a caller", async () => {
    const x = await item(openProjectId);
    const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = vi.spyOn(prisma.workItem, "findFirst").mockRejectedValueOnce(new Error("database went away"));
    expect(
      await createNotification({ orgId, userId: insider, type: "work_item.assigned", title: "Assigned", relatedType: "work_item", relatedId: x.id }),
    ).toBeNull();
    expect(db).toHaveBeenCalled();
    expect(failed.mock.calls.flat().join(" ")).toContain("database went away");
    expect(await reached(insider)).toEqual(NOTHING);
    db.mockRestore();
    failed.mockRestore();
  });
});

describe("meeting and other non-item notifications (e2e DB)", () => {
  const meeting = (pid: string | null) =>
    prisma.syncMeeting.create({ data: { orgId, projectId: pid, title: "Hidden planning", meetingDate: new Date(), createdById: owner } });
  const invite = (meetingId: string, userId: string) =>
    addAttendee(json("POST", { userId }), { params: Promise.resolve({ orgId, meetingId }) });
  // Only work items go to Teams and Slack; the bell, live updates and push carry the rest.
  const BELL_LIVE_PUSH = { ...NOTHING, bell: 1, live: 1, push: 1 };

  it("an invitation to a meeting in a team-scoped project reaches the attendee on the project, and nobody outside it", async () => {
    const m = await meeting(projectId);
    expect((await invite(m.id, outsider)).status).toBe(201);
    expect((await invite(m.id, insider)).status).toBe(201);
    // Both were added; only the one who can read the meeting was told.
    expect(await prisma.meetingAttendee.count({ where: { meetingId: m.id, userId: { in: [insider, outsider] } } })).toBe(2);
    expect(await reached(insider)).toEqual(BELL_LIVE_PUSH);
    expect(await reached(outsider)).toEqual(NOTHING);
  });

  it("an invitation to a meeting under no project reaches a member, and not a role that can't read meetings", async () => {
    const billing = await member("billing-mtg", "BILLING_ADMIN");
    const m = await meeting(null);
    expect((await invite(m.id, billing)).status).toBe(201);
    expect((await invite(m.id, outsider)).status).toBe(201);
    expect(await reached(outsider)).toEqual(BELL_LIVE_PUSH);
    expect(await reached(billing)).toEqual(NOTHING);
  });

  it("someone a policy forbids reading a project's meetings hears nothing about one", async () => {
    const denied = await member("denied-mtg", "MEMBER", [
      { effect: "deny", actions: ["MEETING_READ"], conditions: [{ attr: "projectId", op: "eq", value: openProjectId }] },
    ]);
    const m = await meeting(openProjectId);
    expect((await invite(m.id, denied)).status).toBe(201);
    expect((await invite(m.id, insider)).status).toBe(201);
    expect(await reached(insider)).toEqual(BELL_LIVE_PUSH);
    expect(await reached(denied)).toEqual(NOTHING);
  });

  it("judges a meeting by its own project, never one the caller names, and sends nothing about a meeting it can't find", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const hidden = await meeting(projectId);
    const base = { orgId, userId: outsider, type: "meeting.invited", title: "Invited", relatedType: "meeting" };
    // The caller naming an open project doesn't open a restricted meeting.
    expect(await createNotification({ ...base, relatedId: hidden.id, projectId: openProjectId })).toBeNull();
    // No id, a malformed one, and one that isn't a meeting in this org.
    expect(await createNotification({ ...base })).toBeNull();
    expect(await createNotification({ ...base, relatedId: "not-a-uuid" })).toBeNull();
    expect(await createNotification({ ...base, relatedId: crypto.randomUUID() })).toBeNull();
    expect(await reached(outsider)).toEqual(NOTHING);
    expect(warned.mock.calls.flat().join(" ")).toMatch(/meeting\.invited about meeting not sent/);
    // Positive control: the same call about a meeting they can read goes through.
    const open = await meeting(openProjectId);
    expect(await createNotification({ ...base, relatedId: open.id })).not.toBeNull();
    warned.mockRestore();
  });

  it("anything else that names a project (a plugin's notification) is held to that project", async () => {
    const base = { orgId, type: "plugin.alert", title: "Over budget", relatedType: "plugin_thing", relatedId: crypto.randomUUID(), projectId };
    expect(await createNotification({ ...base, userId: outsider })).toBeNull();
    expect(await createNotification({ ...base, userId: insider })).not.toBeNull();
    expect(await reached(outsider)).toEqual(NOTHING);
    expect(await reached(insider)).toEqual(BELL_LIVE_PUSH);
  });
});

describe("note mentions (e2e DB)", () => {
  const BELL_LIVE_PUSH = { ...NOTHING, bell: 1, live: 1, push: 1 };
  const create = async (visibility: string, content: string) => {
    const res = await postNote(json("POST", { title: "Planning notes", content, visibility }), { params: Promise.resolve({ orgId }) });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const edit = async (noteId: string, content: string) =>
    expect((await putNote(json("PUT", { content }), { params: Promise.resolve({ orgId, noteId }) })).status).toBe(200);
  /** Notices anywhere in the org whose text carries `marker`. */
  const carrying = (marker: string) => prisma.notification.count({ where: { orgId, body: { contains: marker } } });

  it("a mention notice follows who can read the note, on create", async () => {
    await create("PRIVATE", `<@${insider}> first-marker`);
    expect(await reached(insider)).toEqual(NOTHING);
    expect(await carrying("first-marker")).toBe(0);

    // Positive control: the same mention in a note the org can read.
    await create("ORG", `<@${insider}> second-marker`);
    expect(await reached(insider)).toEqual(BELL_LIVE_PUSH);
    expect(await carrying("second-marker")).toBe(1);
  });

  it("a mention notice follows who can read the note, on edit", async () => {
    const own = await create("PRIVATE", "draft");
    await edit(own, `draft, <@${insider}> third-marker`);
    expect(await reached(insider)).toEqual(NOTHING);
    expect(await carrying("third-marker")).toBe(0);

    const shared = await create("PROJECT", "draft");
    await edit(shared, `draft, <@${insider}> fourth-marker`);
    expect(await reached(insider)).toEqual(BELL_LIVE_PUSH);
    expect(await carrying("fourth-marker")).toBe(1);
  });

  it("a member whose role can't read notes hears nothing about one the org can read", async () => {
    const billing = await member("billing-note", "BILLING_ADMIN");
    await create("ORG", `<@${billing}> <@${insider}> fifth-marker`);
    expect(await reached(billing)).toEqual(NOTHING);
    expect(await reached(insider)).toEqual(BELL_LIVE_PUSH);
    expect(await prisma.notification.count({ where: { orgId, userId: billing } })).toBe(0);
  });

  it("the note's own page lets in the same people its mention notices reach", async () => {
    const own = await create("PRIVATE", "draft");
    const shared = await create("ORG", "draft");
    const asInsider = { userId: insider, orgId, orgRole: "MEMBER", permissions: -1n, basePermissions: -1n, abacRules: [] } satisfies AuthContext;
    const open = async (noteId: string) => (await getNote(json("GET", undefined), { params: Promise.resolve({ orgId, noteId }) })).status;
    // The author reads both.
    expect([await open(own), await open(shared)]).toEqual([200, 200]);
    h.ctx = asInsider;
    expect([await open(own), await open(shared)]).toEqual([404, 200]);
  });

  it("sends nothing about a note it can't find", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const base = { orgId, userId: insider, type: "note.mentioned", title: "Mentioned", relatedType: "note" };
    expect(await createNotification({ ...base })).toBeNull();
    expect(await createNotification({ ...base, relatedId: "not-a-uuid" })).toBeNull();
    expect(await createNotification({ ...base, relatedId: crypto.randomUUID() })).toBeNull();
    expect(await reached(insider)).toEqual(NOTHING);
    expect(warned.mock.calls.flat().join(" ")).toMatch(/note\.mentioned about note not sent/);
    // Positive control: the same call about a note they can read goes through.
    const readable = await prisma.note.create({ data: { orgId, authorId: owner, title: "Shared", visibility: "ORG" } });
    expect(await createNotification({ ...base, relatedId: readable.id })).not.toBeNull();
    warned.mockRestore();
  });
});
