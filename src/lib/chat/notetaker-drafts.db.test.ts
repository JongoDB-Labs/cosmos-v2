// @vitest-environment node
//
// The Note-taker in a project-linked channel: it creates up to 3 action items
// and drafts the rest, and the runner (never the model) posts a line pointing to
// the draft. The line names only a draft this run started, in the channel's
// project, by the invoker; it is kept out of later model prompts. The real
// runner, loop, executors and database; the model is doubled.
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

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import type { ToolContext } from "@/lib/ai/executors/_ctx";
import { ensureOrgBots } from "./ensure-bots";
import { runChatBot } from "./bot-runner";
import { draftLinkLines } from "./notetaker-drafts.server";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const k = stamp.slice(-4).toUpperCase();
const ORIGIN = "https://cosmos.example";
const users: string[] = [];
let orgId = "", orgSlug = "", projectId = "", projectKey = "", otherProjectId = "", deniedProjectId = "", typeId = "";
let channelId = "", deniedChannelId = "";
let owner: ToolContext, member: ToolContext;

type Out = Record<string, unknown> & { error?: string };
type Req = { system: string; messages: { role: string; content: unknown }[] };
/** One model turn: the tool calls to make, given the results of the previous turn. */
type Turn = (prev: Out[]) => { name: string; input: Record<string, unknown> }[];

