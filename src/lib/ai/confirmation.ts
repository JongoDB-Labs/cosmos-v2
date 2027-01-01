import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { purposeKey } from "@/lib/crypto/vault";
import { logAudit } from "@/lib/audit";
import { bulkTargetIds } from "./executors/bulk";
import { bindEmail, isBoundEmail } from "./executors/google";
import type { ToolContext } from "./executors/_ctx";
import { CLICK_CONFIRM_TOOLS, CONFIRMATION_TOKEN_ARG, isClickConfirmable } from "./confirm-class";
import { plainIds } from "./plain-ids";
import { unnamedReason } from "@/lib/assistant/unnamed-reason";
import { canonical, sha256 } from "./confirmation-hash";
import { containsHandle } from "./egress/handles";
import type { ToolDefinition } from "./tools";

/**
 * The confirmation step for confirm-class tools (see confirm-class.ts), enforced
 * in the agent loop rather than asked of the model.
 *
 *   1. A call WITHOUT a token changes nothing. It resolves the targets the call
 *      would act on, stores a preview row, and returns the preview (the change,
 *      the target ids) with a token.
 *   2. The token is `cf1.<kid>.<nonce>.<mac>`: an HMAC, under a key derived from
 *      the vault key, over the nonce, the user, org, conversation, tool, a hash of
 *      the arguments, a hash of the resolved ids, the expiry and the newest USER
 *      message at the time of the preview.
 *   3. A call WITH the token commits only when the MAC verifies, it is unexpired
 *      (five minutes) and unused, the arguments are the ones previewed, the run
 *      was started by a USER message newer than the preview, and the targets,
 *      resolved again now, are the same ids. The row is then marked used by a
 *      conditional update, so the token is single-use across instances.
 *
 * Step 3's "newer USER message" is what makes the user, not the model, the one
 * who says yes: the run that issued a preview can never spend it, whatever the
 * model or the data it read says.
 *
 * The chat history the model sees is text only, so a later run would not have
 * the token. The loop puts the conversation's waiting previews, with their
 * tokens, into the next run's system prompt (`pendingConfirmationsBlock`).
 *
 * A run with no assistant conversation of this user's (a chat bot, a meeting
 * summary) has no way to ask, so the loop does not offer these tools at all.
 *
 * The user can also answer with the chip's Confirm / Cancel buttons, for a
 * preview whose whole effect it shows (`clickable`, see `isClickConfirmable`).
 * A Confirm click reserves the row for the run it starts (`approvedMessageId`);
 * that run makes exactly the stored call, with no model turn. A Cancel click
 * closes the row. Every change of a row's state locks it first and then checks
 * it (including expiry, on the database clock), so of a click, a Cancel and a
 * typed "yes" exactly one wins.
 *
 * Some previews also resolve and show what the executor will use as is
 * (`bound`): for an email, its final text with the signature. The executor gets
 * it from the row, never from the model.
 */

export const CONFIRMATION_TTL_MS = 5 * 60_000;
/** Previews this long past expiry are deleted when the conversation issues a new one. */
const CLEANUP_AFTER_MS = 60 * 60_000;
const TOKEN_VERSION = "cf2";
/** Tokens issued before previews bound what they showed. Refused: the model is told to ask again. */
const OLD_TOKEN_VERSION = "cf1";
const KEY_PURPOSE = "assistant-confirmation";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The run's way to ask its user: their own assistant conversation, and the USER message that started this run. */
export interface ConfirmationChannel {
  conversationId: string;
  runMessage: { id: string; createdAt: Date };
  /** Set for the run a Confirm click started: the one row it may spend. */
  forcedConfirmationId?: string;
}

/** The message kind a Confirm or Cancel button writes. */
export const DECISION_MESSAGE_KIND = "decision";

/** The newest message the user typed (a button's message is not one). */
async function latestUserMessage(conversationId: string) {
  return prisma.assistantMessage.findFirst({
    where: { conversationId, role: "USER", kind: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, createdAt: true },
  });
}

/**
 * This run's confirmation channel, or null when it has none: the conversation id
 * is not an assistant conversation that belongs to this user in this org, or it
 * has no user message. Read once, when the run starts. Fails closed.
 *
 * `runMessageId` is the USER message that started this run, as the route
 * created it; without it, the newest typed message. A concurrent request's
 * message is never taken for this run's.
 */
