// @vitest-environment node
//
// `draft_work_item_batch`: Cosmo drafts a plan for review and creates no work
// item. Through the executor and through the real agent loop (the model is
// doubled), against a real database: who may draft where, appends only to
// Cosmo's own draft from the same conversation, each refusal in its own words
// (also under withheld egress), the size and rate limits, the chat card, and
// the reply when the loop runs out of tool calls.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  runModelTurn: vi.fn(),
  policy: { deniedDomains: [] as string[] },
}));
vi.mock("../egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn: h.runModelTurn, logEgressDecision: vi.fn() }));
vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<object>()), logAudit: vi.fn(async () => undefined) }));
vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: vi.fn(async () => ({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false })),
}));
vi.mock("../policy", () => ({
  getAgentPolicy: vi.fn(async () => ({ allowedTools: null, deniedTools: [], deniedDomains: h.policy.deniedDomains, maxResultLimit: null, allowedProjectIds: null })),
}));

import { prisma } from "@/lib/db/client";
import { logAudit } from "@/lib/audit";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { createBatch } from "@/lib/work-items/batch/drafts.server";
import { toolCallToArtifact, toolCallToDraftArtifact } from "@/lib/assistant/artifacts";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import type { ToolContext } from "../executors/_ctx";
import { draftWorkItemBatch } from "../executors/work-item-batches";
import { runAgentLoop } from "../agent-loop";
import { INVALID_INPUT_REFUSAL, VERBATIM_REFUSALS } from "../egress/refusal";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const k = stamp.slice(-4).toUpperCase();
const users: string[] = [];
let orgId = "", projectId = "", projectKey = "";
let otherProjectId = "", hiddenProjectId = "", archivedProjectId = "", deniedProjectId = "", capProjectId = "";
let ownerId = "", memberId = "", viewerId = "";
let owner: ToolContext, member: ToolContext, viewer: ToolContext;
let featureTypeId = "", epicId = "", otherPiId = "";

const REFUSE = {
  noConversation: "Drafting a plan works only in the assistant panel. Nothing was saved.",
  apiKey: "Drafting a plan works only in the app, not with an API key. Nothing was saved.",
  pi: "That PI is not in this project. Nothing was saved.",
  rate: "Too many draft calls in a minute. Wait a minute, then try again. Nothing was saved.",
  notFound: "Draft not found. Start a new draft without batchId. Nothing was saved.",
  closed: "That draft was already created or discarded. Start a new draft. Nothing was saved.",
  changed: "That revision is not the draft's current one. Use the revision from your latest result for this draft. If you did, the draft was changed on its page: ask the user to finish it there. Nothing was saved.",
  unsavable: "A row holds a character that can't be saved (a NUL or a broken Unicode character). Remove it and send the rows again. Nothing was saved.",
  clash: "A tempId in these rows repeats, or is already in the draft. Use new tempIds. Nothing was saved.",
  rows: "A draft can hold at most 250 items. Start a second draft for the rest. Nothing was saved.",
  size: "The draft would be too large (over 1.5 MB). Shorten the descriptions or start a second draft. Nothing was saved.",
  drafts: "You have 20 open drafts in this project. Ask the user to finish or discard one first. Nothing was saved.",
};