/** Fake only `Date`, and move it on, so every test starts with full rate buckets (5 drafts a minute). */
let clock = Date.parse("2030-01-01T00:00:00Z");
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock += 3_600_000;
  vi.setSystemTime(clock);
  process.env.COSMOS_PUBLIC_URL = ORIGIN;
  await setTenant("COMMERCIAL");
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.COSMOS_PUBLIC_URL;
  vi.restoreAllMocks();
});

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}@notetaker-drafts.test`, displayName: name } });
  users.push(u.id);
  return u.id;
}
const setTenant = (tenantClass: "COMMERCIAL" | "GOV") => prisma.organization.update({ where: { id: orgId }, data: { tenantClass } });

function resultsOf(req: Req): Out[] {
  const m = req.messages.at(-1);
  if (!m || !Array.isArray(m.content)) return [];
  return (m.content as { type: string; content: string }[]).filter((b) => b.type === "tool_result").map((b) => JSON.parse(b.content));
}

/** A bot run with a scripted model. Returns every request the model got, and the message the bot posted. */
async function run(
  turns: Turn[],
  opts: { bot?: "notetaker" | "assistant"; finalText?: string; actor?: ToolContext; channel?: string } = {},
) {
  h.runModelTurn.mockReset();
  const reqs: Req[] = [];
  let n = 0;
  for (const t of turns) {
    h.runModelTurn.mockImplementationOnce(async (req: Req) => {
      reqs.push(structuredClone(req));
      return { text: "", toolUses: t(resultsOf(req)).map((c) => ({ id: `tu-${n++}`, ...c })), stopReason: "tool_use" };
    });
  }
  h.runModelTurn.mockImplementationOnce(async (req: Req) => {
    reqs.push(structuredClone(req));
    return { text: opts.finalText ?? "**Decisions**\n- ship\n\n**Action items**\n- a", toolUses: [], stopReason: "end_turn" };
  });
  const actor = opts.actor ?? owner;
  const ch = opts.channel ?? channelId;
  const seen = new Set((await prisma.chatMessage.findMany({ where: { channelId: ch }, select: { id: true } })).map((m) => m.id));
  await runChatBot({ bot: opts.bot ?? "notetaker", orgId, orgSlug, channelId: ch, invokerUserId: actor.userId, invokerAuth: actor.auth });
  // `Date` is faked, so every message has the same time: find the new one by id.
  const posted = (await prisma.chatMessage.findMany({ where: { channelId: ch, kind: "ASSISTANT" } })).find((m) => !seen.has(m.id));
  return { reqs, posted: posted?.content ?? "", lastResults: reqs.length ? resultsOf(reqs.at(-1)!) : [] };
}

const create = (title: string) => ({ name: "create_work_item", input: { projectId, title, workItemTypeId: typeId } });
const draftRows = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ tempId: `a${from + i + 1}`, title: `Action ${from + i + 1}`, typeName: "Task" }));
const draft = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ name: "draft_work_item_batch", input: { projectId, rows, ...extra } });
const batches = (where: Record<string, unknown> = {}) => prisma.workItemBatch.findMany({ where: { orgId, ...where } });
const lineFor = (n: number, batchId: string, more = true) =>
  `I drafted ${n} ${more ? "more " : ""}item${n === 1 ? "" : "s"} for <@${owner.userId}> to review: [Review the plan](${ORIGIN}/${orgSlug}/projects/${projectKey}/plan-items/${batchId}) (only they can open it).`;

beforeAll(async () => {
  orgSlug = `ntd-${stamp}`;
  orgId = (await prisma.organization.create({ data: { name: `notetaker ${stamp}`, slug: orgSlug, tenantClass: "COMMERCIAL" } })).id;
  const ownerId = await user("owner");
  const memberId = await user("member");
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  await prisma.orgMember.create({ data: { orgId, userId: memberId, role: "MEMBER" } });
  projectKey = `NTD${k}`;
  projectId = (await prisma.project.create({ data: { orgId, name: "Notes", key: projectKey } })).id;
  otherProjectId = (await prisma.project.create({ data: { orgId, name: "Other", key: `NTO${k}` } })).id;
  deniedProjectId = (await prisma.project.create({ data: { orgId, name: "Denied", key: `NTX${k}` } })).id;
  for (const p of [projectId, otherProjectId, deniedProjectId]) await ensureFixtureStatuses(p, ["todo"]);
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  // The member holds ITEM_CREATE in the org but not on `deniedProjectId`.
  await prisma.orgMember.update({
    where: { orgId_userId: { orgId, userId: memberId } },
    data: { abacRules: { rules: [{ effect: "deny", actions: ["ITEM_CREATE"], conditions: [{ attr: "projectId", op: "eq", value: deniedProjectId }] }] } },
  });
  channelId = (await prisma.chatChannel.create({ data: { orgId, kind: "CHANNEL", name: "notes", projectId, createdById: ownerId } })).id;
  deniedChannelId = (await prisma.chatChannel.create({ data: { orgId, kind: "CHANNEL", name: "denied", projectId: deniedProjectId, createdById: ownerId } })).id;
  const bots = await ensureOrgBots(orgId);
  // Decision 15 applies to a FULL Note-taker; the default is READONLY.
  await prisma.chatBot.update({ where: { id: bots.notetaker.id }, data: { toolScope: "FULL" } });
  owner = await memberToolCtx(orgId, ownerId);
  member = await memberToolCtx(orgId, memberId);
}, 120_000);

afterAll(async () => {
  vi.useRealTimers();
  const botUsers = (await prisma.chatBot.findMany({ where: { orgId }, select: { userId: true } }).catch(() => [])).map((b) => b.userId);
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [...users, ...botUsers] } } }).catch(() => undefined);
});

describe("Note-taker: 3 items, the rest in a draft, and the server's line", () => {
  for (const tenant of ["COMMERCIAL", "GOV"] as const) {
    it(`${tenant}: 3 items, 1 draft with 2 rows, and the line with the absolute link`, async () => {
      await setTenant(tenant);
      const itemsBefore = await prisma.workItem.count({ where: { projectId } });
      const { posted, lastResults } = await run([() => [create("a"), create("b"), create("c"), draft(draftRows(2))]]);
      expect(await prisma.workItem.count({ where: { projectId } })).toBe(itemsBefore + 3);
      const drafted = lastResults[3];
      expect(drafted.error).toBeUndefined();
      const batchId = drafted.batchId as string;
      const b = await prisma.workItemBatch.findUniqueOrThrow({ where: { id: batchId } });
      expect(b).toMatchObject({ conversationId: channelId, createdById: owner.userId, source: "ASSISTANT", status: "DRAFT" });
      expect((b.rows as unknown[]).length).toBe(2);
      expect(posted.endsWith(`\n\n${lineFor(2, batchId)}`)).toBe(true);
      if (tenant === "GOV") {
        // Withheld egress: the model got the draft result with its card emptied.
        expect(drafted).toEqual({ batchId, revision: drafted.revision, rowCount: 2, problemCount: drafted.problemCount, card: {} });
      }
    });
  }

  it("81 overflow rows sent as 40 + 40 + 1: one draft, one line", async () => {
    const { posted } = await run([
      () => [create("a"), create("b"), create("c")],
      () => [draft(draftRows(40))],
      (prev) => [draft(draftRows(40, 40), { batchId: prev[0].batchId, revision: prev[0].revision })],
      (prev) => [draft(draftRows(1, 80), { batchId: prev[0].batchId, revision: prev[0].revision })],
    ]);
    const lines = posted.split("\n").filter((l) => l.startsWith("I drafted"));
    expect(lines).toHaveLength(1);
    const batchId = /plan-items\/([0-9a-f-]{36})/.exec(lines[0])![1];
    expect(lines[0]).toBe(lineFor(81, batchId));
    expect(((await prisma.workItemBatch.findUniqueOrThrow({ where: { id: batchId } })).rows as unknown[]).length).toBe(81);
  });

  it("an append to a draft from an earlier run gets no line", async () => {
    const first = await run([() => [draft(draftRows(1))]]);
    const batchId = first.lastResults[0].batchId as string;
    const revision = first.lastResults[0].revision;
    const { posted } = await run([() => [draft(draftRows(2, 5), { batchId, revision })]]);
    expect(((await prisma.workItemBatch.findUniqueOrThrow({ where: { id: batchId } })).rows as unknown[]).length).toBe(3);
    expect(posted).not.toContain("I drafted");
  });

  it("a draft in another project: refused, no line", async () => {
    const { posted, lastResults } = await run([() => [{ name: "draft_work_item_batch", input: { projectId: otherProjectId, rows: draftRows(2) } }]]);
    // The run is bound to the channel's project, even though the invoker can reach this one.
    expect(lastResults[0].error).toBeDefined();
    expect(lastResults[0].error).not.toMatch(/Too many draft calls/);
    expect(await batches({ projectId: otherProjectId })).toHaveLength(0);
    expect(posted).not.toContain("I drafted");
    expect(posted).not.toContain(`NTO${k}`);
  });

  it("a draft refused on the channel's project (ITEM_CREATE denied there): no draft, no line", async () => {
    const before = (await batches({ projectId: deniedProjectId })).length;
    const { posted, lastResults } = await run(
      [() => [{ name: "draft_work_item_batch", input: { projectId: deniedProjectId, rows: draftRows(2) } }]],
      { actor: member, channel: deniedChannelId },
    );
    // The draft tool was offered, and the refusal is the project-level one, not the rate limit.
    expect(lastResults[0].error).toBeDefined();
    expect(lastResults[0].error).not.toMatch(/not available in this conversation|Too many draft calls/);
    expect((await batches({ projectId: deniedProjectId })).length).toBe(before);
    expect(posted).not.toContain("I drafted");
  });

  it("an API-key invoker: the draft is refused, no line", async () => {
    const keyCtx = { ...owner, auth: { ...owner.auth, isApiKey: true } } as ToolContext;
    const { posted, lastResults } = await run([() => [draft(draftRows(2))]], { actor: keyCtx });
    expect(lastResults[0].error).toBe("Drafting a plan works only in the app, not with an API key. Nothing was saved.");
    expect(posted).not.toContain("I drafted");
  });

  it("COSMOS_PUBLIC_URL unset: the line has no link", async () => {
    delete process.env.COSMOS_PUBLIC_URL;
    const { posted } = await run([() => [draft(draftRows(2))]]);
    expect(posted.endsWith(`\n\nI drafted 2 items for <@${owner.userId}> to review, under Plan items in project ${projectKey} (only they can open it).`)).toBe(true);
    expect(posted).not.toContain("http");
  });

  it("an unclosed code fence in the notes is closed before the line", async () => {
    const { posted } = await run([() => [draft(draftRows(1))]], { finalText: "**Action items**\n```\ncode" });
    expect(posted).toMatch(/```\ncode\n```\n\nI drafted 1 item /);
  });

  it("the draft lookup throws: the notes are still posted, with no line", async () => {
    const real = prisma.workItemBatch.findMany.bind(prisma.workItemBatch);
    vi.spyOn(prisma.workItemBatch, "findMany").mockImplementation(((args: { select?: { project?: unknown } }) => {
      if (args?.select?.project) return Promise.reject(new Error("db down"));
      return real(args as never);
    }) as never);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { posted } = await run([() => [draft(draftRows(2))]]);
    expect(posted).toContain("**Action items**");
    expect(posted).not.toContain("I drafted");
  });
});

