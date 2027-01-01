// @vitest-environment node
//
// The chip's Confirm / Cancel buttons. A Confirm click reserves the preview for
// the run it starts; that run makes exactly the stored call, through every
// check a model's call goes through, and stops with a fixed reply: no model
// turn and no title. A Cancel click closes the preview for good. A click, a
// Cancel and a typed "yes" racing for one preview: exactly one wins, and the
// loser writes nothing.
//
// The real routes, loop, executors and database. The model, the title writer,
// the session and Gmail are doubled.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Pool } from "pg";

process.env.SSO_VAULT_KEY = Buffer.alloc(32, 9).toString("base64");

const h = vi.hoisted(() => ({
  runModelTurn: vi.fn(),
  logEgressDecision: vi.fn(),
  generateConversationTitle: vi.fn(async () => "A title"),
  logAudit: vi.fn<(entry: unknown, db?: unknown) => Promise<undefined>>(async () => undefined),
  auth: { current: null as unknown },
  runtime: { enabledConnectors: null as string[] | null },
  policy: { deniedTools: [] as string[] },
  gmail: { signature: "", sent: [] as { raw: string; threadId?: string }[] },
}));
vi.mock("../egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn: h.runModelTurn, logEgressDecision: h.logEgressDecision }));
vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<object>()), logAudit: h.logAudit }));
vi.mock("@/lib/ai/conversation-title", async (importOriginal) => ({ ...(await importOriginal<object>()), generateConversationTitle: h.generateConversationTitle }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: vi.fn(async () => h.auth.current) }));
vi.mock("@/lib/rate-limit/guard", () => ({ checkRateLimit: vi.fn(() => null) }));
vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: vi.fn(async () => ({ enabledConnectors: h.runtime.enabledConnectors, breadthEnabled: true, mcpEnabled: false })),
}));
vi.mock("../policy", () => ({
  getAgentPolicy: vi.fn(async () => ({ allowedTools: null, deniedTools: h.policy.deniedTools, deniedDomains: [], maxResultLimit: null, allowedProjectIds: null })),
}));
vi.mock("@/lib/integrations/google", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getGmailClient: async () => ({
    users: {
      settings: { sendAs: { list: async () => ({ data: { sendAs: [{ isPrimary: true, signature: h.gmail.signature }] } }) } },
      messages: {
        get: async () => ({ data: { threadId: "th-1", payload: { headers: [{ name: "Message-ID", value: "<orig@x>" }] } } }),
        send: async ({ requestBody }: { requestBody: { raw: string; threadId?: string } }) => {
          h.gmail.sent.push(requestBody);
          return { data: { id: "sent-1", threadId: requestBody.threadId ?? "th-new" } };
        },
      },
    },
  }),
}));