/** Fake only `Date`, and move it on, so every test starts with full rate buckets. */
let clock = Date.parse("2030-01-01T00:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock += 3_600_000;
  vi.setSystemTime(clock);
  h.policy.deniedDomains = [];
});
afterEach(() => vi.useRealTimers());

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}@draft-tool.test`, displayName: name } });
  users.push(u.id);
  return u.id;
}

const rows = (n: number, prefix = "r", extra: Partial<BatchRowDraft> = {}): BatchRowDraft[] =>
  Array.from({ length: n }, (_, i) => ({ tempId: `${prefix}${i}`, title: `${prefix} item ${i}`, typeName: "Feature", ...extra }));

const as = (ctx: ToolContext, conversationId: string | undefined = randomUUID()) => ({ ...ctx, conversationId });
type Out = Record<string, unknown> & { error?: string };
const draft = (input: Record<string, unknown>, ctx: ToolContext & { conversationId?: string }) =>
  draftWorkItemBatch(input, ctx) as Promise<Out>;

const itemCount = () => prisma.workItem.count({ where: { orgId } });
const batchCount = (where: Record<string, unknown> = {}) => prisma.workItemBatch.count({ where: { orgId, ...where } });
const stored = (id: string) => prisma.workItemBatch.findUniqueOrThrow({ where: { id } });

async function conversation(actor: ToolContext = owner) {
  const c = await prisma.assistantConversation.create({ data: { orgId, userId: actor.userId, title: "Plan" } });
  await prisma.assistantMessage.create({ data: { conversationId: c.id, role: "USER", content: "draft the plan" } });
  return c.id;
}

type ToolUse = { name: string; input: Record<string, unknown> | ((prev: Out | undefined) => Record<string, unknown>) };

/** One run through the real loop: each entry is one model turn's single tool call. */
async function run(conversationId: string, turns: ToolUse[], opts: { maxIterations?: number; actor?: ToolContext } = {}) {
  h.runModelTurn.mockReset();
  const seen: Out[] = [];
  let n = 0;
  for (const t of turns) {
    h.runModelTurn.mockImplementationOnce(async (req: { messages: { role: string; content: unknown }[] }) => {
      const prev = lastResult(req.messages);
      if (prev) seen.push(prev);
      const input = typeof t.input === "function" ? t.input(prev) : t.input;
      return { text: "", toolUses: [{ id: `tu-${n++}`, name: t.name, input }], stopReason: "tool_use" };
    });
  }
  h.runModelTurn.mockImplementationOnce(async (req: { messages: { role: string; content: unknown }[] }) => {
    const prev = lastResult(req.messages);
    if (prev) seen.push(prev);
    return { text: "I drafted the plan. Review it before anything is created.", toolUses: [], stopReason: "end_turn" };
  });
  const actor = opts.actor ?? owner;
  const res = await runAgentLoop({
    orgId, userId: actor.userId, auth: actor.auth, tenantClass: "commercial", conversationId,
    systemPrompt: "sys", initialPrompt: "hi", ...(opts.maxIterations && { maxIterations: opts.maxIterations }),
  });
  return { res, seen };
}
function lastResult(messages: { role: string; content: unknown }[]): Out | undefined {
  const m = messages.at(-1);
  if (!m || !Array.isArray(m.content)) return undefined;
  const b = (m.content as { type: string; content: string }[]).find((x) => x.type === "tool_result");
  return b ? JSON.parse(b.content) : undefined;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `draft ${stamp}`, slug: `draft-${stamp}` } })).id;
  ownerId = await user("owner");
  memberId = await user("member");
  viewerId = await user("viewer");
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  await prisma.orgMember.create({ data: { orgId, userId: memberId, role: "MEMBER" } });
  await prisma.orgMember.create({ data: { orgId, userId: viewerId, role: "VIEWER" } });
  projectKey = `DRF${k}`;
  projectId = (await prisma.project.create({ data: { orgId, name: "Draft", key: projectKey } })).id;
  otherProjectId = (await prisma.project.create({ data: { orgId, name: "Other", key: `OTH${k}` } })).id;
  hiddenProjectId = (await prisma.project.create({ data: { orgId, name: "Hidden", key: `HID${k}`, teamScopedAccess: true } })).id;
  archivedProjectId = (await prisma.project.create({ data: { orgId, name: "Old", key: `OLD${k}`, archived: true } })).id;
  deniedProjectId = (await prisma.project.create({ data: { orgId, name: "Denied", key: `DEN${k}` } })).id;
  // Its own project, so the open-drafts cap test counts only its own drafts.
  capProjectId = (await prisma.project.create({ data: { orgId, name: "Cap", key: `CAP${k}` } })).id;
  for (const p of [projectId, otherProjectId, hiddenProjectId, archivedProjectId, deniedProjectId, capProjectId]) await ensureFixtureStatuses(p);
  // The member may not create items in `deniedProjectId`, and may not read `otherProjectId` at all.
  await prisma.orgMember.update({
    where: { orgId_userId: { orgId, userId: memberId } },
    data: {
      abacRules: {
        rules: [
          { effect: "deny", actions: ["ITEM_CREATE"], conditions: [{ attr: "projectId", op: "eq", value: deniedProjectId }] },
          { effect: "deny", actions: ["PROJECT_READ"], conditions: [{ attr: "projectId", op: "eq", value: otherProjectId }] },
        ],
      },
    },
  });
  const epicType = await prisma.workItemType.create({ data: { orgId, key: `epic-${stamp}`, name: "Epic" } });
  featureTypeId = (await prisma.workItemType.create({ data: { orgId, key: `feature-${stamp}`, name: "Feature", defaultParentTypeKey: epicType.key } })).id;
  await prisma.workItemType.create({ data: { orgId, key: `bug-a-${stamp}`, name: "Bug" } });
  await prisma.workItemType.create({ data: { orgId, key: `bug-b-${stamp}`, name: "Bug" } });
  epicId = (await createFixtureWorkItem({ orgId, projectId, workItemTypeId: epicType.id, createdById: ownerId, title: "Existing epic", columnKey: "todo" })).id;
  otherPiId = (await prisma.interval.create({
    data: {
      orgId, projectId: otherProjectId, intervalKind: "PROGRAM_INCREMENT", number: 1, name: "PI",
      startDate: new Date("2030-01-01T00:00:00Z"), endDate: new Date("2030-03-31T00:00:00Z"),
    },
  })).id;
  owner = await memberToolCtx(orgId, ownerId);
  member = await memberToolCtx(orgId, memberId);
  viewer = await memberToolCtx(orgId, viewerId);
}, 120_000);

afterAll(async () => {
  vi.useRealTimers();
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

describe("a draft, and nothing created", () => {
  it("makes an ASSISTANT draft in this conversation, and zero work items", async () => {
    const before = await itemCount();
    const conv = randomUUID();
    const out = await draft({ projectId, rows: rows(3) }, as(owner, conv));
    expect(out.error).toBeUndefined();
    expect(Object.keys(out).sort()).toEqual(["batchId", "card", "problemCount", "revision", "rowCount"]);
    expect(out.rowCount).toBe(3);
    const b = await stored(out.batchId as string);
    expect(b).toMatchObject({ status: "DRAFT", source: "ASSISTANT", conversationId: conv, createdById: ownerId, projectId });
    expect(await itemCount()).toBe(before);
  });

  it("resolves a custom type by name, keeps an unknown or ambiguous one as a row error, and links an existing parent", async () => {
    const out = await draft({
      projectId,
      rows: [
        { tempId: "f", title: "Feature row", typeName: "Feature", parent: { itemId: epicId } },
        { tempId: "u", title: "Unknown", typeName: "Spaceship" },
        { tempId: "a", title: "Ambiguous", typeName: "Bug" },
      ],
    }, as(owner));
    const b = await stored(out.batchId as string);
    const saved = b.rows as unknown as BatchRowDraft[];
    expect(saved).toHaveLength(3);
    expect(saved[0]).toMatchObject({ workItemTypeId: featureTypeId, parent: { itemId: epicId } });
    expect(saved[1].typeName).toBe("Spaceship");
    expect(saved[2].typeName).toBe("Bug");
    expect(out.problemCount).toBeGreaterThanOrEqual(2);
  });

  it("the executor's real result gives a draft card with the Review plan link; toolCallToArtifact gives none", async () => {
    const out = await draft({ projectId, rows: rows(3) }, as(owner));
    const tc = { id: "tu-1", name: "draft_work_item_batch", arguments: {}, result: out };
    const card = toolCallToDraftArtifact(tc, { orgSlug: "acme" });
    expect(card).toMatchObject({
      url: `/acme/projects/${projectKey}/plan-items/${out.batchId}`,
      rowCount: 3,
      groups: [{ type: "Feature", titles: ["r item 0", "r item 1", "r item 2"] }],
    });
    expect(toolCallToArtifact(tc, { orgSlug: "acme" })).toBeNull();
  });
});

describe("who may draft where", () => {
  it("no ITEM_CREATE: refused, no draft", async () => {
    const before = await batchCount();
    expect((await draft({ projectId, rows: rows(1) }, as(viewer))).error).toBe("Insufficient permissions");
    expect(await batchCount()).toBe(before);
  });

  it("an API-key run: refused, no draft", async () => {
    const before = await batchCount();
    const keyCtx = { ...owner, auth: { ...owner.auth, isApiKey: true } };
    expect((await draft({ projectId, rows: rows(1) }, as(keyCtx))).error).toBe(REFUSE.apiKey);
    expect(await batchCount()).toBe(before);
  });

  it("no conversation (a run outside the assistant panel): refused", async () => {
    expect((await draft({ projectId, rows: rows(1) }, { ...owner })).error).toBe(REFUSE.noConversation);
  });

  it("a hidden project, an archived one, one without PROJECT_READ: 'Project not found'; a policy against ITEM_CREATE there: its words", async () => {
    const before = await batchCount();
    expect((await draft({ projectId: hiddenProjectId, rows: rows(1) }, as(member))).error).toBe("Project not found");
    expect((await draft({ projectId: archivedProjectId, rows: rows(1) }, as(owner))).error).toBe("Project not found");
    expect((await draft({ projectId: otherProjectId, rows: rows(1) }, as(member))).error).toBe("Project not found");
    expect((await draft({ projectId: deniedProjectId, rows: rows(1) }, as(member))).error).toBe("Access denied by policy");
    expect(await batchCount()).toBe(before);
  });

  it("a PI of another project: the PI text, no draft; a PI with batchId: 'Invalid input:'", async () => {
    const before = await batchCount();
    expect((await draft({ projectId, piIntervalId: otherPiId, rows: rows(1) }, as(owner))).error).toBe(REFUSE.pi);
    expect(await batchCount()).toBe(before);
    const out = await draft({ projectId, piIntervalId: otherPiId, batchId: randomUUID(), revision: 0, rows: rows(1) }, as(owner));
    expect(out.error).toMatch(/^Invalid input:/);
    expect((await draft({ projectId, rows: rows(41) }, as(owner))).error).toMatch(/^Invalid input:/);
    expect((await draft({ projectId, batchId: randomUUID(), rows: rows(1) }, as(owner))).error).toMatch(/^Invalid input:/);
  });

  it("a policy that denies the work_items domain: the call is blocked by that policy, no draft", async () => {
    h.policy.deniedDomains = ["work_items"];
    const before = await batchCount();
    const { seen } = await run(await conversation(), [{ name: "draft_work_item_batch", input: { projectId, rows: rows(1) } }]);
    expect(seen[0].error).toMatch(/work_items/);
    expect(await batchCount()).toBe(before);
  });

  it("20 open drafts in the project: the drafts text, no 21st draft", async () => {
    for (let i = 0; i < 20; i++) await createBatch(owner.auth, { orgId, projectId: capProjectId }, { rows: rows(1) }, "WIZARD");
    const before = await batchCount({ projectId: capProjectId });
    expect(await draft({ projectId: capProjectId, rows: rows(1) }, as(owner))).toEqual({ error: REFUSE.drafts });
    expect(await batchCount({ projectId: capProjectId })).toBe(before);
  });

  // Drafts in `otherProjectId`, so the main project stays under the open-drafts cap.
  it("a NUL or a lone surrogate in a row: the unsavable text, no draft, no append", async () => {
    const conv = randomUUID();
    const before = await batchCount();
    expect(await draft({ projectId, rows: [{ tempId: "n", title: "a\u0000b" }] }, as(owner, conv))).toEqual({ error: REFUSE.unsavable });
    expect(await draft({ projectId, rows: [{ tempId: "n", title: "a\uD800b" }] }, as(owner, conv))).toEqual({ error: REFUSE.unsavable });
    expect(await draft({ projectId, rows: [{ tempId: "n", description: "\uDC00" }] }, as(owner, conv))).toEqual({ error: REFUSE.unsavable });
    expect(await batchCount()).toBe(before);
    // A whole pair (an emoji) is fine.
    const d = await draft({ projectId: otherProjectId, rows: [{ tempId: "e", title: "ship \u{1F680}" }] }, as(owner, conv));
    expect(d.error).toBeUndefined();
    const out = await draft({ projectId: otherProjectId, batchId: d.batchId, revision: d.revision, rows: [{ tempId: "f", title: "x\u0000" }] }, as(owner, conv));
    expect(out).toEqual({ error: REFUSE.unsavable });
    expect(((await stored(d.batchId as string)).rows as unknown[]).length).toBe(1);
  });
});

describe("appends only to Cosmo's own draft from this conversation", () => {
  it("a wizard draft, another conversation's, another user's: 'not found', no detail", async () => {
    const conv = randomUUID();
    const wizard = await createBatch(owner.auth, { orgId, projectId }, { rows: rows(1) }, "WIZARD");
    const theirs = await draft({ projectId, rows: rows(1) }, as(owner, randomUUID()));
    const members = await draft({ projectId, rows: rows(1) }, as(member, conv));
    for (const [batchId, revision] of [[wizard.id, wizard.revision], [theirs.batchId, theirs.revision], [members.batchId, members.revision]]) {
      const out = await draft({ projectId, batchId, revision, rows: rows(1, "x") }, as(owner, conv));
      expect(out).toEqual({ error: REFUSE.notFound });
    }
    expect(((await stored(wizard.id)).rows as unknown[]).length).toBe(1);
  });

  it("after Create, after discard, at an old revision: each its own refusal, rows unchanged", async () => {
    const conv = randomUUID();
    const mk = () => draft({ projectId, rows: rows(2) }, as(owner, conv));
    const committed = await mk();
    await prisma.workItemBatch.update({ where: { id: committed.batchId as string }, data: { status: "COMMITTED" } });
    const discarded = await mk();
    await prisma.workItemBatch.update({ where: { id: discarded.batchId as string }, data: { status: "DISCARDED" } });
    const moved = await mk();
    await prisma.workItemBatch.update({ where: { id: moved.batchId as string }, data: { revision: { increment: 1 } } });
    const add = (d: Out) => draft({ projectId, batchId: d.batchId, revision: d.revision, rows: rows(1, "x") }, as(owner, conv));
    expect(await add(committed)).toEqual({ error: REFUSE.closed });
    expect(await add(discarded)).toEqual({ error: REFUSE.closed });
    expect(await add(moved)).toEqual({ error: REFUSE.changed });
    for (const d of [committed, discarded, moved]) expect(((await stored(d.batchId as string)).rows as unknown[]).length).toBe(2);
  });

  it("a tempId repeated in a chunk, or already stored: the clash text, draft unchanged", async () => {
    const conv = randomUUID();
    const d = await draft({ projectId, rows: rows(2) }, as(owner, conv));
    const repeat = await draft({ projectId, batchId: d.batchId, revision: d.revision, rows: [{ tempId: "z" }, { tempId: "z" }] }, as(owner, conv));
    expect(repeat).toEqual({ error: REFUSE.clash });
    const again = await draft({ projectId, batchId: d.batchId, revision: d.revision, rows: [{ tempId: "r0" }] }, as(owner, conv));
    expect(again).toEqual({ error: REFUSE.clash });
    const b = await stored(d.batchId as string);
    expect(b.revision).toBe(d.revision);
    expect((b.rows as unknown[]).length).toBe(2);
  });

  it("past 250 rows: the row text", async () => {
    const conv = randomUUID();
    const d = await createBatch(owner.auth, { orgId, projectId }, { rows: rows(240, "s"), conversationId: conv }, "ASSISTANT");
    const out = await draft({ projectId, batchId: d.id, revision: d.revision, rows: rows(11, "t") }, as(owner, conv));
    expect(out).toEqual({ error: REFUSE.rows });
  });

  it("an append past 1.5 MB: the size text, revision and rows kept; a 40-row create over 1.5 MB is refused", async () => {
    const conv = randomUUID();
    // Multibyte text: 40 × 20,000 plain characters would be only 0.8 MB.
    const big = "é".repeat(19_000);
    const d = await draft({ projectId, rows: rows(30, "a", { description: big }) }, as(owner, conv));
    expect(d.error).toBeUndefined();
    const out = await draft({ projectId, batchId: d.batchId, revision: d.revision, rows: rows(30, "b", { description: big }) }, as(owner, conv));
    expect(out).toEqual({ error: REFUSE.size });
    const b = await stored(d.batchId as string);
    expect(b.revision).toBe(d.revision);
    expect((b.rows as unknown[]).length).toBe(30);
    const before = await batchCount();
    expect(await draft({ projectId, rows: rows(40, "c", { description: "é".repeat(20_000) }) }, as(owner))).toEqual({ error: REFUSE.size });
    expect(await batchCount()).toBe(before);
  });
});

describe("the rate limit", () => {
  it("the 6th create and the 31st append in a burst are refused; one more passes after the refill", async () => {
    const conv = randomUUID();
    const made: Out[] = [];
    for (let i = 0; i < 5; i++) made.push(await draft({ projectId, rows: rows(1) }, as(owner, conv)));
    expect(made.every((m) => m.error === undefined)).toBe(true);
    expect(await draft({ projectId, rows: rows(1) }, as(owner, conv))).toEqual({ error: REFUSE.rate });
    vi.setSystemTime((clock += 12_000));
    expect((await draft({ projectId, rows: rows(1) }, as(owner, conv))).error).toBeUndefined();

    let cur = made[0];
    for (let i = 0; i < 30; i++) {
      cur = await draft({ projectId, batchId: cur.batchId, revision: cur.revision, rows: [{ tempId: `p${i}` }] }, as(owner, conv));
      expect(cur.error).toBeUndefined();
    }
    expect(await draft({ projectId, batchId: cur.batchId, revision: cur.revision, rows: [{ tempId: "q" }] }, as(owner, conv))).toEqual({ error: REFUSE.rate });
    vi.setSystemTime((clock += 2_000));
    expect((await draft({ projectId, batchId: cur.batchId, revision: cur.revision, rows: [{ tempId: "q" }] }, as(owner, conv))).error).toBeUndefined();
  });
});

describe("through the agent loop", () => {
  const chunk = (from: number, n: number, parentOf?: (i: number) => string): BatchRowDraft[] =>
    Array.from({ length: n }, (_, j) => {
      const i = from + j;
      return { tempId: `t${i}`, title: `Planned ${i}`, typeName: "Feature", ...(parentOf && { parent: { tempId: parentOf(i) } }) };
    });

  it("a 100-row plan over three calls lands in one draft, parents across calls linked, nothing created", async () => {
    const before = await itemCount();
    const conv = await conversation();
    const next = (rowsIn: BatchRowDraft[]) => (prev: Out | undefined) => ({ projectId, batchId: prev!.batchId, revision: prev!.revision, rows: rowsIn });
    const { seen, res } = await run(conv, [
      { name: "draft_work_item_batch", input: { projectId, rows: chunk(0, 40) } },
      { name: "draft_work_item_batch", input: next(chunk(40, 40, (i) => `t${i - 40}`)) },
      { name: "draft_work_item_batch", input: next(chunk(80, 20, (i) => `t${i - 80}`)) },
    ]);
    expect(seen.map((s) => s.error)).toEqual([undefined, undefined, undefined]);
    expect(new Set(seen.map((s) => s.batchId)).size).toBe(1);
    const b = await stored(seen[2].batchId as string);
    const saved = b.rows as unknown as BatchRowDraft[];
    expect(saved).toHaveLength(100);
    expect(saved[95].parent).toEqual({ tempId: "t15" });
    expect(await itemCount()).toBe(before);
    expect(res.toolCalls).toHaveLength(3);
  });

  it("a saved draft writes the drafted audit event; a refused call writes none", async () => {
    const audit = vi.mocked(logAudit);
    audit.mockClear();
    const { seen } = await run(await conversation(), [
      { name: "draft_work_item_batch", input: { projectId: otherProjectId, rows: rows(1) } },
      { name: "draft_work_item_batch", input: { projectId: archivedProjectId, rows: rows(1) } },
    ]);
    expect(seen.map((s) => s.error === undefined)).toEqual([true, false]);
    const drafted = audit.mock.calls.map((c) => c[0] as { action: string; entityId?: string }).filter((a) => a.action === "assistant.work_item_batch.drafted");
    expect(drafted).toHaveLength(1);
    expect(drafted[0].entityId).toBe(seen[0].batchId);
  });

  describe("under withheld egress", () => {
    let classification = "";
    beforeAll(async () => {
      classification = (await prisma.dataClassification.create({ data: { orgId, level: "CUI", appliedById: ownerId } })).id;
    });
    afterAll(async () => {
      await prisma.dataClassification.delete({ where: { id: classification } }).catch(() => undefined);
    });

    it("three chunk calls land in one draft; the model sees exactly the four numbers and an empty card", async () => {
      const conv = await conversation();
      const next = (rowsIn: BatchRowDraft[]) => (prev: Out | undefined) => ({ projectId, batchId: prev!.batchId, revision: prev!.revision, rows: rowsIn });
      const { seen } = await run(conv, [
        { name: "draft_work_item_batch", input: { projectId, rows: chunk(0, 10) } },
        { name: "draft_work_item_batch", input: next(chunk(10, 10)) },
        { name: "draft_work_item_batch", input: next(chunk(20, 10)) },
      ]);
      for (const s of seen) {
        expect(Object.keys(s).sort()).toEqual(["batchId", "card", "problemCount", "revision", "rowCount"]);
        expect(s.card).toEqual({});
      }
      expect(seen[2].rowCount).toBe(30);
    });

    it("each refusal reaches the model word for word; 'Invalid input:' as its fixed text", async () => {
      for (const text of Object.values(REFUSE)) expect(VERBATIM_REFUSALS.has(text)).toBe(true);
      const conv = await conversation();
      const { seen } = await run(conv, [
        { name: "draft_work_item_batch", input: { projectId, piIntervalId: otherPiId, rows: rows(1) } },
        { name: "draft_work_item_batch", input: { projectId, batchId: randomUUID(), revision: 0, rows: rows(1) } },
        { name: "draft_work_item_batch", input: { projectId, rows: rows(41) } },
      ]);
      expect(seen).toEqual([{ error: REFUSE.pi }, { error: REFUSE.notFound }, { error: INVALID_INPUT_REFUSAL }]);
    });
  });

  it("out of tool calls with only draft calls: the reply says nothing was created; all refused: the plain limit text", async () => {
    const conv = await conversation();
    const ok = await run(conv, [
      { name: "draft_work_item_batch", input: { projectId, rows: chunk(0, 2) } },
      { name: "draft_work_item_batch", input: (p) => ({ projectId, batchId: p!.batchId, revision: p!.revision, rows: chunk(2, 2) }) },
    ], { maxIterations: 2 });
    expect(ok.res.text).toContain("Nothing was created.");
    expect(ok.res.text).not.toContain("They were applied");
    expect(ok.res.text).not.toMatch(/continue/i);

    const refused = await run(await conversation(), [
      { name: "draft_work_item_batch", input: { projectId: archivedProjectId, rows: rows(1) } },
      { name: "draft_work_item_batch", input: { projectId: archivedProjectId, rows: rows(1) } },
    ], { maxIterations: 2 });
    expect(refused.res.text).not.toMatch(/draft|applied/i);
  });
});