describe("the line stays out of later model prompts", () => {
  for (const withLink of [true, false]) {
    for (const tenant of ["GOV", "COMMERCIAL"] as const) {
      it(`${tenant}, ${withLink ? "link" : "no-link"} line: a later Assistant run keeps the notes but not the line`, async () => {
        if (!withLink) delete process.env.COSMOS_PUBLIC_URL;
        const first = await run([() => [draft(draftRows(2))]], { finalText: "MARKERWORD notes" });
        const batchId = first.lastResults[0].batchId as string;
        expect(first.posted).toContain("I drafted 2 items");
        await setTenant(tenant);
        h.runModelTurn.mockReset().mockResolvedValueOnce({ text: "ok", toolUses: [], stopReason: "end_turn" });
        await runChatBot({ bot: "assistant", orgId, orgSlug, channelId, invokerUserId: owner.userId, invokerAuth: owner.auth, prompt: "what next?" });
        const system = (h.runModelTurn.mock.calls[0][0] as Req).system;
        expect(system).toContain("MARKERWORD notes");
        expect(system).not.toContain("I drafted");
        expect(system).not.toContain(batchId);
        // Under withheld egress the key is nowhere in the prompt; under exposed
        // egress the project roster lists it legitimately, so only the history is checked.
        if (tenant === "GOV") expect(system).not.toContain(projectKey);
        else {
          const start = system.indexOf("Recent conversation");
          const end = system.indexOf("The person you are helping works in");
          expect(start).toBeGreaterThanOrEqual(0);
          const hist = system.slice(start, end > start ? end : undefined);
          expect(hist).toContain("MARKERWORD notes");
          expect(hist).not.toContain(projectKey);
        }
      });
    }
  }
});

