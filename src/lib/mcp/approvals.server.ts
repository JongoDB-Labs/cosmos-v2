/**
 * What a connected app can only ask for (catalog.ts `approval`): deleting,
 * changing many things at once, sharing, and who is on a project.
 *
 * The app's call stores the request and answers with an address. Its person
 * opens that in Cosmos, sees what it would do with their own access, and
 * approves or not. What then runs is the stored request, as the app, with
 * everything about the app and the person read again. So nothing an app says
 * afterwards can change what was approved, and there is no token in the
 * conversation for a planted instruction to make it repeat.
 */
import type { McpActionStatus, McpPendingAction, Prisma } from "@prisma/client";
import { confirmationHash } from "@/lib/ai/confirmation-hash";
import { resolveTargets } from "@/lib/ai/confirmation";
import { argumentNames, hasClosed, hasUnnamed, shownTargets, type Target } from "@/lib/ai/confirmation-view";
import { unnamedReason } from "@/lib/assistant/unnamed-reason";
import { logAudit } from "@/lib/audit";
import { grantContext } from "@/lib/auth/oauth/grants.server";
import { getAuthContext, type SessionUser } from "@/lib/auth/session";
import { openSecret, sealSecret } from "@/lib/crypto/vault";
import { prisma } from "@/lib/db/client";
import { rateLimit } from "@/lib/rate-limit/bucket";
import type { AuthContext } from "@/lib/rbac/check";
import type { McpSession } from "./auth.server";
import { hasNoVisibleName, label, type Person } from "./person-name";
import { nothingToDo, readApprovalArgs } from "./approval-args";
import { factsOf, personNamed, type Facts } from "./approval-facts.server";
import { MCP_TOOLS, toolDefinition, type McpTool } from "./catalog";
import { actorFor, execute, offeredTools, precheck, refuse, type CallResult, type Checked } from "./invoke.server";

const TTL_MS = 15 * 60_000;
const KEEP_MS = 7 * 24 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_WAITING = 10;
/** A person can only weigh so many: a flood of requests is how a bad one gets waved through. */
const PER_HOUR = { capacity: 20, refillPerSecond: 20 / 3600 };

const targetsOf = (tool: McpTool, { args, policy }: Checked, session: McpSession) => {
  const auth = actorFor(session, policy, tool);
  const named = toolDefinition(tool.name)?.confirmTargets ?? ["linkId"];
  return resolveTargets(tool.name, args, { orgId: auth.orgId, userId: auth.userId, auth }, named);
};

const auditAction = (grant: { id: string; orgId: string; userId: string }, what: string, action: Pick<McpPendingAction, "id" | "tool">, extra: object = {}) =>
  logAudit({
    orgId: grant.orgId, userId: grant.userId, action: `mcp.action.${what}`, entity: "mcp_pending_action", entityId: action.id,
    metadata: { tool: action.tool, grantId: grant.id, ...extra },
  });

let sweptAt = 0;
/**
 * Mark what lapsed unanswered, each with its audit row, and clear away old
 * requests, whoever's they are: an app that never comes back would otherwise
 * leave its sealed requests here for good. There is no scheduler to hang it on,
 * so any app's call does it, at most every ten minutes.
 */
export async function sweepRequests(now = false): Promise<void> {
  const at = Date.now();
  if (!now && at - sweptAt < 10 * 60_000) return;
  sweptAt = at;
  const lapsed = await prisma.mcpPendingAction.findMany({ where: { status: "PENDING", expiresAt: { lte: new Date(at) } }, include: { grant: true }, take: 200 });
  for (const row of lapsed) await settle(row);
  await prisma.mcpPendingAction.deleteMany({ where: { status: { not: "PENDING" }, createdAt: { lt: new Date(at - KEEP_MS) } } });
}