import { prisma } from "@/lib/db/client";
import { checkRateLimit } from "@/lib/rate-limit/guard";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import type { ToolContext } from "../executors/_ctx";
import { runAgentLoop, CLICK_DONE_REPLY, CLICK_NOT_DONE_REPLY } from "../agent-loop";
import { confirmationChannel, confirmationGate, decideConfirmation } from "../confirmation";
import { confirmationHash } from "../confirmation-hash";
import { POST as postMessage } from "@/app/api/v1/orgs/[orgId]/assistant/conversations/[conversationId]/messages/route";
import { POST as postCancel } from "@/app/api/v1/orgs/[orgId]/assistant/conversations/[conversationId]/confirmations/[confirmationId]/cancel/route";
import { GET as getStates } from "@/app/api/v1/orgs/[orgId]/assistant/conversations/[conversationId]/confirmations/route";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const k = stamp.slice(-4).toUpperCase();
const userIds: string[] = [];
let orgId = "", projectId = "", typeId = "", ownerId = "", memberId = "";
let owner: ToolContext, member: ToolContext;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}@example.com`, displayName: name } });
  userIds.push(u.id);
  return u.id;
}
async function note(title: string, authorId = ownerId) {
  return (await prisma.note.create({ data: { orgId, authorId, title, content: "c" } })).id;
}
const noteExists = async (id: string) => (await prisma.note.count({ where: { id } })) === 1;
async function conversation(actor: ToolContext = owner, title = "Talk") {
  const c = await prisma.assistantConversation.create({ data: { orgId, userId: actor.userId, title } });
  await say(c.id, "please do it");
  return c.id;
}
async function say(conversationId: string, content: string) {
  await sleep(15);
  return prisma.assistantMessage.create({ data: { conversationId, role: "USER", content } });
}

type ToolUse = { name: string; input: Record<string, unknown> };
type Result = Record<string, unknown> & { error?: string; confirmationToken?: string };

/** One model-driven run: each entry is one turn's tool calls; then the model stops. */
async function run(conversationId: string, turns: ToolUse[][], actor: ToolContext = owner) {
  h.runModelTurn.mockReset();
  let n = 0;
  for (const t of turns) {
    h.runModelTurn.mockImplementationOnce(async () => ({ text: "", toolUses: t.map((c) => ({ id: `tu-${n++}`, ...c })), stopReason: "tool_use" }));
  }
  h.runModelTurn.mockResolvedValueOnce({ text: "Shall I?", toolUses: [], stopReason: "end_turn" });
  const res = await runAgentLoop({
    orgId, userId: actor.userId, auth: actor.auth, tenantClass: "commercial", conversationId, systemPrompt: "sys", initialPrompt: "hi",
  });
  const last = h.runModelTurn.mock.calls.at(-1)![0] as { messages: { role: string; content: unknown }[] };
  const results: Result[] = [];
  for (const m of last.messages) {
    if (Array.isArray(m.content)) for (const b of m.content as { type: string; content: string }[]) if (b.type === "tool_result") results.push(JSON.parse(b.content));
  }
  return { res, results };
}

/** A preview issued by a real run, as the panel gets it. */
async function preview(conversationId: string, call: ToolUse, actor: ToolContext = owner) {
  const { res, results } = await run(conversationId, [[call]], actor);
  const tc = res.toolCalls[0];
  expect(results[0].status).toBe("confirmation_required");
  expect(tc.proposal).toBeDefined();
  return { id: tc.proposal!.confirmationId, clickable: tc.proposal!.clickable, token: results[0].confirmationToken! };
}

const base = (conversationId: string) => `http://localhost/api/v1/orgs/${orgId}/assistant/conversations/${conversationId}`;
async function clickConfirm(conversationId: string, confirmationId: string, opts: { stream?: boolean; actor?: ToolContext } = {}) {
  h.auth.current = (opts.actor ?? owner).auth;
  h.runModelTurn.mockReset();
  const req = new NextRequest(`${base(conversationId)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(opts.stream && { accept: "text/event-stream" }) },
    body: JSON.stringify({ confirmationId, decision: "confirm" }),
  });
  const res = await postMessage(req, { params: Promise.resolve({ orgId, conversationId }) });
  // Drain a stream to its close, so everything after `done` has run.
  const text = await res.text();
  return { status: res.status, text };
}
async function clickCancel(conversationId: string, confirmationId: string, actor: ToolContext = owner) {
  h.auth.current = actor.auth;
  const req = new NextRequest(`${base(conversationId)}/confirmations/${confirmationId}/cancel`, { method: "POST" });
  const res = await postCancel(req, { params: Promise.resolve({ orgId, conversationId, confirmationId }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
async function states(conversationId: string, ids: string[], actor: ToolContext = owner) {
  h.auth.current = actor.auth;
  const req = new NextRequest(`${base(conversationId)}/confirmations?ids=${ids.join(",")}`);
  const res = await getStates(req, { params: Promise.resolve({ orgId, conversationId }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown>[] };
}
const row = (id: string) => prisma.assistantConfirmation.findUniqueOrThrow({ where: { id } });
const decisionMessages = (conversationId: string) => prisma.assistantMessage.findMany({ where: { conversationId, kind: "decision" } });
const lastAssistant = async (conversationId: string) =>
  prisma.assistantMessage.findFirst({ where: { conversationId, role: "ASSISTANT" }, orderBy: { createdAt: "desc" } });
const auditActions = () => h.logAudit.mock.calls.map((c) => (c[0] as { action: string }).action);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `click ${stamp}`, slug: `click-${stamp}` } })).id;
  ownerId = await user("owner");
  memberId = await user("member");
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  await prisma.orgMember.create({ data: { orgId, userId: memberId, role: "MEMBER" } });
  projectId = (await prisma.project.create({ data: { orgId, name: "Click", key: `CLK${k}` } })).id;
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  await ensureFixtureStatuses(projectId, ["todo", "done"], { done: "DONE" });
  owner = await memberToolCtx(orgId, ownerId);
  member = await memberToolCtx(orgId, memberId);
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await pool.end();
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

beforeEach(() => {
  h.logEgressDecision.mockReset();
  h.logAudit.mockClear();
  h.generateConversationTitle.mockClear();
  h.runtime.enabledConnectors = null;
  h.policy.deniedTools = [];
  h.gmail.sent.length = 0;
  h.gmail.signature = "";
});

describe("Confirm: the click makes exactly the previewed change, with no model turn", () => {
  it.each([false, true])("deletes the note once (stream: %s); no model call, no title, a fixed reply", async (stream) => {
    const id = await note(`n-${stream}`);
    const conv = await conversation(owner, "New conversation"); // the default title: eligible for auto-title
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    expect(p.clickable).toBe(true);
    expect(await noteExists(id)).toBe(true);

    const res = await clickConfirm(conv, p.id, { stream });
    expect(res.status).toBe(stream ? 200 : 201);
    expect(await noteExists(id)).toBe(false);
    expect(h.runModelTurn).not.toHaveBeenCalled();
    expect(h.generateConversationTitle).not.toHaveBeenCalled();
    expect((await lastAssistant(conv))?.content).toBe(CLICK_DONE_REPLY);
    const r = await row(p.id);
    expect(r.usedAt).not.toBeNull();
    expect(r.approvedMessageId).not.toBeNull();
    const receipts = await decisionMessages(conv);
    expect(receipts.map((m) => m.content)).toEqual(["Confirmed: delete note"]);
    expect(r.approvedMessageId).toBe(receipts[0].id);
    expect(auditActions()).toContain("assistant.confirmation.approved");

    // A second click on the same preview: refused, nothing more written.
    const again = await clickConfirm(conv, p.id);
    expect(again.status).toBe(409);
    expect(JSON.parse(again.text).state).toBe("confirmed");
    expect(await decisionMessages(conv)).toHaveLength(1);
  });

  it("a confirm-class tool that isn't click-eligible: 409, nothing changes", async () => {
    const item = await createFixtureWorkItem({ orgId, projectId, workItemTypeId: typeId, createdById: ownerId, title: "keep", columnKey: "todo" });
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_work_item", input: { itemId: item.id } });
    expect(p.clickable).toBe(false);
    const res = await clickConfirm(conv, p.id);
    expect(res.status).toBe(409);
    expect(JSON.parse(res.text).state).toBe("not_clickable");
    expect(await prisma.workItem.count({ where: { id: item.id } })).toBe(1);
    expect(await decisionMessages(conv)).toHaveLength(0);
  });

  it("another user's preview, or another conversation's: 404 and nothing written", async () => {
    const id = await note("theirs");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    const otherConv = await conversation();
    expect((await clickConfirm(otherConv, p.id)).status).toBe(404);
    const memberConv = await conversation(member);
    expect((await clickConfirm(memberConv, p.id, { actor: member })).status).toBe(404);
    expect((await clickCancel(memberConv, p.id, member)).status).toBe(404);
    expect(await noteExists(id)).toBe(true);
    expect((await row(p.id)).approvedMessageId).toBeNull();
  });

  it("another member of the org, using the owner's own conversation id: Cancel and Confirm are both 404", async () => {
    const id = await note("owner's conversation");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    expect((await clickCancel(conv, p.id, member)).status).toBe(404);
    expect((await clickConfirm(conv, p.id, { actor: member })).status).toBe(404);
    const r = await row(p.id);
    expect(r.cancelledAt).toBeNull();
    expect(r.approvedMessageId).toBeNull();
    expect(await noteExists(id)).toBe(true);
    expect(await decisionMessages(conv)).toHaveLength(0);
  });

  it("an API key can't click", async () => {
    const id = await note("key");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    h.auth.current = { ...owner.auth, isApiKey: true };
    const req = new NextRequest(`${base(conv)}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmationId: p.id, decision: "confirm" }) });
    expect((await postMessage(req, { params: Promise.resolve({ orgId, conversationId: conv }) })).status).toBe(403);
    const cancelReq = new NextRequest(`${base(conv)}/confirmations/${p.id}/cancel`, { method: "POST" });
    expect((await postCancel(cancelReq, { params: Promise.resolve({ orgId, conversationId: conv, confirmationId: p.id }) })).status).toBe(403);
    const getReq = new NextRequest(`${base(conv)}/confirmations?ids=${p.id}`);
    expect((await getStates(getReq, { params: Promise.resolve({ orgId, conversationId: conv }) })).status).toBe(403);
    expect(await noteExists(id)).toBe(true);
  });

  it("a click approved just before expiry still runs once (the claim doesn't re-check expiry)", async () => {
    const id = await note("late");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    const approved = await decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: p.id, decision: "confirm", receipt: () => "Confirmed: delete note" });
    expect(approved.ok).toBe(true);
    // Expired between the click and the claim.
    await prisma.assistantConfirmation.update({ where: { id: p.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await runAgentLoop({
      orgId, userId: ownerId, auth: owner.auth, tenantClass: "commercial", conversationId: conv, systemPrompt: "s", initialPrompt: "",
      runMessageId: (approved as { messageId: string }).messageId, forcedConfirmationId: p.id,
    });
    expect(res.text).toBe(CLICK_DONE_REPLY);
    expect(await noteExists(id)).toBe(false);
  });
});

