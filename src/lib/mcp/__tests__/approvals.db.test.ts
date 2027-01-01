// @vitest-environment node
//
// What an app can only ask for: that asking changes nothing, that only its own
// person's browser can say yes, that what runs is what they saw, and that none
// of it can be reached another way.
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import { createTestSession } from "@/lib/testing/sessions";

process.env.SSO_VAULT_KEY ??= randomBytes(32).toString("base64");
const h = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => h.headers,
  cookies: async () => ({
    get: (name: string) => {
      const m = (h.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
      return m ? { name, value: m[1] } : undefined;
    },
  }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidateTag: () => undefined }));
const soon = vi.hoisted(() => vi.fn());
vi.mock("@/lib/integrations/microsoft/calendar-sync.server", async (orig) => ({ ...(await orig<object>()), syncMeetingSoon: soon }));
/** Every call the endpoint really ran, as it ran it. */
const ran = vi.hoisted(() => [] as { name: string; args: Record<string, unknown>; auth: { scopes?: string[]; permissions: bigint } }[]);
vi.mock("@/lib/ai/tool-executor", async (orig) => {
  const real = await orig<typeof import("@/lib/ai/tool-executor")>();
  return {
    ...real,
    executeTool: (...a: Parameters<typeof real.executeTool>) => {
      ran.push({ name: a[0], args: a[1], auth: a[2].auth });
      return real.executeTool(...a);
    },
  };
});

import { POST as answerRoute } from "@/app/api/approvals/[actionId]/route";
import { POST } from "@/app/api/mcp/route";
import { POST as mintRoute } from "@/app/api/v1/orgs/[orgId]/api-keys/route";
import { DELETE as restRemoveMember } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/members/route";
import { DELETE as restDelete } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/route";
import { revokeGrant } from "@/lib/auth/oauth/grants.server";
import { Permission as P } from "@/lib/rbac/permissions";
import { approvalView } from "../approvals.server";
import { MCP_TOOLS } from "../catalog";
import { ALL, connect, world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
let owner: { id: string }, member: { id: string }, other: { id: string };
let open: { id: string }, hidden: { id: string }, typeId: string;
const sessions = new Map<string, string>();
type Result = { isError?: boolean; content: { text: string }[] };

const item = async (title: string, projectId = open.id) =>
  (await createFixtureWorkItem({ orgId: w.org.id, projectId, title, columnKey: "todo", workItemTypeId: typeId, createdById: owner.id })).id;
const there = async (id: string) => (await prisma.workItem.count({ where: { id } })) === 1;

async function app(userId: string, scopes: string[] = ALL, projectIds: string[] = []) {
  const { token, grantId } = await w.token(userId, scopes, projectIds);
  const c = await connect(POST, token);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await c.callTool({ name, arguments: args }).catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }))) as unknown as Result;
    return { failed: r.isError === true, text: r.content[0].text, json: () => JSON.parse(r.content[0].text) };
  };
  return {
    call, grantId, token,
    names: async () => (await c.listTools()).tools.map((t) => t.name),
    ask: async (name: string, args: Record<string, unknown>) => {
      const r = await call(name, args);
      expect(r.failed, r.text).toBe(false);
      expect(r.json()).toMatchObject({ status: "approval_required", approvalUrl: expect.stringMatching(/^https:\/\/cosmos\.test\/approve\/[0-9a-f-]{36}$/) });
      return r.json().actionId as string;
    },
  };
}
const signIn = (userId: string | null) => { h.headers = new Headers(userId ? { cookie: `session=${sessions.get(userId)}` } : {}); };
const post = (body: unknown) => new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(body), headers: h.headers });
async function respond(userId: string | null, actionId: string, decision: "approve" | "deny" = "approve", seen?: string) {
  signIn(userId);
  const s = seen ?? (userId ? (await approvalView({ id: userId }, actionId))?.seen : undefined) ?? "0".repeat(64);
  const res = await answerRoute(post({ decision, seen: s }), { params: Promise.resolve({ actionId }) });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  w = await world();
  [owner, member, other] = [await w.person("OWNER"), await w.person("MEMBER"), await w.person("MEMBER")];
  for (const p of [owner, member, other]) sessions.set(p.id, await createTestSession({ userId: p.id }));
  [open, hidden] = [await w.project("APO"), await w.project("APH", true)];
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
});
afterAll(() => w.cleanup());
beforeEach(() => signIn(null));

