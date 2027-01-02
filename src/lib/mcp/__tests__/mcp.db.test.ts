// @vitest-environment node
//
// The MCP endpoint through its real route, real tokens and a real database,
// driven by the official client in both protocol versions.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => { throw new Error("the MCP endpoint must never read a cookie"); },
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidateTag: () => undefined }));

import { DELETE, GET, POST } from "@/app/api/mcp/route";
import { POST as READONLY } from "@/app/api/mcp/readonly/route";
import { GET as metadata } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import { MCP_TOOLS } from "../catalog";
import { ALL, connect, ORIGIN, post, RESOURCE, world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
let owner: { id: string }, member: { id: string }, viewer: { id: string };
let open: { id: string }, hidden: { id: string };
let secretItem: string;
const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

beforeAll(async () => {
  w = await world();
  [owner, member, viewer] = [await w.person("OWNER"), await w.person("MEMBER"), await w.person("VIEWER")];
  [open, hidden] = [await w.project("OPEN"), await w.project("HID", true)];
  const type = await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } });
  secretItem = (await createFixtureWorkItem({ orgId: w.org.id, projectId: hidden.id, title: "Hidden plan", columnKey: "todo", workItemTypeId: type.id, createdById: owner.id })).id;
});
afterAll(() => w.cleanup());
beforeEach(() => w.settings({ mcpServerEnabled: true, mcpWritesEnabled: true, mcpContentMode: "FULL", clientAllowlistOnly: false, allowedClients: [] }));

type Result = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };
async function as(userId: string, scopes?: string[], projectIds?: string[], route = POST) {
  const { token, grantId } = await w.token(userId, scopes, projectIds);
  const c = await connect(route, token);
  const call = async (name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as unknown as Result;
  return { call, grantId, names: async () => (await c.listTools()).tools.map((t) => t.name) };
}

describe("connecting", () => {
  it("starts a client with no token on connecting, and says where", async () => {
    const res = await post(POST, list);
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate")!;
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`);
    expect(challenge).toContain('scope="mcp read items:write offline_access"');
    const meta = await (await metadata(new Request(`http://localhost/x`, { headers: { "x-forwarded-host": "cosmos.test", "x-forwarded-proto": "https" } }), { params: Promise.resolve({ path: ["api", "mcp"] }) })).json();
    expect(meta).toMatchObject({ resource: RESOURCE, authorization_servers: [ORIGIN] });
  });

  it("refuses a wrong token, one for another address, a refresh-shaped one and a session cookie", async () => {
    const other = await w.token(member.id, ALL, [], `${ORIGIN}/api/v1`);
    for (const authorization of ["Bearer cosmos_oat_00_x", `Bearer ${other.token}`, `Bearer ${other.token.replace("oat", "ort")}`, "Bearer nonsense"]) {
      expect((await post(POST, list, { authorization })).status, authorization.slice(0, 20)).toBe(401);
    }
    expect((await post(POST, list, { cookie: "session=anything" })).status).toBe(401);
  });

  it("refuses a page on another site, even with a good token", async () => {
    const { token } = await w.token(member.id);
    const h = { authorization: `Bearer ${token}` };
    expect((await post(POST, list, { ...h, origin: "https://elsewhere.test" })).status).toBe(403);
    expect((await post(POST, list, { ...h, origin: ORIGIN })).status).toBe(200);
  });

  it("has no stream and no sessions", async () => {
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);
  });

  it.each([undefined, "2026-07-28" as const])("speaks protocol %s", async (pin) => {
    const c = await connect(POST, (await w.token(member.id)).token, pin);
    expect((await c.listTools()).tools.length).toBeGreaterThan(20);
    const me = (await c.callTool({ name: "whoami", arguments: {} })) as unknown as Result;
    expect(me.structuredContent).toMatchObject({ organization: { id: w.org.id }, user: { id: member.id }, canWrite: true });
  });

  it("says why when the org has it off", async () => {
    const { token } = await w.token(member.id);
    await w.settings({ mcpServerEnabled: false });
    const res = await post(POST, list, { authorization: `Bearer ${token}` });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("mcp_disabled_for_org");
  });
});

describe("API keys", () => {
  it("work only with the mcp scope, and not where only listed apps may connect", async () => {
    const bare = await w.key(member.id, ["read", "items:write"]);
    expect((await post(POST, list, { authorization: `Bearer ${bare}` })).status).toBe(403);
    const key = await w.key(member.id, ["mcp", "read", "items:write"]);
    const c = await connect(POST, key);
    expect((await c.listTools()).tools.map((t) => t.name)).toContain("create_work_item");
    await w.settings({ mcpWritesEnabled: false });
    const names = (await (await connect(POST, key)).listTools()).tools.map((t) => t.name);
    expect(names).toContain("list_projects");
    expect(names).not.toContain("create_work_item");
    await w.settings({ clientAllowlistOnly: true });
    expect((await post(POST, list, { authorization: `Bearer ${key}` })).status).toBe(403);
  });
});