describe("draftLinkLines: only this invoker's ASSISTANT draft on this channel and project, still a draft", () => {
  it("each filter drops its draft", async () => {
    const seed = (data: Record<string, unknown>) =>
      prisma.workItemBatch.create({
        data: {
          orgId, projectId, createdById: owner.userId, source: "ASSISTANT", conversationId: channelId, status: "DRAFT",
          rows: [{ tempId: "a1", title: "x", typeName: "Task" }], ...data,
        },
      });
    const good = await seed({});
    const others = [
      await seed({ createdById: member.userId }),
      await seed({ conversationId: crypto.randomUUID() }),
      await seed({ status: "COMMITTED" }),
      await seed({ status: "DISCARDED" }),
      await seed({ source: "WIZARD" }),
      await seed({ projectId: otherProjectId }),
    ];
    const toolCalls = [good, ...others].map((b) => ({ name: "draft_work_item_batch", arguments: { projectId }, result: { batchId: b.id, revision: 1 } }));
    const lines = await draftLinkLines({ toolCalls, orgId, orgSlug, channelId, channelProjectId: projectId, invokerUserId: owner.userId });
    expect(lines).toEqual([lineFor(1, good.id, false)]);
  });

  it("says \"more\" only when a create may have made an item", async () => {
    const good = await prisma.workItemBatch.create({
      data: {
        orgId, projectId, createdById: owner.userId, source: "ASSISTANT", conversationId: channelId, status: "DRAFT",
        rows: [{ tempId: "a1", title: "x", typeName: "Task" }],
      },
    });
    const drafted = { name: "draft_work_item_batch", arguments: { projectId }, result: { batchId: good.id, revision: 1 } };
    const lines = (create: { name: string; arguments: Record<string, unknown>; result: unknown }) =>
      draftLinkLines({ toolCalls: [create, drafted], orgId, orgSlug, channelId, channelProjectId: projectId, invokerUserId: owner.userId });
    const refused = { name: "create_work_item", arguments: {}, result: { error: "Limit reached: …" } };
    const notCreated = { name: "create_work_item", arguments: {}, result: { created: false } };
    const created = { name: "create_work_item", arguments: {}, result: { created: true } };
    expect(await lines(refused)).toEqual([lineFor(1, good.id, false)]);
    expect(await lines(notCreated)).toEqual([lineFor(1, good.id, false)]);
    expect(await lines(created)).toEqual([lineFor(1, good.id, true)]);
  });
});