/** The app asked. Nothing changes; it gets the address to send its person to. */
export async function propose(session: McpSession, tool: McpTool, input: Record<string, unknown>, origin: string): Promise<CallResult> {
  const checked = await precheck(session, tool, input);
  if ("refused" in checked) return checked.refused;
  const grantId = session.credential.id;
  const rate = rateLimit(`mcp:${grantId}|approvals`, PER_HOUR);
  if (!rate.allowed) return refuse("Too many approval requests this hour. Ask the person to make this change in Cosmos.");

  const now = Date.now();
  await sweepRequests(true);
  const waiting = await prisma.mcpPendingAction.count({ where: { grantId, status: "PENDING", expiresAt: { gt: new Date(now) } } });
  if (waiting >= MAX_WAITING) return refuse(`${MAX_WAITING} requests are already waiting for the person. Let them answer those first.`);

  // From here on, only what the executor takes the input to mean.
  const auth = actorFor(session, checked.policy, tool);
  const read = await readApprovalArgs(tool.name, checked.args, { orgId: auth.orgId, userId: auth.userId, auth });
  if ("error" in read) return refuse(read.error);
  checked.args = read.args;
  const nothing = await nothingToDo(tool.name, read.args, { orgId: auth.orgId, userId: auth.userId, auth });
  if (nothing) return refuse(nothing);

  const targets = await targetsOf(tool, checked, session);
  if ("refusal" in targets) return { value: targets.refusal, isError: true };
  if (targets.ids.length === 0) return refuse("Nothing matches that, so there is nothing to approve.");

  let argsEnc: string;
  try {
    argsEnc = sealSecret(JSON.stringify(checked.args));
  } catch {
    return refuse("This Cosmos instance can't hold approval requests (it has no vault key). Ask the person to make this change in Cosmos.");
  }
  const action = await prisma.mcpPendingAction.create({
    data: {
      grantId, tool: tool.name, argsEnc, targetsHash: confirmationHash(targets.ids), targetCount: targets.ids.length,
      expiresAt: new Date(now + TTL_MS),
    },
  });
  await auditAction({ id: grantId, orgId: session.ctx.orgId, userId: session.ctx.userId }, "pending", action, { targetCount: action.targetCount });
  return {
    isError: false,
    value: {
      status: "approval_required",
      actionId: action.id,
      approvalUrl: `${origin}/approve/${action.id}`,
      targetCount: action.targetCount,
      expiresAt: action.expiresAt.toISOString(),
      note: "Nothing has changed yet. Give the person this link and say what it would do. Only they can approve it, in their browser. Then use get_pending_action to see what happened.",
    },
  };
}

/** What became of a request, for the app that made it and no other. */
export async function pendingAction(session: McpSession, actionId: string): Promise<CallResult> {
  const row = await prisma.mcpPendingAction.findFirst({ where: { id: actionId, grantId: session.credential.id }, include: { grant: true } });
  if (!row) return refuse("This app made no such request.");
  const status = await settle(row);
  return {
    isError: false,
    value: { actionId: row.id, tool: row.tool, status, ...(row.outcome !== null && { outcome: row.outcome }),
      ...(status === "FAILED" && { note: "Cosmos refused it. The person who approved it was shown why." }),
    },
  };
}

/** The numbers and ids in a result. No text: it would be kept past any change to who may read it. */
function outcomeOf(value: unknown): Prisma.InputJsonObject {
  if (!value || typeof value !== "object") return {};
  const o = value as Record<string, unknown>;
  const idsOf = (v: unknown) => (Array.isArray(v) ? v.map((x) => (x as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === "string" && UUID.test(id)) : null);
  const [changed, skipped] = [idsOf(o.items), idsOf(o.skipped)];
  return {
    ...Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === "number" || typeof v === "boolean")) as Record<string, number | boolean>,
    ...(typeof o.id === "string" && UUID.test(o.id) && { id: o.id }),
    ...(changed && { changedIds: changed }),
    ...(skipped && { skippedIds: skipped }),
  };
}

export interface Counts { changed: number; skipped: number }

/** How many of several things changed, where the tool says so. */
function countsOf(outcome: unknown): Counts | null {
  const o = outcome as { updated?: unknown; skippedIds?: unknown } | null;
  return typeof o?.updated === "number" ? { changed: o.updated, skipped: Array.isArray(o.skippedIds) ? o.skippedIds.length : 0 } : null;
}

/** Why a call that went through still changed nothing, in words for the person; null when it did change something. */
function unchanged(value: unknown): string | null {
  const o = (value ?? {}) as { updated?: unknown; added?: unknown; removed?: unknown; note?: unknown; skipped?: { reason?: unknown }[] };
  if (o.updated === 0) {
    const why = [...new Set((o.skipped ?? []).map((s) => s.reason).filter((r): r is string => typeof r === "string"))].slice(0, 3);
    return `Nothing was changed.${why.length ? ` ${why.join(". ")}.` : ""}`;
  }
  if (o.added === false || o.removed === false) return typeof o.note === "string" ? o.note : "Nothing was changed: it was already so.";
  return null;
}