describe("what is offered", () => {
  it("follows what the person ticked: writing items doesn't bring changing plans", async () => {
    const readOnly = await (await as(owner.id, ["mcp", "read"])).names();
    expect(readOnly).toContain("get_work_item");
    for (const n of ["create_work_item", "create_project", "create_goal", "log_time", "list_time_entries"]) expect(readOnly).not.toContain(n);
    const items = await (await as(owner.id, ["mcp", "read", "items:write"])).names();
    expect(items).toContain("create_work_item");
    for (const n of ["create_milestone", "update_project", "create_project"]) expect(items).not.toContain(n);
  });

  it("only asks for deleting, sharing and access changes, and has no fetching links, money or connectors", async () => {
    const names = await (await as(owner.id)).names();
    const asks = new Set(MCP_TOOLS.filter((t) => t.approval).map((t) => t.name));
    expect(names.filter((n) => !asks.has(n) && /^(delete|remove|share|unlink|bulk)|_member$/.test(n))).toEqual([]);
    expect(names.filter((n) => /^(fetch|log_rev|log_exp|slack|send|jira|github|query_crm|draft)|finance/.test(n))).toEqual([]);
  });


  it("tells the app which tools only add, and which replace something", async () => {
    const c = await connect(POST, (await w.token(owner.id)).token);
    const hint = new Map((await c.listTools()).tools.map((t) => [t.name, t.annotations]));
    expect(hint.get("add_comment")).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    for (const n of ["update_work_item", "update_project", "archive_work_item", "transition_item"]) {
      expect(hint.get(n), n).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    expect(hint.get("list_projects")).toMatchObject({ readOnlyHint: true });
  });

  it("leaves out every write at the read-only address, and project creation for a project-limited grant", async () => {
    expect(await (await as(owner.id, ALL, [], READONLY)).names()).not.toContain("create_work_item");
    expect(await (await as(owner.id, ALL, [open.id])).names()).not.toContain("create_project");
  });

  it("refuses a tool it didn't offer, and an argument the tool doesn't take", async () => {
    const r = await as(member.id, ["mcp", "read"]);
    const before = await prisma.workItem.count({ where: { orgId: w.org.id } });
    const res = await r.call("create_work_item", { projectId: open.id, title: "x" }).catch((e: Error) => ({ isError: true, e }));
    expect(res.isError).toBe(true);
    expect((await r.call("list_projects", { nonsense: 1 }).catch(() => ({ isError: true }))).isError).toBe(true);
    expect(await prisma.workItem.count({ where: { orgId: w.org.id } })).toBe(before);
  });

  it("obeys the org's agent policy", async () => {
    await prisma.agentPolicy.create({ data: { orgId: w.org.id, deniedTools: ["add_comment"], allowedProjectIdsSet: true, allowedProjectIds: [open.id] } });
    try {
      const o = await as(owner.id);
      expect(await o.names()).not.toContain("add_comment");
      expect((await o.call("create_work_item", { projectId: hidden.id, title: "outside the policy" })).isError).toBe(true);
      // This one names no project, so only the limit on the caller can stop it.
      expect((await o.call("get_work_item", { itemId: secretItem })).content[0].text).not.toContain("Hidden plan");
    } finally {
      await prisma.agentPolicy.delete({ where: { orgId: w.org.id } });
    }
  });
});

describe("working with tickets", () => {
  it("creates, reads, updates, comments on and finds one, as the person, on the record", async () => {
    const m = await as(member.id);
    const made = await m.call("create_work_item", { projectId: open.id, title: "From Claude", description: "Body text", priority: "HIGH" });
    expect(made.isError, made.content[0].text).toBeFalsy();
    const row = await prisma.workItem.findFirstOrThrow({ where: { orgId: w.org.id, title: "From Claude" } });
    expect(row).toMatchObject({ createdById: member.id, projectId: open.id, priority: "HIGH" });

    const moved = await m.call("update_work_item", { itemId: row.id, tags: ["triage"], columnKey: "in-progress" });
    expect(moved.isError, moved.content[0].text).toBeFalsy();
    expect((await m.call("add_comment", { workItemId: row.id, content: "On it" })).isError).toBeFalsy();
    const got = await m.call("get_work_item", { itemId: row.id });
    expect(got.content[0].text).toContain("Body text");
    const found = await m.call("search_work_items", { cql: 'project = OPEN and label = "triage"' });
    expect(found.content[0].text).toContain(row.id);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { orgId: w.org.id, action: "assistant.work_item.created", entityId: row.id } });
    expect(audit.userId).toBe(member.id);
    expect(audit.metadata).toMatchObject({ via: "mcp", credential: "oauth", credentialId: m.grantId, client: w.client.name });
  });

  it("keeps to what the person can see and do", async () => {
    const m = await as(member.id);
    expect((await m.call("get_work_item", { itemId: secretItem })).content[0].text).not.toContain("Hidden plan");
    expect((await m.call("list_projects")).content[0].text).not.toContain(hidden.id);
    const v = await as(viewer.id);
    expect((await v.call("create_work_item", { projectId: open.id, title: "viewer" })).isError).toBe(true);
    expect(await prisma.workItem.count({ where: { orgId: w.org.id, title: "viewer" } })).toBe(0);
  });

  it("keeps an owner's app to the projects it was limited to", async () => {
    const o = await as(owner.id, ALL, [open.id]);
    expect((await o.call("get_work_item", { itemId: secretItem })).content[0].text).not.toContain("Hidden plan");
    expect((await o.call("create_work_item", { projectId: hidden.id, title: "beyond" })).isError).toBe(true);
    const all = await as(owner.id);
    expect((await all.call("get_work_item", { itemId: secretItem })).content[0].text).toContain("Hidden plan");
  });

  it("changes nothing while the org is frozen for a migration", async () => {
    await prisma.frozenOrg.create({ data: { orgId: w.org.id, orgSlug: w.org.slug } });
    try {
      const m = await as(member.id);
      expect((await m.call("create_work_item", { projectId: open.id, title: "frozen" })).isError).toBe(true);
      expect((await m.call("list_projects")).isError).toBeFalsy();
    } finally {
      await prisma.frozenOrg.delete({ where: { orgId: w.org.id } });
    }
    expect(await prisma.workItem.count({ where: { orgId: w.org.id, title: "frozen" } })).toBe(0);
  });
});