describe("Cancel closes the preview for good", () => {
  it("writes the decision; then neither a click nor a typed yes can make the change", async () => {
    const id = await note("cancel me");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    const c = await clickCancel(conv, p.id);
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ state: "cancelled", content: "Cancelled: delete note" });
    expect(auditActions()).toContain("assistant.confirmation.cancelled");
    expect(checkRateLimit).toHaveBeenCalledWith(expect.anything(), "chat.message", ownerId, expect.anything());

    expect((await clickConfirm(conv, p.id)).status).toBe(409);
    await say(conv, "yes");
    const typed = await run(conv, [[{ name: "delete_note", input: { noteId: id, confirmationToken: p.token } }]]);
    expect(typed.results[0].error).toMatch(/cancelled/i);
    const sys = (h.runModelTurn.mock.calls[0][0] as { system: string }).system;
    expect(sys).not.toContain(p.token); // no longer offered as waiting
    expect(await noteExists(id)).toBe(true);
    expect((await clickCancel(conv, p.id)).status).toBe(409);
  });
});

describe("races: exactly one answer wins, and the loser writes nothing", () => {
  it("two Confirm clicks at once", async () => {
    const id = await note("cc");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    const decide = () => decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: p.id, decision: "confirm", receipt: () => "Confirmed: delete note" });
    const out = await Promise.all([decide(), decide(), decide()]);
    expect(out.filter((o) => o.ok)).toHaveLength(1);
    expect(await decisionMessages(conv)).toHaveLength(1);
  });

  it("Confirm against Cancel", async () => {
    const id = await note("cx");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    const out = await Promise.all([
      decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: p.id, decision: "confirm", receipt: () => "Confirmed" }),
      decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: p.id, decision: "cancel", receipt: () => "Cancelled" }),
    ]);
    expect(out.filter((o) => o.ok)).toHaveLength(1);
    expect(await decisionMessages(conv)).toHaveLength(1);
    const r = await row(p.id);
    expect([r.approvedMessageId !== null, r.cancelledAt !== null].filter(Boolean)).toHaveLength(1);
  });

  it.each(["cancel", "confirm"] as const)("a typed yes against a %s click: one wins; the change is made at most once", async (decision) => {
    const id = await note(`t-${decision}`);
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    await say(conv, "yes");
    const channel = (await confirmationChannel({ orgId, userId: ownerId, conversationId: conv }))!;
    const args = { noteId: id, confirmationToken: p.token };
    const [typed, click] = await Promise.all([
      confirmationGate({ channel, orgId, userId: ownerId, toolName: "delete_note", args, execInput: args, ctx: owner, targets: ["noteId"] }),
      decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: p.id, decision, receipt: () => decision }),
    ]);
    expect([typed.kind === "proceed", click.ok].filter(Boolean)).toHaveLength(1);
    const r = await row(p.id);
    expect([r.usedAt, r.approvedMessageId ?? r.cancelledAt].filter((x) => x !== null)).toHaveLength(1);
  });
});

