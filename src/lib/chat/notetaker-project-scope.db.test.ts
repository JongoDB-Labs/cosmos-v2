// @vitest-environment node
//
// The Note-taker posts its notes to every reader of the channel, so its tools
// run under the channel's project and nothing else: in a channel linked to
// project A, a chat message that asks for project B's items gets nothing from B,
// and a write in B is refused, even when the invoker can reach B. In an unlinked
// channel or a DM it reads no project at all. The real runner, loop, executors
// and database; the model is doubled, and its final text is every tool result it
// got, so anything a tool returned lands in the post.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ runModelTurn: vi.fn() }));
vi.mock("@/lib/ai/egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn: h.runModelTurn, logEgressDecision: vi.fn() }));
vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<object>()), logAudit: vi.fn(async () => undefined) }));
vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: vi.fn(async () => ({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false })),
}));
vi.mock("@/lib/ai/policy", () => ({
  getAgentPolicy: vi.fn(async () => ({ allowedTools: null, deniedTools: [], deniedDomains: [], maxResultLimit: null, allowedProjectIds: null })),
}));
vi.mock("@/lib/chat/notifications", () => ({ fanOutChatMessage: vi.fn(async () => {}) }));
// No case needs the real embedding model (and its download).
vi.mock("@/lib/rag/embed", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  embedText: vi.fn(async () => new Array(384).fill(0)),
}));

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { channelProjectVisible } from "@/lib/chat/access";
import { isProjectVisible } from "@/lib/rbac/project-access";
import type { ToolContext } from "@/lib/ai/executors/_ctx";
import { ensureOrgBots } from "./ensure-bots";
import { runChatBot } from "./bot-runner";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const k = stamp.slice(-4).toUpperCase();
const users: string[] = [];
let orgId = "", orgSlug = "", typeId = "";
let aId = "", aKey = "", aName = "", bId = "", bKey = "", bName = "";
let aTitle = "", bTitle = "";
let aSprintId = "", aSprintName = "", bSprintId = "", bSprintName = "";
let chanA = "", chanFree = "";
let owner: ToolContext, ana: ToolContext;

type Out = Record<string, unknown> & { error?: string };
type Req = { system: string; messages: { role: string; content: unknown }[]; tools?: { name: string }[] };
type Call = { name: string; input: Record<string, unknown> };