describe("what leaves", () => {
  it("is ids and statuses only once any project is marked, or the org keeps text private", async () => {
    const o = await as(owner.id);
    await prisma.dataClassification.create({ data: { orgId: w.org.id, projectId: open.id, level: "CUI", appliedById: owner.id } });
    try {
      const r = await o.call("get_work_item", { itemId: secretItem });
      expect(r.content[0].text).not.toContain("Hidden plan");
      expect(r.content[0].text).toContain(secretItem);
    } finally {
      await prisma.dataClassification.deleteMany({ where: { orgId: w.org.id } });
    }
    await w.settings({ mcpContentMode: "STRUCTURAL" });
    expect((await o.call("get_work_item", { itemId: secretItem })).content[0].text).not.toContain("Hidden plan");
    await w.settings({ mcpContentMode: "FULL" });
    expect((await o.call("get_work_item", { itemId: secretItem })).content[0].text).toContain("Hidden plan");
  });

  it("is written down every time", async () => {
    const o = await as(owner.id);
    await o.call("list_projects");
    await vi.waitFor(async () => {
      expect(await prisma.egressDecisionRow.count({ where: { conversationId: `mcp:${o.grantId}`, toolName: "list_projects" } })).toBe(1);
    });
  });

  it("has no email address without its scope", async () => {
    const without = await as(owner.id, ["mcp", "read"]);
    const orgMember = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.org.id, userId: member.id } });
    await prisma.projectMember.create({ data: { projectId: open.id, orgMemberId: orgMember.id } });
    expect((await without.call("list_project_members", { projectId: open.id })).content[0].text).not.toContain("@mcp.test");
    expect((await (await as(owner.id)).call("list_project_members", { projectId: open.id })).content[0].text).toContain("@mcp.test");
  });

  it("won't file marked text", async () => {
    const m = await as(member.id);
    expect((await m.call("create_work_item", { projectId: open.id, title: "CUI//SP-EXPT budget" })).isError).toBe(true);
    expect(await prisma.workItem.count({ where: { orgId: w.org.id, title: { contains: "SP-EXPT" } } })).toBe(0);
  });
});

it("slows one app down without touching another", async () => {
  const a = await as(member.id, ["mcp", "read"]);
  const results = await Promise.all(Array.from({ length: 130 }, () => a.call("list_teams", { projectId: open.id })));
  expect(results.some((r) => r.content[0].text.includes("Too many requests"))).toBe(true);
  expect((await (await as(member.id, ["mcp", "read"])).call("list_projects")).isError).toBeFalsy();
});