export async function confirmationChannel(a: {
  orgId: string;
  userId: string;
  conversationId: string;
  runMessageId?: string;
  forcedConfirmationId?: string;
}): Promise<ConfirmationChannel | null> {
  if (!UUID.test(a.conversationId)) return null;
  try {
    const conversation = await prisma.assistantConversation.findFirst({
      where: { id: a.conversationId, orgId: a.orgId, userId: a.userId },
      select: { id: true },
    });
    if (!conversation) return null;
    const runMessage = a.runMessageId
      ? await prisma.assistantMessage.findFirst({
          where: { id: a.runMessageId, conversationId: a.conversationId, role: "USER" },
          select: { id: true, createdAt: true },
        })
      : await latestUserMessage(a.conversationId);
    if (!runMessage) return null;
    return {
      conversationId: a.conversationId,
      runMessage,
      ...(a.forcedConfirmationId && { forcedConfirmationId: a.forcedConfirmationId }),
    };
  } catch {
    return null;
  }
}

/** The tool as the model is offered it: with the optional token argument described. */
export function withConfirmationArg(def: ToolDefinition): ToolDefinition {
  const schema = def.input_schema as { properties?: Record<string, unknown> };
  return {
    ...def,
    input_schema: {
      ...def.input_schema,
      properties: {
        ...(schema.properties ?? {}),
        [CONFIRMATION_TOKEN_ARG]: {
          type: "string",
          description:
            "Leave this out at first: the call then changes nothing and returns a preview and a token. " +
            "Show the user the preview and ask them to confirm. Only after they say yes, call again with exactly the same arguments plus this token.",
        },
      },
    },
  };
}

export function withoutToken(args: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...args };
  delete rest[CONFIRMATION_TOKEN_ARG];
  return rest;
}


/**
 * The ids a single-item call acts on, from its arguments: the ones the tool
 * declares as its targets (`confirmTargets`), or, for a tool that declares
 * none, every `…Id` / `…Ids` argument.
 *
 * The fallback is what every tool got before the declaration, and it counted
 * the WHERE with the WHAT: `delete_board({ projectId, boardId })` was
 * previewed as two targets, `add_team_member` as three. Only a plugin's
 * confirm-class tool should still reach it.
 */
export function namedTargetIds(args: Record<string, unknown>, targets?: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const [k, v] of Object.entries(args)) {
    const named = targets ? targets.includes(k) : /(^id|Id)$/.test(k) || /(^ids|Ids)$/.test(k);
    if (!named) continue;
    if (typeof v === "string") ids.add(v);
    if (Array.isArray(v)) for (const x of v) if (typeof x === "string") ids.add(x);
  }
  return [...ids].sort();
}

/** The one "target" of a single-action tool: the action itself, bound by the arguments hash. */
export const SINGLE_ACTION_TARGET = "single-action";

/**
 * The ids a call would act on. A bulk change resolves its selection exactly as
 * its executor does; any other confirm-class tool acts on the ids it names.
 * `refusal` is the executor's own answer for an input it would refuse.
 */

export async function resolveTargets(
  toolName: string,
  execArgs: Record<string, unknown>,
  ctx: ToolContext,
  targets: readonly string[] | undefined,
  singleAction?: boolean,
): Promise<{ ids: string[] } | { refusal: Record<string, unknown> }> {
  if (singleAction) return { ids: [SINGLE_ACTION_TARGET] };
  if (toolName === "bulk_update_work_items") return bulkTargetIds(execArgs, ctx);
  return { ids: namedTargetIds(execArgs, targets) };
}

interface MacFields {
  nonce: string;
  kid: string;
  orgId: string;
  userId: string;
  conversationId: string;
  toolName: string;
  argsHash: string;
  idsHash: string;
  expiresAt: number;
  afterMessageId: string;
  /** Hash of what the preview bound; "" when it bound nothing. */
  boundHash: string;
}

function mac(key: Buffer, f: MacFields): string {
  return crypto
    .createHmac("sha256", key)
    .update(
      [TOKEN_VERSION, f.nonce, f.kid, f.orgId, f.userId, f.conversationId, f.toolName, f.argsHash, f.idsHash, String(f.expiresAt), f.afterMessageId, f.boundHash].join("\n"),
    )
    .digest("base64url");
}