type WithGrant = McpPendingAction & { grant: { id: string; orgId: string; userId: string } };

/** The status, with a request nobody answered in time marked (and audited) the first time anyone looks. */
async function settle(row: WithGrant): Promise<McpActionStatus> {
  if (row.status !== "PENDING" || row.expiresAt > new Date()) return row.status;
  const lapsed = await prisma.mcpPendingAction.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "EXPIRED" } });
  if (lapsed.count === 1) await auditAction(row.grant, "expired", row);
  return "EXPIRED";
}

// ─── The person's side ───────────────────────────────────────────────────────

/** The request, if it is this person's to answer, and their own session meets the org's sign-in rules. */
async function load(user: Pick<SessionUser, "id">, id: string) {
  if (!UUID.test(id)) return null;
  const row = await prisma.mcpPendingAction.findUnique({
    where: { id },
    include: { grant: { include: { client: { select: { name: true } }, org: { select: { name: true, slug: true } } } } },
  });
  if (!row || row.grant.userId !== user.id) return null;
  const ctx = await getAuthContext(row.grant.org.slug);
  return ctx && ctx.userId === user.id && !ctx.isApiKey ? { row, ctx } : null;
}

export interface ApprovalView {
  id: string;
  clientName: string;
  orgName: string;
  orgSlug: string;
  status: McpActionStatus;
  tool: string;
  args: Record<string, unknown>;
  targetCount: number;
  targets: Target[];
  /** What an argument's id names, by argument: who it assigns to, where it moves. Null for what they can't open. */
  names: Record<string, string | null>;
  facts: Facts;
  /** What it came to, once it ran. */
  result: Counts | null;
  /** Why it can't be approved here, when it can't: the page then offers no Approve, and the server takes none. */
  problem: string | null;
  expiresAt: string;
  /** What this page shows, hashed: an approval of anything else is refused. */
  seen: string;
}

const personOf = ({ email, sameName, mixedAlphabets }: Person): Person => ({ email, sameName, mixedAlphabets });

/**
 * The request in full. WHAT it would touch is resolved as the app, which is
 * what will run; each thing's NAME is read as the person, who may see less or
 * more than the app was allowed.
 */
async function describe(row: WithGrant, ctx: AuthContext): Promise<Pick<ApprovalView, "args" | "targets" | "names" | "facts" | "problem" | "seen">> {
  const args = JSON.parse(openSecret(row.argsEnc)) as Record<string, unknown>;
  const ready = await readyToRun(row);
  const ids = "reason" in ready ? [] : ready.ids;
  const as = { orgId: ctx.orgId, userId: ctx.userId, auth: ctx };
  const [targets, named] = await Promise.all([shownTargets(row.tool, args, as, ids), argumentNames(row.tool, args, as, ids)]);
  const names: ApprovalView["names"] = { ...named };
  const assignee = typeof args.assigneeId === "string" ? await personNamed(ctx, args.assigneeId) : undefined;
  if (assignee !== undefined) names.assigneeId = assignee && assignee.name;
  // Nobody approves what they can't be shown.
  const unclear = targets.length === 0 || hasClosed(targets) || Object.values(names).includes(null);
  const facts: Facts = unclear ? {} : {
    ...(await factsOf(row.tool, args, ctx.orgId)),
    ...(assignee && { assignee: personOf(assignee) }),
  };
  // Nor what has no name to tell it by. Not so a person, the new assignee included: their address tells who they are.
  const unnamed = hasUnnamed(targets) || Object.values(named).some((shown) => shown !== null && hasNoVisibleName(shown));
  const problem = "reason" in ready ? ready.reason
    : unclear ? unnamedReason(row.tool, "approved here")
    : unnamed ? "Part of this has no visible name, so there's no telling what it is, and it can't be approved here. Give it a name in Cosmos first."
    : await nothingToDo(row.tool, args, as);
  return { args, targets, names, facts, problem, seen: confirmationHash({ args, targets, names, facts, ids }) };
}

export async function approvalView(user: Pick<SessionUser, "id">, id: string): Promise<ApprovalView | null> {
  const found = await load(user, id);
  if (!found) return null;
  const { row, ctx } = found;
  const { args, targets, names, facts, problem, seen } = await describe(row, ctx);
  return {
    id: row.id, clientName: label`${row.grant.client.name}`, orgName: label`${row.grant.org.name}`, orgSlug: row.grant.org.slug,
    status: await settle(row), tool: row.tool, args, targetCount: row.targetCount, targets, names, facts, problem, result: countsOf(row.outcome),
    expiresAt: row.expiresAt.toISOString(), seen,
  };
}