describe("expiry is judged after the lock is held", () => {
  it.each(["confirm", "cancel"] as const)("a %s that waited on the lock past expiry is refused, and writes nothing", async (decision) => {
    const id = await note(`lock-${decision}`);
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    await prisma.assistantConfirmation.update({ where: { id: p.id }, data: { expiresAt: new Date(Date.now() + 1_500) } });
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM assistant_confirmations WHERE id = $1 FOR UPDATE", [p.id]);
      // Starts before expiry, then waits on the lock.
      const pending = decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: p.id, decision, receipt: () => decision });
      await sleep(2_500);
      // The holder changes nothing, so Postgres would not re-check a single UPDATE's WHERE.
      await holder.query("COMMIT");
      const out = await pending;
      expect(out).toEqual({ ok: false, status: 409, state: "expired" });
    } finally {
      holder.release();
    }
    expect(await decisionMessages(conv)).toHaveLength(0);
    expect(h.logAudit).not.toHaveBeenCalled();
    const r = await row(p.id);
    expect(r.approvedMessageId).toBeNull();
    expect(r.cancelledAt).toBeNull();
  });

  it("a typed yes that waited on the lock past expiry is refused", async () => {
    const id = await note("lock-typed");
    const conv = await conversation();
    // Issued so that it expires 1.5 s from now (the token binds its expiry).
    const realNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(realNow - 5 * 60_000 + 1_500);
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    clock.mockRestore();
    await say(conv, "yes");
    const channel = (await confirmationChannel({ orgId, userId: ownerId, conversationId: conv }))!;
    const args = { noteId: id, confirmationToken: p.token };
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM assistant_confirmations WHERE id = $1 FOR UPDATE", [p.id]);
      const pending = confirmationGate({ channel, orgId, userId: ownerId, toolName: "delete_note", args, execInput: args, ctx: owner, targets: ["noteId"] });
      await sleep(2_500);
      await holder.query("COMMIT");
      const out = await pending;
      expect(out.kind).toBe("notice");
      expect(JSON.stringify(out)).toMatch(/expired/);
    } finally {
      holder.release();
    }
    expect((await row(p.id)).usedAt).toBeNull();
  });
});