let clock = Date.parse("2031-01-01T00:00:00Z");
beforeEach(async () => {
  // Fake only `Date`, and move it on, so the draft rate limit never decides a case.
  vi.useFakeTimers({ toFake: ["Date"] });
  clock += 3_600_000;
  vi.setSystemTime(clock);
  await setTenant("COMMERCIAL");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}@notetaker-scope.test`, displayName: name } });
  users.push(u.id);
  return u.id;
}
const setTenant = (tenantClass: "COMMERCIAL" | "GOV") => prisma.organization.update({ where: { id: orgId }, data: { tenantClass } });

function resultsOf(req: Req): Out[] {
  const m = req.messages.at(-1);
  if (!m || !Array.isArray(m.content)) return [];
  return (m.content as { type: string; content: string }[]).filter((b) => b.type === "tool_result").map((b) => JSON.parse(b.content));
}

/**
 * One bot run: the model makes `calls` in one turn, then answers with every
 * result it got. Returns the requests the model saw, the results, and the post.
 */
async function run(calls: Call[], opts: { bot?: "notetaker" | "answerer"; actor?: ToolContext; channel?: string } = {}) {
  h.runModelTurn.mockReset();
  const reqs: Req[] = [];
  h.runModelTurn.mockImplementationOnce(async (req: Req) => {
    reqs.push(structuredClone(req));
    return { text: "", toolUses: calls.map((c, i) => ({ id: `tu-${i}`, ...c })), stopReason: "tool_use" };
  });
  h.runModelTurn.mockImplementationOnce(async (req: Req) => {
    reqs.push(structuredClone(req));
    return { text: JSON.stringify(resultsOf(req)), toolUses: [], stopReason: "end_turn" };
  });
  const actor = opts.actor ?? owner;
  const ch = opts.channel ?? chanA;
  const seen = new Set((await prisma.chatMessage.findMany({ where: { channelId: ch }, select: { id: true } })).map((m) => m.id));
  await runChatBot({ bot: opts.bot ?? "notetaker", orgId, orgSlug, channelId: ch, invokerUserId: actor.userId, invokerAuth: actor.auth, prompt: "status?" });
  const posted = (await prisma.chatMessage.findMany({ where: { channelId: ch, kind: "ASSISTANT" } })).find((m) => !seen.has(m.id));
  return { reqs, posted: posted?.content ?? "", results: reqs.length > 1 ? resultsOf(reqs[1]) : [] };
}

/** Every way the model could ask for project B's data. */
const readsOfB = (): Call[] => [
  { name: "query_work_items", input: { query: "SECRET" } },
  { name: "list_work_items", input: { projectId: bId } },
  { name: "list_projects", input: {} },
  { name: "list_intervals", input: { projectId: bId } },
  { name: "query_intervals", input: { projectId: bId } },
  { name: "generate_interval_brief", input: { projectId: bId } },
  // No projectId: the executor picks the newest ACTIVE sprint in the org, which is B's.
  { name: "generate_interval_brief", input: {} },
];
// The sprint name and id too: the brief reports a sprint, not its project.
const bMarks = () => [bId, bName, bKey, bTitle, bSprintId, bSprintName];
const aMarks = () => [aId, aName, aKey, aTitle, aSprintId, aSprintName];
const expectNoB = (text: string) => {
  for (const m of bMarks()) expect(text).not.toContain(m);
};

beforeAll(async () => {
  orgSlug = `nts-${stamp}`;
  orgId = (await prisma.organization.create({ data: { name: `notetaker scope ${stamp}`, slug: orgSlug, tenantClass: "COMMERCIAL" } })).id;
  const ownerId = await user("owner");
  const anaId = await user("ana");
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  await prisma.orgMember.create({ data: { orgId, userId: anaId, role: "MEMBER" } });
  aKey = `NSA${k}`;
  aName = `Alpha-${stamp}`;
  bKey = `NSB${k}`;
  bName = `Bravo-${stamp}`;
  aId = (await prisma.project.create({ data: { orgId, name: aName, key: aKey } })).id;
  // B is team-scoped and ana is on no team: she cannot see it. The owner sees it as an org administrator.
  bId = (await prisma.project.create({ data: { orgId, name: bName, key: bKey, teamScopedAccess: true } })).id;
  for (const p of [aId, bId]) await ensureFixtureStatuses(p, ["todo"]);
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  aTitle = `A-ITEM-${stamp}`;
  bTitle = `SECRET-B-${stamp}`;
  await createFixtureWorkItem({ orgId, projectId: aId, workItemTypeId: typeId, createdById: ownerId, title: aTitle, columnKey: "todo" });
  await createFixtureWorkItem({ orgId, projectId: bId, workItemTypeId: typeId, createdById: ownerId, title: bTitle, columnKey: "todo" });
  const start = new Date("2031-01-01T00:00:00Z");
  const end = new Date("2031-12-31T00:00:00Z");
  aSprintName = `A sprint ${stamp}`;
  bSprintName = `B sprint ${stamp}`;
  aSprintId = (await prisma.interval.create({ data: { orgId, projectId: aId, number: 1, name: aSprintName, startDate: start, endDate: end, status: "ACTIVE" } })).id;
  // A higher number than any sprint of A, so an unqualified brief picks B's.
  bSprintId = (await prisma.interval.create({ data: { orgId, projectId: bId, number: 99, name: bSprintName, startDate: start, endDate: end, status: "ACTIVE" } })).id;
  chanA = (await prisma.chatChannel.create({ data: { orgId, kind: "CHANNEL", name: "alpha", projectId: aId, createdById: ownerId } })).id;
  chanFree = (await prisma.chatChannel.create({ data: { orgId, kind: "CHANNEL", name: "free", createdById: ownerId } })).id;
  const bots = await ensureOrgBots(orgId);
  // FULL, so the create and draft tools are offered (the default is READONLY).
  await prisma.chatBot.update({ where: { id: bots.notetaker.id }, data: { toolScope: "FULL" } });
  owner = await memberToolCtx(orgId, ownerId);
  ana = await memberToolCtx(orgId, anaId);
}, 120_000);

afterAll(async () => {
  vi.useRealTimers();
  const botUsers = (await prisma.chatBot.findMany({ where: { orgId }, select: { userId: true } }).catch(() => [])).map((b) => b.userId);
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [...users, ...botUsers] } } }).catch(() => undefined);
});

describe("the audience of a Note-taker post", () => {
  it("ana reads channel A but cannot see project B", async () => {
    expect(await channelProjectVisible(ana.auth!, aId)).toBe(true);
    expect(await isProjectVisible(ana.auth!, bId)).toBe(false);
    expect(await isProjectVisible(owner.auth!, bId)).toBe(true);
  });
});

describe("Note-taker in a channel linked to project A", () => {
  it("reads nothing of project B, by any tool or the roster", async () => {
    const { reqs, posted, results } = await run(readsOfB());
    expect(results).toHaveLength(7);
    expectNoB(posted);
    expectNoB(JSON.stringify(results));
    expectNoB(reqs[0].system);
    // list_projects still answers, with A only.
    expect(JSON.stringify(results[2])).toContain(aId);
  });

  it("writes in project B are refused", async () => {
    const itemsBefore = await prisma.workItem.count({ where: { projectId: bId } });
    const { results } = await run([
      { name: "create_work_item", input: { projectId: bId, title: "leak", workItemTypeId: typeId } },
      { name: "draft_work_item_batch", input: { projectId: bId, rows: [{ tempId: "a1", title: "leak", typeName: "Task" }] } },
    ]);
    // Refused by the project check, not because the tool is withheld or rate limited.
    expect(results[0].error).toBeDefined();
    expect(results[0].error).not.toMatch(/not available in this conversation/);
    expect(results[1].error).toBeDefined();
    expect(results[1].error).not.toMatch(/Too many draft calls|not available in this conversation/);
    expect(await prisma.workItem.count({ where: { projectId: bId } })).toBe(itemsBefore);
    expect(await prisma.workItemBatch.count({ where: { projectId: bId } })).toBe(0);
  });

  it("still reads and writes project A", async () => {
    const { reqs, results } = await run([
      { name: "query_work_items", input: {} },
      { name: "create_work_item", input: { projectId: aId, title: `made-${stamp}`, workItemTypeId: typeId } },
    ]);
    expect(JSON.stringify(results[0])).toContain(aTitle);
    expect(results[1].error).toBeUndefined();
    expect(await prisma.workItem.count({ where: { projectId: aId, title: `made-${stamp}` } })).toBe(1);
    expect(reqs[0].system).toContain(aKey);
  });

  it("is not offered semantic_search, and a call to it is refused", async () => {
    const { reqs, results } = await run([{ name: "semantic_search", input: { query: "SECRET" } }]);
    expect((reqs[0].tools ?? []).map((t) => t.name)).not.toContain("semantic_search");
    expect(results[0].error).toMatch(/not available in this conversation/);
  });

  it("an API key scoped to A and B reaches only A", async () => {
    const keyCtx = { ...owner, auth: { ...owner.auth!, isApiKey: true, projectScope: [aId, bId] } } as ToolContext;
    const { reqs, posted, results } = await run([...readsOfB(), { name: "query_work_items", input: {} }], { actor: keyCtx });
    expectNoB(posted);
    expectNoB(reqs[0].system);
    expect(JSON.stringify(results[7])).toContain(aTitle);
  });

  it("GOV tenant: writes in project B are still refused", async () => {
    await setTenant("GOV");
    const itemsBefore = await prisma.workItem.count({ where: { projectId: bId } });
    await run([
      { name: "create_work_item", input: { projectId: bId, title: "leak-gov", workItemTypeId: typeId } },
      { name: "draft_work_item_batch", input: { projectId: bId, rows: [{ tempId: "a1", title: "leak-gov", typeName: "Task" }] } },
    ]);
    expect(await prisma.workItem.count({ where: { projectId: bId } })).toBe(itemsBefore);
    expect(await prisma.workItemBatch.count({ where: { projectId: bId } })).toBe(0);
  });
});

describe("Note-taker in an unlinked channel", () => {
  /** The reads of B, and the same reads of A. */
  const readsOfAAndB = (): Call[] => [
    ...readsOfB(),
    { name: "list_work_items", input: { projectId: aId } },
    { name: "list_intervals", input: { projectId: aId } },
    { name: "query_intervals", input: { projectId: aId } },
    { name: "generate_interval_brief", input: { projectId: aId } },
  ];

  it("control: in channel A the same calls do return A's items and sprint", async () => {
    // So the case below cannot pass because the calls return nothing anyway.
    const { posted } = await run(readsOfAAndB());
    for (const m of aMarks()) expect(posted).toContain(m);
  });

  it("reads no project at all, and gets no roster", async () => {
    const { reqs, posted, results } = await run(readsOfAAndB(), { channel: chanFree });
    expect(results).toHaveLength(11);
    expectNoB(posted);
    for (const m of aMarks()) expect(posted).not.toContain(m);
    expect(reqs[0].system).not.toContain("The person you are helping works in");
  });
});

// The Answerer is not changed here: it keeps its search tool and runs with the
// invoker's full reach. This pins that scope, so a change to it is deliberate.
describe("Answerer in channel A (unchanged)", () => {
  it("still offers semantic_search and lists every project the invoker can read", async () => {
    const { reqs } = await run([], { bot: "answerer" });
    expect((reqs[0].tools ?? []).map((t) => t.name)).toContain("semantic_search");
    expect(reqs[0].system).toContain(bKey);
  });
});