describe("asking", () => {
  it("changes nothing until the person says yes in their own browser, then does exactly that", async () => {
    const id = await item("Old idea");
    const a = await app(owner.id);
    const action = await a.ask("delete_work_item", { itemId: id });
    expect(await there(id)).toBe(true);
    expect((await a.call("get_pending_action", { actionId: action })).json()).toMatchObject({ status: "PENDING" });

    signIn(owner.id);
    const view = (await approvalView(owner, action))!;
    expect(view).toMatchObject({ clientName: w.client.name, tool: "delete_work_item", targetCount: 1, status: "PENDING" });
    expect(view.targets[0].label).toContain("Old idea");

    expect(await respond(owner.id, action)).toMatchObject({ status: 200, body: { outcome: "done" } });
    expect(await there(id)).toBe(false);
    expect((await a.call("get_pending_action", { actionId: action })).json()).toEqual({ actionId: action, tool: "delete_work_item", status: "DONE", outcome: { deleted: true, id, ticketNumber: expect.any(Number) } });
    const trail = await prisma.auditLog.findMany({ where: { orgId: w.org.id, entityId: { in: [action, id] } } });
    expect(trail.map((t) => t.action)).toEqual(expect.arrayContaining(["mcp.action.pending", "mcp.action.approved", "assistant.work_item.deleted"]));
    expect(trail.find((t) => t.action === "assistant.work_item.deleted")!.metadata).toMatchObject({ via: "mcp", approvalId: action });
  });

  it("keeps no word of what it touched, only counts and ids", async () => {
    const note = await prisma.note.create({ data: { orgId: w.org.id, authorId: owner.id, title: "zzTitle", visibility: "PRIVATE" } });
    const a = await app(owner.id);
    const id = await item("zzItem");
    const asked = [
      await a.ask("share_note", { noteId: note.id, visibility: "ORG" }),
      await a.ask("bulk_update_work_items", { ids: [id], addLabels: ["zzlabel"] }),
      await a.ask("add_project_member", { projectId: hidden.id, userId: other.id }),
    ];
    for (const action of asked) {
      expect((await respond(owner.id, action)).body.outcome).toBe("done");
      const row = await prisma.mcpPendingAction.findUniqueOrThrow({ where: { id: action } });
      const told = (await a.call("get_pending_action", { actionId: action })).text;
      for (const text of [JSON.stringify(row.outcome), told]) expect(text).not.toMatch(/zz|MEMBER |APO-/);
    }
    expect((await a.call("get_pending_action", { actionId: asked[1] })).json().outcome).toEqual({ matched: 1, updated: 1, changedIds: [id], skippedIds: [] });
    await prisma.projectMember.deleteMany({ where: { projectId: hidden.id, orgMember: { userId: other.id } } });
  });

  it("can be turned down, and stays so", async () => {
    const id = await item("Keep me");
    const a = await app(owner.id);
    const action = await a.ask("delete_work_item", { itemId: id });
    expect((await respond(owner.id, action, "deny")).body).toEqual({ outcome: "denied" });
    expect((await respond(owner.id, action)).body).toEqual({ outcome: "answered" });
    expect(await there(id)).toBe(true);
    expect((await a.call("get_pending_action", { actionId: action })).json().status).toBe("DENIED");
  });

  it("keeps what was asked sealed", async () => {
    const a = await app(owner.id);
    const r = await a.call("bulk_update_work_items", { ids: [await item("Sealed")], addLabels: ["very-secret-label"] });
    expect(r.text).not.toContain("very-secret-label");
    const row = await prisma.mcpPendingAction.findUniqueOrThrow({ where: { id: r.json().actionId } });
    expect(JSON.stringify(row)).not.toContain("very-secret-label");
  });

  it("is what every deleting, bulk, sharing and membership tool does, and no other", () => {
    const asks = MCP_TOOLS.filter((t) => /^(delete|remove|share|unlink|bulk)_|^add_(project|team)_member$/.test(t.name));
    expect(asks.length).toBe(18);
    for (const t of MCP_TOOLS) expect(t.approval === true, t.name).toBe(asks.includes(t));
  });
});