function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

type ConfirmationRow = Prisma.AssistantConfirmationGetPayload<object>;

function macOf(key: Buffer, row: ConfirmationRow): string {
  return mac(key, {
    nonce: row.id,
    kid: row.kid,
    orgId: row.orgId,
    userId: row.userId,
    conversationId: row.conversationId,
    toolName: row.toolName,
    argsHash: row.argsHash,
    idsHash: row.idsHash,
    expiresAt: row.expiresAt.getTime(),
    afterMessageId: row.afterMessageId,
    boundHash: row.boundHash ?? "",
  });
}

/**
 * What a preview resolves now and shows, for the executor to use as is. Only
 * `send_email` binds (its final text with the signature, and its thread). A
 * lookup that fails binds less, never ends the run.
 */
async function bindFor(toolName: string, execArgs: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown> | null> {
  if (toolName !== "send_email") return null;
  try {
    return { ...(await bindEmail(execArgs, { userId: ctx.userId, orgId: ctx.orgId })) };
  } catch {
    return { text: String(execArgs.body ?? "") };
  }
}

/** A tool whose executor needs what its preview bound: refused without it. */
const NEEDS_BOUND: ReadonlySet<string> = new Set(["send_email"]);

export interface GateInput {
  channel: ConfirmationChannel;
  orgId: string;
  userId: string;
  toolName: string;
  /** The arguments as the model sent them (handles unresolved). */
  args: Record<string, unknown>;
  /** The arguments the executor would receive (handles resolved, policy applied). */
  execInput: Record<string, unknown>;
  ctx: ToolContext;
  /** The tool's `confirmTargets`: which arguments name what it acts on. */
  targets?: readonly string[];
  /** The tool's `confirmSingleAction`: one action bound to its arguments, no target ids. */
  singleAction?: boolean;
  /** The row a Confirm click reserved, for the one call the loop builds from it. */
  forcedRowId?: string;
}

/** A preview the gate just stored: what the chip's buttons act on. */
export interface CreatedPreview {
  confirmationId: string;
  expiresAt: string;
  clickable: boolean;
}

/**
 * What the loop does with a confirm-class call:
 *  - `notice`  : don't run it; hand the model this preview or refusal (written
 *                here, no row content: the model's own arguments, ids, counts).
 *                `forUser` is what the conversation's tool trail keeps.
 *                `created` is set only when a new preview row was stored.
 *  - `result`  : don't run it; this is the executor's own refusal of the input,
 *                to go through the egress gate like any tool result.
 *  - `proceed` : the user confirmed; run it with `execInput` (token removed),
 *                and hand the executor `bound` when the preview bound something.
 */
export type GateDecision =
  | { kind: "notice"; forModel: Record<string, unknown>; forUser: Record<string, unknown>; created?: CreatedPreview }
  | { kind: "result"; output: Record<string, unknown> }
  | { kind: "proceed"; execInput: Record<string, unknown>; bound?: unknown };

export async function confirmationGate(g: GateInput): Promise<GateDecision> {
  const token = g.args[CONFIRMATION_TOKEN_ARG];
  // In one form from here on: what is stored and hashed, shown, and run.
  const args = plainIds(withoutToken(g.args));
  const execArgs = plainIds(withoutToken(g.execInput));
  // A run a Confirm click started makes exactly that one call: any other
  // call, token or not, is refused.
  if (g.channel.forcedConfirmationId) {
    if (g.forcedRowId !== g.channel.forcedConfirmationId || (token !== undefined && token !== null && token !== "")) return notice(INVALID);
    return redeemForced(g, args, execArgs);
  }
  if (token === undefined || token === null || token === "") return issuePreview(g, args, execArgs);
  return redeem(g, token, args, execArgs);
}

const notice = (forModel: Record<string, unknown>): GateDecision => ({ kind: "notice", forModel, forUser: forModel });

async function issuePreview(g: GateInput, args: Record<string, unknown>, execArgs: Record<string, unknown>): Promise<GateDecision> {
  const targets = await resolveTargets(g.toolName, execArgs, g.ctx, g.targets, g.singleAction);
  if ("refusal" in targets) return { kind: "result", output: targets.refusal };
  if (targets.ids.length === 0) {
    return { kind: "result", output: { matched: 0, updated: 0, items: [], skipped: [], note: "Nothing matches that selection, so nothing was changed." } };
  }
  let derived: { kid: string; key: Buffer };
  try {
    derived = purposeKey(KEY_PURPOSE);
  } catch {
    return notice({
      error: "This server has no vault key, so it can't ask the user to confirm, and this change can't be made from chat. Tell the user to make it in the app.",
    });
  }
  // The newest user message NOW: only one after it can confirm this preview.
  const after = await latestUserMessage(g.channel.conversationId);
  if (!after) return notice({ error: "There is no user message to confirm against. Ask the user what they want." });

  // Resolved now, shown on the chip, and used as is by the executor.
  const bound = await bindFor(g.toolName, execArgs, g.ctx);
  const nonce = crypto.randomUUID();
  const expiresAt = Date.now() + CONFIRMATION_TTL_MS;
  const fields: MacFields = {
    nonce,
    kid: derived.kid,
    orgId: g.orgId,
    userId: g.userId,
    conversationId: g.channel.conversationId,
    toolName: g.toolName,
    argsHash: sha256(canonical(args)),
    idsHash: sha256(canonical(targets.ids)),
    expiresAt,
    afterMessageId: after.id,
    boundHash: bound ? sha256(canonical(bound)) : "",
  };
  // A call with a withheld-value handle in it is refused by the click run, so
  // it never gets buttons: the chip asks for a typed reply instead.
  const clickable = isClickConfirmable(g.toolName, args) && !containsHandle(args);
  await prisma.assistantConfirmation.create({
    data: {
      id: nonce,
      orgId: g.orgId,
      userId: g.userId,
      conversationId: g.channel.conversationId,
      toolName: g.toolName,
      args: args as Prisma.InputJsonValue,
      argsHash: fields.argsHash,
      idsHash: fields.idsHash,
      targetCount: targets.ids.length,
      afterMessageId: after.id,
      kid: derived.kid,
      expiresAt: new Date(expiresAt),
      clickable,
      ...(bound && { bound: bound as Prisma.InputJsonValue, boundHash: fields.boundHash }),
    },
  });
  await prisma.assistantConfirmation
    .deleteMany({ where: { conversationId: g.channel.conversationId, expiresAt: { lt: new Date(Date.now() - CLEANUP_AFTER_MS) } } })
    .catch(() => undefined);

  // `bound` stays out of both: the model never sees it (an email signature is
  // Gmail data), and the chip reads it from the row through the state endpoint.
  const preview = {
    status: "confirmation_required",
    tool: g.toolName,
    change: args,
    targetCount: targets.ids.length,
    targetIds: g.singleAction ? [] : targets.ids,
    expiresAt: new Date(expiresAt).toISOString(),
    instruction:
      "Nothing has changed yet. Tell the user exactly what this will do (how many items, and what changes on them) and ask them to confirm. " +
      `Stop there. Only if their next message says yes, call ${g.toolName} again with exactly the same arguments plus confirmationToken.`,
  };
  return {
    kind: "notice",
    forModel: { ...preview, confirmationToken: `${TOKEN_VERSION}.${derived.kid}.${nonce}.${mac(derived.key, fields)}` },
    forUser: preview,
    created: { confirmationId: nonce, expiresAt: preview.expiresAt, clickable },
  };
}

const INVALID = {
  error:
    "That confirmation token is not valid for this call. Call the tool again without a token to get a fresh preview, and ask the user to confirm it.",
};
const OLD_TOKEN = {
  error: "That confirmation is from before an update and can't be used. Call the tool again without a token for a fresh preview, and ask the user to confirm it.",
};
const USED = { error: "That confirmation has already been used. For another change, call the tool again without a token and ask the user again." };
const EXPIRED = {
  error: "That confirmation has expired (they last five minutes). Call the tool again without a token for a fresh preview, and ask the user again.",
};
const CANCELLED = { error: "The user cancelled that change. Nothing was changed. Don't make it unless they ask again, with a fresh preview." };
const CLICKED = { error: "The user answered that preview with a button, so it can't be confirmed by a message. Nothing was changed by this call." };

/** What a row's state means for a claim, as a refusal; null when it may be claimed. */
type ClaimMode = { kind: "typed" } | { kind: "click"; messageId: string };

interface LockedRow {
  tool_name: string;
  used_at: Date | null;
  cancelled_at: Date | null;
  refused_at: Date | null;
  approved_message_id: string | null;
  clickable: boolean;
  unexpired: boolean;
}

/**
 * Lock the row, then read it, expiry judged on the database clock in UTC
 * (`expires_at` holds UTC wall-clock time with no zone). Two statements, so the
 * expiry check runs after any wait for the lock, whatever the other holder did.
 */
async function lockAndRead(
  tx: Prisma.TransactionClient,
  where: { id: string; orgId: string; userId: string; conversationId: string },
): Promise<LockedRow | null> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM assistant_confirmations
    WHERE id = ${where.id}::uuid AND org_id = ${where.orgId}::uuid AND user_id = ${where.userId}::uuid AND conversation_id = ${where.conversationId}::uuid
    FOR UPDATE`;
  if (locked.length === 0) return null;
  const rows = await tx.$queryRaw<LockedRow[]>`
    SELECT tool_name, used_at, cancelled_at, refused_at, approved_message_id, clickable,
           expires_at > (clock_timestamp() AT TIME ZONE 'UTC') AS unexpired
    FROM assistant_confirmations WHERE id = ${where.id}::uuid`;
  return rows[0] ?? null;
}

/** Spend the row once: the typed "yes" or the click run, whichever reaches it first. */
async function claim(row: ConfirmationRow, toolName: string, mode: ClaimMode): Promise<Record<string, unknown> | null> {
  return prisma.$transaction(async (tx) => {
    const r = await lockAndRead(tx, row);
    if (!r || r.tool_name !== toolName) return INVALID;
    if (r.used_at) return USED;
    if (r.cancelled_at) return CANCELLED;
    if (r.refused_at) return USED;
    if (mode.kind === "typed") {
      if (r.approved_message_id) return CLICKED;
      if (!r.unexpired) return EXPIRED;
    } else if (r.approved_message_id !== mode.messageId) {
      return INVALID;
    }
    await tx.$executeRaw`UPDATE assistant_confirmations SET used_at = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ${row.id}::uuid`;
    return null;
  });
}

async function redeem(g: GateInput, token: unknown, args: Record<string, unknown>, execArgs: Record<string, unknown>): Promise<GateDecision> {
  if (typeof token !== "string") return notice(INVALID);
  const parts = token.split(".");
  if (parts.length === 4 && parts[0] === OLD_TOKEN_VERSION) return notice(OLD_TOKEN);
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION || !UUID.test(parts[2])) return notice(INVALID);
  const [, kid, nonce, given] = parts;

  const row = await prisma.assistantConfirmation.findUnique({ where: { id: nonce } });
  if (
    !row ||
    row.kid !== kid ||
    row.orgId !== g.orgId ||
    row.userId !== g.userId ||
    row.conversationId !== g.channel.conversationId ||
    row.toolName !== g.toolName
  ) {
    return notice(INVALID);
  }
  let key: Buffer;
  try {
    key = purposeKey(KEY_PURPOSE, kid).key;
  } catch {
    return notice(INVALID);
  }
  if (!sameMac(given, macOf(key, row))) return notice(INVALID);

  if (row.usedAt || row.refusedAt) return notice(USED);
  if (row.cancelledAt) return notice(CANCELLED);
  if (row.approvedMessageId) return notice(CLICKED);
  if (Date.now() > row.expiresAt.getTime()) return notice(EXPIRED);
  if (sha256(canonical(args)) !== row.argsHash) {
    return notice({
      error:
        "This call differs from the change the user was shown, so it was not made. Call the tool again without a token for a preview of this change, and ask the user to confirm it.",
    });
  }
  // The user, not the model, says yes: this run must have been started by a
  // USER message newer than the one the preview was issued after.
  const after = await prisma.assistantMessage.findUnique({ where: { id: row.afterMessageId }, select: { createdAt: true } });
  if (!after || g.channel.runMessage.id === row.afterMessageId || g.channel.runMessage.createdAt.getTime() <= after.createdAt.getTime()) {
    return notice({
      error: "The user has not answered the preview yet. Show it to them, ask them to confirm, and wait for their reply. Nothing was changed.",
    });
  }
  return commit(g, row, execArgs, { kind: "typed" });
}

/**
 * The one call of a run a Confirm click started, built by the loop from the
 * row's own tool and arguments. The server chose the row, so there is no MAC;
 * everything else a typed "yes" is checked for still is.
 */
async function redeemForced(g: GateInput, args: Record<string, unknown>, execArgs: Record<string, unknown>): Promise<GateDecision> {
  const row = await prisma.assistantConfirmation.findUnique({ where: { id: g.forcedRowId! } });
  if (
    !row ||
    row.orgId !== g.orgId ||
    row.userId !== g.userId ||
    row.conversationId !== g.channel.conversationId ||
    row.toolName !== g.toolName ||
    !row.clickable ||
    row.approvedMessageId !== g.channel.runMessage.id
  ) {
    return notice(INVALID);
  }
  if (sha256(canonical(args)) !== row.argsHash) return notice(INVALID);
  return commit(g, row, execArgs, { kind: "click", messageId: g.channel.runMessage.id });
}

async function commit(g: GateInput, row: ConfirmationRow, execArgs: Record<string, unknown>, mode: ClaimMode): Promise<GateDecision> {
  // A preview from before previews bound what they showed: the executor
  // would have nothing to send.
  if (NEEDS_BOUND.has(row.toolName) && !isBoundEmail(row.bound)) return notice(OLD_TOKEN);
  const targets = await resolveTargets(g.toolName, execArgs, g.ctx, g.targets, g.singleAction);
  if ("refusal" in targets) return { kind: "result", output: targets.refusal };
  if (sha256(canonical(targets.ids)) !== row.idsHash) {
    return notice({
      error:
        `The selection has changed since the user was shown it: it now matches ${targets.ids.length} item${targets.ids.length === 1 ? "" : "s"}, not ${row.targetCount}. ` +
        "Nothing was changed. Call the tool again without a token for a fresh preview, and ask the user again.",
    });
  }
  // Nobody says yes to what they can't be shown, by a button or by a reply.
  if (CLICK_CONFIRM_TOOLS.has(g.toolName)) {
    const { shownTargets, hasUnnamed } = await import("./confirmation-view");
    if (hasUnnamed(await shownTargets(g.toolName, execArgs, g.ctx))) return notice({ error: `${unnamedReason(g.toolName, "confirmed in chat")} Nothing was changed.` });
  }
  const refused = await claim(row, g.toolName, mode);
  if (refused) return notice(refused);
  return row.bound === null ? { kind: "proceed", execInput: execArgs } : { kind: "proceed", execInput: execArgs, bound: row.bound };
}

/**
 * The conversation's previews still waiting for the user, for the next run's
 * system prompt: the history the model sees is text only, so without this the
 * token would be gone by the time the user answers. Only previews issued before
 * the message that started this run are listed (the user has seen them), and
 * none the user answered with a button.
 */
export async function pendingConfirmationsBlock(a: { channel: ConfirmationChannel; orgId: string; userId: string }): Promise<string | null> {
  const rows = await prisma.assistantConfirmation.findMany({
    where: {
      conversationId: a.channel.conversationId,
      orgId: a.orgId,
      userId: a.userId,
      usedAt: null,
      cancelledAt: null,
      refusedAt: null,
      approvedMessageId: null,
      expiresAt: { gt: new Date(Date.now()) },
      afterMessageId: { not: a.channel.runMessage.id },
    },
    orderBy: { createdAt: "asc" },
    take: 10,
  });
  const lines: string[] = [];
  for (const row of rows) {
    let key: Buffer;
    try {
      key = purposeKey(KEY_PURPOSE, row.kid).key;
    } catch {
      continue;
    }
    const token = `${TOKEN_VERSION}.${row.kid}.${row.id}.${macOf(key, row)}`;
    lines.push(
      `- ${row.toolName} (${row.targetCount} target${row.targetCount === 1 ? "" : "s"}), expires ${row.expiresAt.toISOString()}. ` +
        `Arguments: ${JSON.stringify(row.args)}. confirmationToken: ${token}`,
    );
  }
  if (lines.length === 0) return null;
  return [
    "## Changes waiting for the user's confirmation",
    "You showed the user a preview of each change below and asked them to confirm. If the user's latest message clearly says yes to one, call that tool with exactly the arguments shown plus its confirmationToken. If they said no, asked for something different, or did not answer, do not call it; a different change needs a new preview.",
    ...lines,
  ].join("\n");
}

// ── Answering with the buttons ──────────────────────────────────────────

/** A row's state, as the chip shows it. */
export type ConfirmationState = "pending" | "approved" | "confirmed" | "cancelled" | "refused" | "expired";

export function confirmationState(row: Pick<ConfirmationRow, "usedAt" | "cancelledAt" | "refusedAt" | "approvedMessageId" | "expiresAt">, now = Date.now()): ConfirmationState {
  if (row.usedAt) return "confirmed";
  if (row.cancelledAt) return "cancelled";
  if (row.refusedAt) return "refused";
  if (row.approvedMessageId) return "approved";
  if (now > row.expiresAt.getTime()) return "expired";
  return "pending";
}

export type DecisionOutcome =
  | { ok: true; messageId: string; toolName: string }
  | { ok: false; status: 404 }
  | { ok: false; status: 409; state: ConfirmationState | "not_clickable" };

/**
 * The user's Confirm or Cancel click on a preview. In one transaction: lock the
 * row, check it on the locked row (theirs, clickable, unanswered, unexpired on
 * the database clock), write the decision's message, mark the row, and audit.
 * A request that loses writes nothing.
 */
export async function decideConfirmation(a: {
  orgId: string;
  userId: string;
  conversationId: string;
  confirmationId: string;
  decision: "confirm" | "cancel";
  /** The decision message's text, from the tool's name. */
  receipt: (toolName: string) => string;
  ipAddress?: string;
}): Promise<DecisionOutcome> {
  if (!UUID.test(a.confirmationId) || !UUID.test(a.conversationId)) return { ok: false, status: 404 };
  return prisma.$transaction(async (tx) => {
    const r = await lockAndRead(tx, { id: a.confirmationId, orgId: a.orgId, userId: a.userId, conversationId: a.conversationId });
    if (!r) return { ok: false as const, status: 404 as const };
    const state: ConfirmationState | null = r.used_at
      ? "confirmed"
      : r.cancelled_at
        ? "cancelled"
        : r.refused_at
          ? "refused"
          : r.approved_message_id
            ? "approved"
            : !r.unexpired
              ? "expired"
              : null;
    if (state) return { ok: false as const, status: 409 as const, state };
    if (!r.clickable) return { ok: false as const, status: 409 as const, state: "not_clickable" as const };

    const message = await tx.assistantMessage.create({
      data: { conversationId: a.conversationId, role: "USER", kind: DECISION_MESSAGE_KIND, content: a.receipt(r.tool_name) },
      select: { id: true },
    });
    if (a.decision === "confirm") {
      await tx.$executeRaw`UPDATE assistant_confirmations SET approved_message_id = ${message.id}::uuid, approved_at = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ${a.confirmationId}::uuid`;
    } else {
      await tx.$executeRaw`UPDATE assistant_confirmations SET cancelled_at = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ${a.confirmationId}::uuid`;
    }
    await logAudit(
      {
        orgId: a.orgId,
        userId: a.userId,
        action: a.decision === "confirm" ? "assistant.confirmation.approved" : "assistant.confirmation.cancelled",
        entity: "assistantConfirmation",
        entityId: a.confirmationId,
        metadata: { conversationId: a.conversationId, toolName: r.tool_name, messageId: message.id },
        ipAddress: a.ipAddress,
      },
      tx,
    );
    return { ok: true as const, messageId: message.id, toolName: r.tool_name };
  });
}

/**
 * The run a Confirm click started ended without making the change (a refusal
 * before the claim, or an error): close the row as refused, so it is neither
 * left reserved nor answered again. A no-op once the row was spent.
 */
export async function refuseApproved(confirmationId: string, messageId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE assistant_confirmations SET refused_at = clock_timestamp() AT TIME ZONE 'UTC'
    WHERE id = ${confirmationId}::uuid AND approved_message_id = ${messageId}::uuid AND used_at IS NULL AND refused_at IS NULL`;
}