describe("the clicked run keeps every check, and ends refused when it can't make the change", () => {
  it("agent policy denies the tool: refused before the claim, row refused, reply Not done", async () => {
    const id = await note("policy");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    h.policy.deniedTools = ["delete_note"];
    const res = await clickConfirm(conv, p.id);
    expect(res.status).toBe(201);
    expect(await noteExists(id)).toBe(true);
    const r = await row(p.id);
    expect(r.usedAt).toBeNull();
    expect(r.refusedAt).not.toBeNull();
    expect((await lastAssistant(conv))?.content).toBe(CLICK_NOT_DONE_REPLY);
    // Plain: the chat shows nothing more to point at.
    expect(CLICK_NOT_DONE_REPLY).toBe("Not done.");
    expect(h.logEgressDecision).toHaveBeenCalledWith(expect.objectContaining({ decidedBy: "agentpolicy", toolName: "delete_note" }));
    expect((await states(conv, [p.id])).body[0].state).toBe("refused");
  });

  it("the tool is not offered this run (its connector is off): refused, nothing sent", async () => {
    const conv = await conversation();
    const p = await preview(conv, { name: "send_email", input: { to: "a@acme.us", subject: "Hi", body: "Hello" } });
    h.runtime.enabledConnectors = [];
    await clickConfirm(conv, p.id);
    expect(h.gmail.sent).toHaveLength(0);
    expect((await row(p.id)).refusedAt).not.toBeNull();
    expect(h.logEgressDecision).toHaveBeenCalledWith(expect.objectContaining({ decidedBy: "tool_not_offered_block" }));
  });

  it("a withheld-value handle in the stored arguments: refused before resolving", async () => {
    const id = await note("handle");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    // Stored arguments carrying a handle, with a matching hash (so only the handle rule can refuse it).
    const args = { noteId: "h:aaaaaaaaaaaaaaaaaaaaaaaa" };
    await prisma.assistantConfirmation.update({ where: { id: p.id }, data: { args, argsHash: confirmationHash(args), idsHash: confirmationHash([args.noteId]) } });
    await clickConfirm(conv, p.id);
    expect(await noteExists(id)).toBe(true);
    expect((await row(p.id)).refusedAt).not.toBeNull();
    const calls = (await lastAssistant(conv))?.toolCalls as { result: { error?: string } }[];
    expect(calls[0].result.error).toMatch(/can't be confirmed with a button/);
  });

  it("a preview whose arguments carry a withheld-value handle gets no buttons; the same call without one does", async () => {
    const id = await note("handle-preview");
    const conv = await conversation();
    const channel = (await confirmationChannel({ orgId, userId: ownerId, conversationId: conv }))!;
    const gate = (args: Record<string, unknown>) =>
      confirmationGate({ channel, orgId, userId: ownerId, toolName: "delete_note", args, execInput: { noteId: id }, ctx: owner, targets: ["noteId"] });
    const withHandle = await gate({ noteId: "h:aaaaaaaaaaaaaaaaaaaaaaaa" });
    expect(withHandle.kind === "notice" && withHandle.created?.clickable).toBe(false);
    expect((await row((withHandle as { created: { confirmationId: string } }).created.confirmationId)).clickable).toBe(false);
    const plain = await gate({ noteId: id });
    expect(plain.kind === "notice" && plain.created?.clickable).toBe(true);
  });

  it("an error before the claim leaves the row refused, not reserved", async () => {
    const id = await note("throws");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    const { getRuntimeConfig } = await import("@/lib/runtime-config");
    vi.mocked(getRuntimeConfig).mockRejectedValueOnce(new Error("config down"));
    // The blocking route lets the error out (a 500); the row must still close.
    await expect(clickConfirm(conv, p.id)).rejects.toThrow("config down");
    expect(await noteExists(id)).toBe(true);
    const r = await row(p.id);
    expect(r.refusedAt).not.toBeNull();
    expect(r.usedAt).toBeNull();
  });

  it("the executor refuses after the claim: one dispatch, nothing deleted, row used, a fixed reply with none of its text", async () => {
    const item = await createFixtureWorkItem({ orgId, projectId, workItemTypeId: typeId, createdById: ownerId, title: "c", columnKey: "todo" });
    await prisma.projectMember.create({ data: { projectId, orgMemberId: (await prisma.orgMember.findFirstOrThrow({ where: { orgId, userId: memberId } })).id, role: "MEMBER" } });
    const comment = await prisma.comment.create({ data: { orgId, workItemId: item.id, authorId: ownerId, content: "owner's comment" } });
    const conv = await conversation(member);
    const p = await preview(conv, { name: "delete_comment", input: { commentId: comment.id } }, member);
    await clickConfirm(conv, p.id, { actor: member });
    expect(await prisma.comment.count({ where: { id: comment.id } })).toBe(1);
    expect((await row(p.id)).usedAt).not.toBeNull();
    const reply = await lastAssistant(conv);
    expect(reply?.content).toBe(CLICK_NOT_DONE_REPLY);
    expect(reply?.content).not.toMatch(/author|admin/i);
    const calls = reply?.toolCalls as { result: { error?: string } }[];
    expect(calls[0].result.error).toMatch(/Only the author or an admin/);
  });

  it("a no-op result reads as done", async () => {
    const conv = await conversation();
    const p = await preview(conv, { name: "remove_project_member", input: { projectId, userId: memberId } });
    await prisma.projectMember.deleteMany({ where: { projectId, orgMember: { userId: memberId } } });
    await clickConfirm(conv, p.id);
    expect((await lastAssistant(conv))?.content).toBe(CLICK_DONE_REPLY);
  });

  it("in a clicked run, a different preview's token is refused at the gate", async () => {
    const a = await note("forced"), b = await note("other");
    const conv = await conversation();
    const pa = await preview(conv, { name: "delete_note", input: { noteId: a } });
    const pb = await preview(conv, { name: "delete_note", input: { noteId: b } });
    const approved = await decideConfirmation({ orgId, userId: ownerId, conversationId: conv, confirmationId: pa.id, decision: "confirm", receipt: () => "c" });
    const messageId = (approved as { messageId: string }).messageId;
    const channel = (await confirmationChannel({ orgId, userId: ownerId, conversationId: conv, runMessageId: messageId, forcedConfirmationId: pa.id }))!;
    const args = { noteId: b, confirmationToken: pb.token };
    const out = await confirmationGate({ channel, orgId, userId: ownerId, toolName: "delete_note", args, execInput: args, ctx: owner, targets: ["noteId"] });
    expect(out.kind).toBe("notice");
    expect((await row(pb.id)).usedAt).toBeNull();
  });
});

describe("send_email: what is sent is what the preview showed", () => {
  it("binds the signature at preview; a later change to it is not sent; the text sent equals the text shown", async () => {
    h.gmail.signature = 'Sig <b>Bob</b> <a href="https://x.example">site</a>';
    const conv = await conversation();
    const body = "Numbers: <img src=https://t.example/p.gif> <b>hi</b>";
    const p = await preview(conv, { name: "send_email", input: { to: "a@acme.us", subject: "Q3", body, replyToMessageId: "m-1" } });
    expect(p.clickable).toBe(true);
    const shown = (await states(conv, [p.id])).body[0];
    expect(shown.emailText).toBe(`${body}\n\n-- \nSig Bob site (https://x.example)`);
    expect(shown.newThread).toBe(false);
    // The model never sees what was bound.
    const r0 = await row(p.id);
    expect(JSON.stringify(r0.args)).not.toContain("Sig Bob");

    h.gmail.signature = "A different signature";
    await clickConfirm(conv, p.id);
    expect(h.gmail.sent).toHaveLength(1);
    const mime = Buffer.from(h.gmail.sent[0].raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
    const [headers, encoded] = mime.split("\r\n\r\n");
    expect(headers).toContain("Content-Type: text/plain; charset=utf-8");
    expect(headers).toContain("In-Reply-To: <orig@x>");
    expect(h.gmail.sent[0].threadId).toBe("th-1");
    const sent = Buffer.from(encoded.replace(/\r\n/g, ""), "base64").toString("utf8");
    expect(sent).toBe((shown.emailText as string).replace(/\n/g, "\r\n"));
    expect(sent).not.toContain("A different signature");
  });

  it("a preview from before previews bound the email: refused, nothing sent", async () => {
    const conv = await conversation();
    const p = await preview(conv, { name: "send_email", input: { to: "a@acme.us", subject: "Q3", body: "b" } });
    await prisma.assistantConfirmation.update({ where: { id: p.id }, data: { bound: undefined, boundHash: null } });
    await prisma.$executeRaw`UPDATE assistant_confirmations SET bound = NULL WHERE id = ${p.id}::uuid`;
    await clickConfirm(conv, p.id);
    expect(h.gmail.sent).toHaveLength(0);
  });
});

describe("state endpoint and history", () => {
  it("names a target the caller can read; a preview not theirs or cleaned up reads as gone", async () => {
    const mine = await note("My visible title");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: mine } });
    const missing = "00000000-0000-4000-8000-000000000000";
    const { body } = await states(conv, [p.id, missing]);
    expect(body[0]).toMatchObject({ state: "pending", clickable: true, toolName: "delete_note", targets: [{ id: mine, label: "My visible title" }] });
    expect(body[1]).toEqual({ id: missing, state: "gone" });

    // Someone else's private note: id only.
    const theirs = await note("Secret title", memberId);
    const q = await preview(conv, { name: "delete_note", input: { noteId: theirs } });
    expect((await states(conv, [q.id])).body[0].targets).toEqual([{ id: theirs, label: null, project: "none" }]);
  });

  it("a button's message is shown to the model as a click, and is never what a preview waits after", async () => {
    const id = await note("hist");
    const conv = await conversation();
    const p = await preview(conv, { name: "delete_note", input: { noteId: id } });
    await clickCancel(conv, p.id);
    // A preview issued after the click waits for a message newer than the last TYPED one.
    const typed = await prisma.assistantMessage.findFirstOrThrow({ where: { conversationId: conv, kind: null, role: "USER" }, orderBy: { createdAt: "desc" } });
    const q = await preview(conv, { name: "delete_note", input: { noteId: id } });
    expect((await row(q.id)).afterMessageId).toBe(typed.id);

    // The next typed message's run renders the click as one.
    h.auth.current = owner.auth;
    h.runModelTurn.mockReset().mockResolvedValue({ text: "ok", toolUses: [], stopReason: "end_turn" });
    const req = new NextRequest(`${base(conv)}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "what now?" }) });
    await (await postMessage(req, { params: Promise.resolve({ orgId, conversationId: conv }) })).text();
    const prompt = (h.runModelTurn.mock.calls[0][0] as { messages: { content: string }[] }).messages[0].content;
    expect(prompt).toContain("User clicked: Cancelled: delete note");
    expect(prompt).toContain("User: what now?");
  });

  it("the messages route refuses a body with both content and a confirmation, or neither", async () => {
    const conv = await conversation();
    h.auth.current = owner.auth;
    for (const body of [{ content: "x", confirmationId: "00000000-0000-4000-8000-000000000000", decision: "confirm" }, {}, { confirmationId: "00000000-0000-4000-8000-000000000000" }]) {
      const req = new NextRequest(`${base(conv)}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await postMessage(req, { params: Promise.resolve({ orgId, conversationId: conv }) })).status).toBe(400);
    }
  });
});