describe("only the person who connected the app can answer", () => {
  it("not someone else, nobody signed out, nor the app's own token or a key beside their cookie", async () => {
    const id = await item("Not yours");
    const a = await app(owner.id);
    const action = await a.ask("delete_work_item", { itemId: id });
    expect((await respond(other.id, action)).status).toBe(404);
    signIn(other.id);
    expect(await approvalView(other, action)).toBeNull();
    expect((await respond(null, action)).status).toBe(401);
    for (const bearer of [a.token, await w.key(owner.id, ["mcp", "read", "items:write"])]) {
      h.headers = new Headers({ authorization: `Bearer ${bearer}`, cookie: `session=${sessions.get(owner.id)}` });
      expect((await answerRoute(post({ decision: "approve", seen: "0".repeat(64) }), { params: Promise.resolve({ actionId: action }) })).status).toBe(401);
    }
    expect(await there(id)).toBe(true);
  });

  it("and only while their session meets the org's sign-in rules", async () => {
    const id = await item("Behind MFA");
    const action = await (await app(owner.id)).ask("delete_work_item", { itemId: id });
    await prisma.orgSecuritySettings.create({ data: { orgId: w.org.id, mfaRequired: true } });
    await prisma.session.updateMany({ where: { userId: owner.id }, data: { authMethod: "password" } });
    try {
      expect((await respond(owner.id, action)).status).toBe(404);
    } finally {
      await prisma.orgSecuritySettings.delete({ where: { orgId: w.org.id } });
      await prisma.session.updateMany({ where: { userId: owner.id }, data: { authMethod: null } });
    }
    expect(await there(id)).toBe(true);
  });

  it("and another app, even the same person's, learns nothing of it", async () => {
    const action = await (await app(owner.id)).ask("delete_work_item", { itemId: await item("Mine") });
    expect((await (await app(owner.id)).call("get_pending_action", { actionId: action })).failed).toBe(true);
  });
});