export type Answer = { outcome: "gone" | "answered" | "expired" | "changed" | "denied" } | ({ outcome: "done" } & Partial<Counts>) | { outcome: "failed"; reason: string };

export async function answer(user: Pick<SessionUser, "id">, id: string, decision: "approve" | "deny", seen: string): Promise<Answer> {
  const found = await load(user, id);
  if (!found) return { outcome: "gone" };
  const { row, ctx } = found;
  const status = await settle(row);
  if (status === "EXPIRED") return { outcome: "expired" };
  if (status !== "PENDING") return { outcome: "answered" };

  /** Move it on once: of two answers at the same moment, one gets it. */
  const take = async (to: McpActionStatus) =>
    (await prisma.mcpPendingAction.updateMany({
      where: { id: row.id, status: "PENDING", expiresAt: { gt: new Date() } }, data: { status: to, decidedAt: new Date() },
    })).count === 1;

  if (decision === "deny") {
    if (!(await take("DENIED"))) return { outcome: "answered" };
    await auditAction(row.grant, "denied", row);
    return { outcome: "denied" };
  }

  const shown = await describe(row, ctx);
  if (shown.seen !== seen) return { outcome: "changed" };
  if (shown.problem) return { outcome: "failed", reason: shown.problem };
  const ready = await readyToRun(row);
  if ("reason" in ready) return { outcome: "failed", reason: ready.reason };
  if (!(await take("RUNNING"))) return { outcome: "answered" };
  await auditAction(row.grant, "approved", row, { targetCount: row.targetCount });

  let result: CallResult;
  try {
    result = await execute(ready.session, ready.tool, ready.checked, row.id);
  } catch {
    result = refuse("Something went wrong while making this change. Check it in Cosmos before trying again.");
  }
  const nothing = result.isError ? null : unchanged(result.value);
  const outcome = result.isError ? null : outcomeOf(result.value);
  await prisma.mcpPendingAction.update({
    where: { id: row.id },
    data: { status: result.isError || nothing ? "FAILED" : "DONE", ...(outcome && { outcome }) },
  });
  if (nothing) return { outcome: "failed", reason: nothing };
  if (!result.isError) return { outcome: "done", ...countsOf(outcome) };
  const error = (result.value as { error?: unknown } | null)?.error;
  return { outcome: "failed", reason: typeof error === "string" ? error : "Cosmos refused this change." };
}

/** Everything about the app, asked again now: it may have been cut off or cut down since it asked. */
async function readyToRun(row: McpPendingAction): Promise<{ reason: string } | { session: McpSession; tool: McpTool; checked: Checked; ids: string[] }> {
  const g = await grantContext(row.grantId);
  if (g.refusal !== null) return { reason: "This app is no longer connected, so its request can't be carried out." };
  const session: McpSession = { ctx: g.ctx, access: g.access, credential: { kind: "oauth", id: g.grant.id, client: g.grant.clientName } };
  const tool = MCP_TOOLS.find((t) => t.name === row.tool);
  if (!tool?.approval) return { reason: "This can't be done through an app any more." };
  const checked = await precheck(session, tool, JSON.parse(openSecret(row.argsEnc)) as Record<string, unknown>, { rated: false });
  if ("refused" in checked) return { reason: String((checked.refused.value as { error: string }).error) };
  if (!offeredTools(session, checked.policy, false).includes(tool)) return { reason: "This app may no longer ask for this." };
  const targets = await targetsOf(tool, checked, session);
  if (!("ids" in targets) || confirmationHash(targets.ids) !== row.targetsHash) {
    return { reason: "What this would change is different from when the app asked. Have it ask again." };
  }
  // A bulk change runs on exactly these items, never on its query again: an item
  // that came to match in between was not in what the person approved.
  if (tool.name === "bulk_update_work_items") checked.args = withoutQuery(checked.args, targets.ids);
  return { session, tool, checked, ids: targets.ids };
}

function withoutQuery(args: Record<string, unknown>, ids: string[]): Record<string, unknown> {
  const { cql: _query, ...rest } = args;
  return { ...rest, ids };
}