describe("an approval", () => {
  it("is spent once, even by two clicks at the same moment", async () => {
    const action = await (await app(owner.id)).ask("bulk_update_work_items", { ids: [await item("Twice")], priority: "LOW" });
    signIn(owner.id);
    const seen = (await approvalView(owner, action))!.seen;
    const both = await Promise.all([respond(owner.id, action, "approve", seen), respond(owner.id, action, "approve", seen)]);
    expect(both.map((r) => r.body.outcome).sort()).toEqual(["answered", "done"]);
  });

  it("lapses, and says so once", async () => {
    const id = await item("Too late");
    const action = await (await app(owner.id)).ask("delete_work_item", { itemId: id });
    signIn(owner.id);
    const seen = (await approvalView(owner, action))!.seen;
    await prisma.mcpPendingAction.update({ where: { id: action }, data: { expiresAt: new Date(Date.now() - 1) } });
    for (let i = 0; i < 2; i++) expect((await respond(owner.id, action, "approve", seen)).body).toEqual({ outcome: "expired" });
    expect(await there(id)).toBe(true);
    expect(await prisma.auditLog.count({ where: { entityId: action, action: "mcp.action.expired" } })).toBe(1);
  });

  it("that nobody looks at again still leaves its audit row", async () => {
    const a = await app(owner.id);
    const id = await item("Forgotten");
    const action = await a.ask("delete_work_item", { itemId: id });
    await prisma.mcpPendingAction.update({ where: { id: action }, data: { expiresAt: new Date(Date.now() - 1) } });
    await a.ask("delete_work_item", { itemId: id });
    expect(await prisma.auditLog.count({ where: { entityId: action, action: "mcp.action.expired" } })).toBe(1);
  });

  it("is refused where the page can't name something, whatever the click says", async () => {
    const id = await item("Plain");
    const a = await app(owner.id);
    const action = await a.ask("bulk_update_work_items", { ids: [id], status: "No such status" });
    signIn(owner.id);
    expect((await approvalView(owner, action))!.problem).toContain("can't be approved");
    expect((await respond(owner.id, action)).body.outcome).toBe("failed");
    expect((await a.call("get_pending_action", { actionId: action })).json().status).toBe("PENDING");
  });

  it("says who and where a bulk change sends things, by a name the person may see", async () => {
    const sprint = await prisma.interval.create({ data: { orgId: w.org.id, projectId: open.id, number: 1, name: "Sprint nine", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
    const far = await prisma.interval.create({ data: { orgId: w.org.id, projectId: hidden.id, number: 1, name: "Secret sprint", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
    const id = await item("Going places");
    const m = await app(member.id);
    signIn(member.id);
    const view = async (intervalId: string) => (await approvalView(member, await m.ask("bulk_update_work_items", { ids: [id], assigneeId: owner.id, intervalId })))!;
    expect((await view(sprint.id)).names).toEqual({ assigneeId: expect.stringContaining("OWNER"), intervalId: "Sprint nine" });
    expect((await view(far.id)).names.intervalId).toBeNull();
  });

  it("covers only what the page showed", async () => {
    const id = await item("Before");
    const action = await (await app(owner.id)).ask("delete_work_item", { itemId: id });
    signIn(owner.id);
    const seen = (await approvalView(owner, action))!.seen;
    await prisma.workItem.update({ where: { id }, data: { title: "Something else entirely" } });
    expect((await respond(owner.id, action, "approve", seen)).body).toEqual({ outcome: "changed" });
    expect(await there(id)).toBe(true);
  });

  it("of a query covers the items it found when asked; what runs is those ids, never the query again", async () => {
    const word = `sweep${randomUUID().slice(0, 6)}`;
    const first = [await item(`${word} one`), await item(`${word} two`)];
    const a = await app(owner.id);
    const cql = `project = APO and title ~ "${word}"`;
    const stale = await a.ask("bulk_update_work_items", { cql, priority: "LOW" });
    const late = await item(`${word} three`);
    expect((await respond(owner.id, stale)).body).toMatchObject({ outcome: "failed", reason: expect.stringContaining("different") });
    expect((await prisma.workItem.findUnique({ where: { id: first[0] } }))!.priority).not.toBe("LOW");

    const again = await a.ask("bulk_update_work_items", { cql, priority: "LOW" });
    expect((await respond(owner.id, again)).body.outcome).toBe("done");
    const last = ran.at(-1)!;
    expect(last.args).not.toHaveProperty("cql");
    expect([...(last.args.ids as string[])].sort()).toEqual([...first, late].sort());
  });

  it("does nothing once the app is cut off or cut down, or where the person may not", async () => {
    const id = await item("Still here");
    const a = await app(owner.id);
    const action = await a.ask("delete_work_item", { itemId: id });
    const failed = async () => expect((await respond(owner.id, action)).body.outcome).toBe("failed");
    await prisma.oAuthGrant.update({ where: { id: a.grantId }, data: { scopes: ["mcp", "read"] } });
    await failed();
    await prisma.oAuthGrant.update({ where: { id: a.grantId }, data: { scopes: ALL } });
    await w.settings({ mcpWritesEnabled: false });
    await failed();
    await w.settings({ mcpWritesEnabled: true });
    await prisma.agentPolicy.create({ data: { orgId: w.org.id, deniedTools: ["delete_work_item"] } });
    await failed();
    await prisma.agentPolicy.delete({ where: { orgId: w.org.id } });
    await revokeGrant({ id: a.grantId, orgId: w.org.id, userId: owner.id }, { reason: "test" });
    await failed();
    expect(await there(id)).toBe(true);

    const m = await app(member.id);
    const asked = await m.ask("delete_work_item", { itemId: id });
    expect((await respond(member.id, asked)).body.outcome).toBe("failed");
    expect(await there(id)).toBe(true);
    expect((await m.call("get_pending_action", { actionId: asked })).json().status).toBe("FAILED");
  });

  it("stays inside the projects the app was limited to", async () => {
    const id = await item("Far away", hidden.id);
    const a = await app(owner.id, ALL, [open.id]);
    expect((await respond(owner.id, await a.ask("delete_work_item", { itemId: id }))).body.outcome).toBe("failed");
    expect(await there(id)).toBe(true);
    for (const n of ["delete_note", "share_note"]) expect(await a.names()).not.toContain(n);
  });
});

describe("sharing, membership and deletes", () => {
  it("each work with a yes, and not before", async () => {
    const note = await prisma.note.create({ data: { orgId: w.org.id, authorId: owner.id, title: "Plan", visibility: "PRIVATE" } });
    const a = await app(owner.id);
    const share = await a.ask("share_note", { noteId: note.id, visibility: "ORG" });
    expect((await prisma.note.findUnique({ where: { id: note.id } }))!.visibility).toBe("PRIVATE");
    expect((await respond(owner.id, share)).body.outcome).toBe("done");
    expect((await prisma.note.findUnique({ where: { id: note.id } }))!.visibility).toBe("ORG");
    expect((await respond(owner.id, await a.ask("delete_note", { noteId: note.id }))).body.outcome).toBe("done");

    const on = () => prisma.projectMember.count({ where: { projectId: hidden.id, orgMember: { userId: other.id } } });
    const add = await a.ask("add_project_member", { projectId: hidden.id, userId: other.id });
    expect(await on()).toBe(0);
    expect((await respond(owner.id, add)).body.outcome).toBe("done");
    expect(await on()).toBe(1);
    expect((await respond(owner.id, await a.ask("remove_project_member", { projectId: hidden.id, userId: other.id }))).body.outcome).toBe("done");
    expect(await on()).toBe(0);

    const [x, y] = [await item("From"), await item("To")];
    const link = await prisma.workItemLink.create({ data: { orgId: w.org.id, sourceItemId: x, targetItemId: y, type: "RELATES" } });
    const unlink = await a.ask("unlink_items", { projectId: open.id, linkId: link.id });
    signIn(owner.id);
    expect((await approvalView(owner, unlink))!.targets[0].label).toMatch(/From.*relates.*To/);
    expect((await respond(owner.id, unlink)).body.outcome).toBe("done");

    const goal = await prisma.objective.create({ data: { orgId: w.org.id, projectId: open.id, title: "Grow" } as never });
    const board = await prisma.board.create({ data: { orgId: w.org.id, projectId: open.id, name: "Spare", type: "KANBAN" } });
    const meeting = await prisma.syncMeeting.create({ data: { orgId: w.org.id, projectId: open.id, title: "Alone", meetingDate: new Date("2027-01-05"), createdById: owner.id } });
    const view = await prisma.savedView.create({ data: { orgId: w.org.id, ownerId: owner.id, name: "Mine" } });
    for (const [tool, args, label] of [
      ["delete_objective", { objectiveId: goal.id }, "Grow"],
      ["delete_board", { projectId: open.id, boardId: board.id }, "Spare"],
      ["delete_meeting", { meetingId: meeting.id }, "Alone"],
      ["share_saved_view", { viewId: view.id, visibility: "ORG" }, "Mine"],
      ["delete_saved_view", { viewId: view.id }, "Mine"],
    ] as const) {
      const action = await a.ask(tool, args);
      signIn(owner.id);
      expect((await approvalView(owner, action))!.targets.map((t) => t.label), tool).toContain(label);
      expect((await respond(owner.id, action)).body, tool).toMatchObject({ outcome: "done" });
    }
  });

  it("never name to a person what they can't open", async () => {
    const secret = await prisma.note.create({ data: { orgId: w.org.id, authorId: owner.id, title: "Owner's diary", visibility: "PRIVATE" } });
    const far = await item("Hidden thing", hidden.id);
    const m = await app(member.id);
    for (const [tool, args, id] of [["delete_note", { noteId: secret.id }, secret.id], ["delete_work_item", { itemId: far }, far]] as const) {
      const action = await m.ask(tool, args);
      signIn(member.id);
      expect((await approvalView(member, action))!.targets).toEqual([expect.objectContaining({ id, label: null })]);
      expect((await respond(member.id, action)).body.outcome).toBe("failed");
    }
    expect(await prisma.note.count({ where: { id: secret.id } })).toBe(1);
  });

  it("don't take a meeting out of people's calendars", async () => {
    const m = await prisma.syncMeeting.create({ data: { orgId: w.org.id, projectId: open.id, title: "Sync", meetingDate: new Date("2027-01-05"), createdById: owner.id, attendees: { create: { userId: other.id } } } });
    const action = await (await app(owner.id)).ask("delete_meeting", { meetingId: m.id });
    soon.mockClear();
    expect((await respond(owner.id, action)).body).toMatchObject({ outcome: "failed", reason: expect.stringContaining("calendars") });
    expect(soon).not.toHaveBeenCalled();
    expect(await prisma.syncMeeting.count({ where: { id: m.id } })).toBe(1);
  });
});

describe("the page tells people and things apart", () => {
  it("gives a person's real address apart from the name, whatever the name says, and says when it isn't theirs alone", async () => {
    const real = await w.person("MEMBER"), fake = await w.person("MEMBER"), alone = await w.person("MEMBER");
    const call = (id: string, displayName: string) => prisma.user.update({ where: { id }, data: { displayName } });
    await call(real.id, "Dana Reed");
    await call(alone.id, "Only One");
    const a = await app(owner.id);
    // Someone else's address in the name; a character nobody sees; the same turned around.
    for (const typed of [`Dana Reed (${real.email})`, "Dana\u200B Reed", "dana reed ", "\u202EDana Reed", `${real.email} Dana Reed`, `Dana Reed (${real.email.replace("@", " @ ")})`]) {
      await call(fake.id, typed);
      const action = await a.ask("add_project_member", { projectId: open.id, userId: fake.id });
      signIn(owner.id);
      const shown = (await approvalView(owner, action))!.targets.find((t) => t.id === fake.id)!;
      expect(shown.label!.toLowerCase(), typed).toBe("dana reed");
      expect(shown.person, typed).toEqual({ email: fake.email, sameName: true, mixedAlphabets: false });
      await respond(owner.id, action, "deny");
    }
    const bulk = await a.ask("bulk_update_work_items", { ids: [await item("For Dana")], assigneeId: fake.id });
    signIn(owner.id);
    const v = (await approvalView(owner, bulk))!;
    expect(v.names.assigneeId).toBe("Dana Reed");
    expect(v.facts.assignee).toEqual({ email: fake.email, sameName: true, mixedAlphabets: false });
    // A new address or name after the page was drawn is a change like any other.
    await call(fake.id, "Dana Reeds");
    expect((await respond(owner.id, bulk, "approve", v.seen)).body).toEqual({ outcome: "changed" });
    const other1 = await a.ask("add_project_member", { projectId: open.id, userId: alone.id });
    signIn(owner.id);
    expect((await approvalView(owner, other1))!.targets.find((t) => t.id === alone.id)!.person).toEqual({ email: alone.email, sameName: false, mixedAlphabets: false });
  });

  it("names a project by its key too, and a team with its project", async () => {
    const team = await prisma.team.create({ data: { orgId: w.org.id, projectId: open.id, name: "Crew" } });
    const view = await prisma.savedView.create({ data: { orgId: w.org.id, ownerId: owner.id, name: "To share" } });
    const a = await app(owner.id);
    const names = async (args: object) => {
      const action = await a.ask("share_saved_view", { viewId: view.id, ...args });
      signIn(owner.id);
      return (await approvalView(owner, action))!.names;
    };
    expect(await names({ visibility: "PROJECT", projectId: open.id })).toEqual({ projectId: "Project APO", projectKey: "APO" });
    expect(await names({ visibility: "TEAM", teamId: team.id })).toEqual({ teamId: "Crew", teamProject: "Project APO", teamProjectKey: "APO" });
    // Names that try to be more than names: nothing unseen, and the real key where it always is.
    await prisma.team.update({ where: { id: team.id }, data: { name: "Crew\u202E, in Other\u200B (OTH)" } });
    expect(await names({ visibility: "TEAM", teamId: team.id })).toEqual({ teamId: "Crew, in Other (OTH)", teamProject: "Project APO", teamProjectKey: "APO" });
    const board = await prisma.board.create({ data: { orgId: w.org.id, projectId: open.id, name: "Bo\u2066ard", type: "KANBAN" } });
    const action = await a.ask("delete_board", { projectId: open.id, boardId: board.id });
    signIn(owner.id);
    expect((await approvalView(owner, action))!.targets).toEqual([{ id: board.id, label: "Board", project: { name: "Project APO", key: "APO" } }]);
  });

  it("binds the whole of a note, past what it shows, and a person's role as it was", async () => {
    const long = `${"calm words ".repeat(60)}THE END`;
    const note = await prisma.note.create({ data: { orgId: w.org.id, authorId: owner.id, title: "Long", content: long, visibility: "PRIVATE" } });
    const a = await app(owner.id);
    const share = await a.ask("share_note", { noteId: note.id, visibility: "ORG" });
    signIn(owner.id);
    const v = (await approvalView(owner, share))!;
    expect(v.facts.excerpt).toContain("calm words");
    expect(v.facts.excerpt).not.toContain("THE END");
    await prisma.note.update({ where: { id: note.id }, data: { content: `${long} and a secret` } });
    expect((await respond(owner.id, share, "approve", v.seen)).body).toEqual({ outcome: "changed" });
    expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).visibility).toBe("PRIVATE");

    const member1 = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.org.id, userId: other.id } });
    const pm = await prisma.projectMember.create({ data: { projectId: open.id, orgMemberId: member1.id, role: "MEMBER" } });
    const role = await a.ask("add_project_member", { projectId: open.id, userId: other.id, role: "LEAD" });
    signIn(owner.id);
    const before = (await approvalView(owner, role))!;
    expect(before.facts.currentRole).toBe("MEMBER");
    await prisma.projectMember.update({ where: { id: pm.id }, data: { role: "MANAGER" } });
    expect((await respond(owner.id, role, "approve", before.seen)).body).toEqual({ outcome: "changed" });
    await prisma.projectMember.delete({ where: { id: pm.id } });
  });

  it("says when a thing has no name anyone could see, still says where it is, and can't be approved", async () => {
    const BLANK = "\u200B\u2060", NONE = "(no visible name)";
    const blank = await prisma.project.create({ data: { orgId: w.org.id, name: BLANK, key: "BLK" } });
    const team = await prisma.team.create({ data: { orgId: w.org.id, projectId: blank.id, name: BLANK } });
    const inNamed = await prisma.team.create({ data: { orgId: w.org.id, projectId: open.id, name: BLANK } });
    const board = await prisma.board.create({ data: { orgId: w.org.id, projectId: open.id, name: BLANK, type: "KANBAN" } });
    const inBlank = await prisma.board.create({ data: { orgId: w.org.id, projectId: blank.id, name: "Seen", type: "KANBAN" } });
    const filter = await prisma.savedView.create({ data: { orgId: w.org.id, ownerId: owner.id, name: "Filter" } });
    const sprint = await prisma.interval.create({ data: { orgId: w.org.id, projectId: open.id, number: 77, name: BLANK, startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
    const a = await app(owner.id);
    const look = async (tool: string, args: Record<string, unknown>) => {
      const action = await a.ask(tool, args);
      signIn(owner.id);
      const v = (await approvalView(owner, action))!;
      expect(v.problem, tool).toContain("no visible name");
      // Whatever the click says: the server refuses it too, and nothing has run.
      expect((await respond(owner.id, action, "approve", v.seen)).body, tool).toMatchObject({ outcome: "failed", reason: expect.stringContaining("no visible name") });
      expect((await a.call("get_pending_action", { actionId: action })).json().status).toBe("PENDING");
      await respond(owner.id, action, "deny");
      return v;
    };
    // What a request names: the key and the team's project are given all the same.
    expect((await look("share_saved_view", { viewId: filter.id, visibility: "PROJECT", projectId: blank.id })).names).toEqual({ projectId: NONE, projectKey: "BLK" });
    expect((await look("share_saved_view", { viewId: filter.id, visibility: "TEAM", teamId: inNamed.id })).names).toEqual({ teamId: NONE, teamProject: "Project APO", teamProjectKey: "APO" });
    expect((await look("share_saved_view", { viewId: filter.id, visibility: "TEAM", teamId: team.id })).names).toEqual({ teamId: NONE, teamProject: NONE, teamProjectKey: "BLK" });
    expect((await look("bulk_update_work_items", { ids: [await item("Named")], intervalId: sprint.id })).names).toEqual({ intervalId: NONE });
    // What it acts on, and where that is.
    expect((await look("delete_board", { projectId: open.id, boardId: board.id })).targets).toEqual([{ id: board.id, label: NONE, project: { name: "Project APO", key: "APO" } }]);
    expect((await look("delete_board", { projectId: blank.id, boardId: inBlank.id })).targets).toEqual([{ id: inBlank.id, label: "Seen", project: { name: NONE, key: "BLK" } }]);
    expect((await look("add_project_member", { projectId: blank.id, userId: other.id })).targets[0]).toEqual({ id: blank.id, label: NONE, key: "BLK" });
    expect(await prisma.board.count({ where: { id: { in: [board.id, inBlank.id] } } })).toBe(2);
    // A ticket's key is there to read, and its title is still missing; nor can what's unseen push a title off the end.
    const ticket = await item(BLANK);
    expect((await look("delete_work_item", { itemId: ticket })).targets[0].label).toMatch(/^APO-\d+ \(no visible name\)$/);
    const padded = await a.ask("delete_work_item", { itemId: await item(`${"\u200B".repeat(120)}Payroll`) });
    signIn(owner.id);
    expect((await approvalView(owner, padded))!.targets[0].label).toMatch(/^APO-\d+ Payroll$/);
    // A person without a visible name still has the address they sign in with, which is what tells them apart.
    const ghost = await w.person("MEMBER");
    await prisma.user.update({ where: { id: ghost.id }, data: { displayName: BLANK } });
    const fine = await a.ask("add_project_member", { projectId: open.id, userId: ghost.id });
    signIn(owner.id);
    const v = (await approvalView(owner, fine))!;
    expect(v.problem).toBeNull();
    expect(v.targets[1]).toMatchObject({ label: "No name", person: { email: ghost.email } });
  });

  it("tells the app nothing of who is in a project it can't open", async () => {
    const om = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.org.id, userId: other.id } });
    const pm = await prisma.projectMember.create({ data: { projectId: hidden.id, orgMemberId: om.id, role: "LEAD" } });
    const m = await app(member.id);
    for (const role of ["LEAD", "VIEWER"]) await m.ask("add_project_member", { projectId: hidden.id, userId: other.id, role });
    await prisma.projectMember.delete({ where: { id: pm.id } });
  });
});

it("is never called done when nothing changed, and says how many did", async () => {
  const mine = await item("Skipped one");
  const sprint = await prisma.interval.create({ data: { orgId: w.org.id, projectId: hidden.id, number: 9, name: "Elsewhere", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
  const a = await app(owner.id);
  const none = await a.ask("bulk_update_work_items", { ids: [mine], intervalId: sprint.id });
  expect((await respond(owner.id, none)).body).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/Nothing was changed.*sprint/) });
  expect((await a.call("get_pending_action", { actionId: none })).json()).toMatchObject({ status: "FAILED", outcome: { updated: 0, skippedIds: [mine] } });
  const there2 = await item("In the sprint's project", hidden.id);
  const some = await a.ask("bulk_update_work_items", { ids: [mine, there2], intervalId: sprint.id });
  expect((await respond(owner.id, some)).body).toEqual({ outcome: "done", changed: 1, skipped: 1 });
  signIn(owner.id);
  expect((await approvalView(owner, some))!.result).toEqual({ changed: 1, skipped: 1 });
});

it("clears away what other connections left behind, and records what lapsed", async () => {
  const gone = await app(owner.id), caller = await app(member.id);
  const id = await item("Left behind");
  const [lapsed, old] = [await gone.ask("delete_work_item", { itemId: id }), await gone.ask("delete_work_item", { itemId: id })];
  await prisma.mcpPendingAction.update({ where: { id: lapsed }, data: { expiresAt: new Date(Date.now() - 1) } });
  await prisma.mcpPendingAction.update({ where: { id: old }, data: { expiresAt: new Date(0), createdAt: new Date(Date.now() - 8 * 86_400_000) } });
  await caller.ask("delete_work_item", { itemId: id });
  expect((await prisma.mcpPendingAction.findUniqueOrThrow({ where: { id: lapsed } })).status).toBe("EXPIRED");
  expect(await prisma.mcpPendingAction.count({ where: { id: old } })).toBe(0);
  expect(await prisma.auditLog.count({ where: { entityId: { in: [lapsed, old] }, action: "mcp.action.expired" } })).toBe(2);
});

describe("these scopes open nothing else", () => {
  it("not reading: every other tool runs with its own scope alone", async () => {
    const a = await app(owner.id, ["mcp", "read", "destructive:ask", "access:ask"]);
    const names = await a.names();
    for (const n of ["semantic_search", "list_notes", "get_note", "list_meetings", "get_meeting", "list_boards", "update_work_item", "update_saved_view", "update_note"]) expect(names, n).not.toContain(n);
    await (await app(owner.id, ["mcp", "read", "program:read", "destructive:ask", "access:ask"])).call("list_org_members");
    const { auth } = ran.at(-1)!;
    expect(auth.scopes).toEqual(["read", "program:read"]);
    expect(auth.permissions & (P.NOTE_READ | P.MEETING_READ | P.ITEM_DELETE | P.ITEM_BULK_EDIT | P.PROJECT_MANAGE | P.NOTE_UPDATE)).toBe(0n);
  });

  it("not acting as an admin: someone else's saved filter stays theirs", async () => {
    const view = await prisma.savedView.create({ data: { orgId: w.org.id, ownerId: other.id, name: "Theirs", visibility: "ORG" } });
    const a = await app(owner.id, ["mcp", "read", "items:write", "program:write", "access:ask"]);
    expect((await a.call("update_saved_view", { viewId: view.id, name: "Mine now" })).failed).toBe(true);
    expect((await prisma.savedView.findUnique({ where: { id: view.id } }))!.name).toBe("Theirs");
  });

  it("not the REST API: an API key can't be given them, and one that had them could do nothing", async () => {
    signIn(owner.id);
    for (const scope of ["destructive:ask", "access:ask"]) {
      expect((await mintRoute(post({ name: "k", scopes: ["read", scope] }), { params: Promise.resolve({ orgId: w.org.id }) })).status, scope).toBe(400);
    }
    const id = await item("REST target");
    const person = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.org.id, userId: member.id } });
    const pm = await prisma.projectMember.create({ data: { projectId: hidden.id, orgMemberId: person.id } });
    const key = await w.key(owner.id, ["mcp", "read", "items:write", "destructive:ask", "access:ask"]);
    for (const bearer of [key, (await app(owner.id)).token]) {
      h.headers = new Headers({ authorization: `Bearer ${bearer}` });
      const params = { orgId: w.org.id, projectId: open.id, itemId: id };
      expect([401, 403]).toContain((await restDelete(new NextRequest("http://localhost/x", { method: "DELETE", headers: h.headers }), { params: Promise.resolve(params) })).status);
      const res = await restRemoveMember(new NextRequest(`http://localhost/x?orgMemberId=${person.id}&memberId=${pm.id}`, { method: "DELETE", headers: h.headers, body: JSON.stringify({ orgMemberId: person.id }) }), { params: Promise.resolve({ orgId: w.org.id, projectId: hidden.id }) });
      expect([401, 403]).toContain(res.status);
    }
    expect(await there(id)).toBe(true);
    expect(await prisma.projectMember.count({ where: { id: pm.id } })).toBe(1);
    // At the MCP endpoint a key isn't offered them either: nobody is there to ask.
    const names = (await (await connect(POST, key)).listTools()).tools.map((t) => t.name);
    for (const n of ["delete_work_item", "add_project_member", "get_pending_action"]) expect(names).not.toContain(n);
  });
});

it("lets only so many wait at once", async () => {
  const a = await app(owner.id);
  const id = await item("Flood");
  for (let i = 0; i < 10; i++) await a.ask("bulk_update_work_items", { ids: [id], priority: "LOW" });
  expect((await a.call("bulk_update_work_items", { ids: [id], priority: "LOW" })).text).toContain("already waiting");
});
