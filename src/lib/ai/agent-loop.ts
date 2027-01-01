import { cosmosTools, type ToolDefinition } from "./tools";
import { connectorToolDefs, connectorToolNames } from "./connectors";
import { pluginToolDefs } from "./plugin-tools";
import { executeTool } from "./tool-executor";
import { originalsOfMarked, withheldRecords } from "./whole-record.server";
import { getRuntimeConfig } from "@/lib/runtime-config";
import { getAgentPolicy } from "./policy";
import { checkAgentPolicy } from "./policy/enforce";
import { narrowAuthToPolicyProjects } from "./policy/project-scope";
import { projectRoster } from "./project-roster";
import { pageContextBlock, NOTHING_ACCEPTED, type PageContextInput, type PageContextAccepted } from "./page-context";
import { isClickConfirmable, isConfirmClass } from "./confirm-class";
import { confirmationChannel, confirmationGate, pendingConfirmationsBlock, refuseApproved, withConfirmationArg, withoutToken, type CreatedPreview } from "./confirmation";
import { prisma } from "@/lib/db/client";
import { runModelTurn, toModelTools, projectForModel, projectResult, entityTypeForTool, augmentWithHandles, resolveHandlesDeep, containsHandle, sha256Hex, logEgressDecision, type ModelMessage } from "./egress";
import type { TenantClass } from "./egress";
import { conservativeCeiling, effectiveCeiling, maxByRank, rankOf } from "@/lib/classification/effective";
import type { ClassificationLevel } from "@prisma/client";
import type { AuthContext } from "@/lib/rbac/check";
import { DRAFT_TOOL } from "@/lib/assistant/artifacts";
import { ITEM_CREATE_CAP, ITEM_CREATING_NAMES, capRefusal, isInternalFailure, isItemCreating, isRefusal, usesSlot } from "./item-creating";

/** Native tools that send their arguments outside Cosmos. */
const OUTSIDE_NATIVE_TOOLS: ReadonlySet<string> = new Set(["fetch_url", "fetch_found_url"]);
/** The answer to a call that would carry a withheld value out of Cosmos. Names no value. */
const HANDLE_OUT_REFUSAL = {
  error:
    "blocked: this call carries a withheld value, and withheld values can't be sent outside Cosmos. Nothing was sent. Tell the user it can't be sent from chat.",
} as const;

/**
 * Opaque-handle resolver feature flag (default ON). When `EGRESS_HANDLES_ENABLED`
 * is explicitly "false"/"0"/"off", the loop behaves EXACTLY as before the resolver
 * shipped: withheld CUI fields are dropped (no tokens minted), and tool args are
 * not scanned for handles (a handle-shaped string, if any, passes through literally
 * — and resolves to nothing because none were minted). Any other value (incl.
 * unset) ⇒ ON. Read at call time so tests/deploys see the current env.
 */
function handlesEnabled(): boolean {
  const v = process.env.EGRESS_HANDLES_ENABLED?.toLowerCase().trim();
  return v !== "false" && v !== "0" && v !== "off";
}

/**
 * Unified agent loop — the ONE blocking/streaming tool-use loop behind both the
 * assistant route and the in-channel chat bots. It runs on native Anthropic
 * `tool_use` via `runModelTurn` (the single egress chokepoint); the old host
 * `claude` CLI / `TOOL_CALL:` text protocol and the per-org host-CLI MCP config
 * flag are gone.
 *
 * SECURITY: every tool runs via `executeTool(..., { orgId, userId, auth })`,
 * which permission-checks against `auth` — the invoker's OWN AuthContext as the
 * route received it, API-key scope and project ceiling included — so a bot (or
 * a key driving the assistant) can never do anything its caller couldn't.
 * Callers pass the invoker's AuthContext, never one rebuilt from the user id. Additionally, every
 * tool result is projected through the egress gate BEFORE it can re-enter the
 * model context under the data-driven MAC ceiling: CUI/FOUO data is withheld for
 * BOTH tenants; below that, `commercial` exposes and `gov` is default-deny.
 */

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result: unknown;
  /**
   * Set only by the confirmation step, when this call stored a new preview: the
   * row the chip's Confirm / Cancel buttons act on. Never taken from a result,
   * so a tool's output shaped like a preview gets no buttons.
   */
  proposal?: CreatedPreview;
}

/** The fixed replies of a run a Confirm click started: never copied from the result. */
export const CLICK_DONE_REPLY = "Done.";
export const CLICK_NOT_DONE_REPLY = "Not done.";

/**
 * The reply when a run ends at the tool-call limit. A draft call applied
 * nothing, and a refused call applied nothing, so neither is counted as an
 * applied action; when a draft was saved the reply says so. It never offers to
 * continue the draft: the next turn's prompt is message text only, so the
 * model would not have the draft's id and would start a second one.
 *
 * `creating` names the item-creating tools of the run (omitted: none). When one
 * of them threw (it may have thrown after its item was committed), the reply
 * never says nothing was created.
 */
export function toolLimitReply(
  toolCalls: readonly { name: string; result: unknown }[],
  creating: ReadonlySet<string> = new Set(),
): string {
  const applied = toolCalls.filter((c) => c.name !== DRAFT_TOOL && !isRefusal(c.result)).length;
  const drafted = toolCalls.some((c) => c.name === DRAFT_TOOL && !isRefusal(c.result));
  const uncertain = toolCalls.some((c) => creating.has(c.name) && isInternalFailure(c.name, c.result));
  const checkBoard = "Some items may have been created; check the board before you add them again.";
  const draftNote = `I saved part of the plan as a draft (shown above) but reached the tool-call limit. ${uncertain ? checkBoard : "Nothing was created."} Open the draft to review it and add the rest there.`;
  if (applied > 0) {
    const text = `I applied ${applied} action${applied === 1 ? "" : "s"} (shown above) but reached the tool-call limit before I could wrap up. They were applied — tell me to continue and I'll pick up where I left off, or narrow the request.`;
    if (!drafted) return uncertain ? `${text} ${checkBoard}` : text;
    return `${text} I also saved part of the plan as a draft; ${uncertain ? "some items may have been created, so check the board before you add them again." : "nothing in the draft was created."} Open the draft to review it and add the rest there.`;
  }
  if (drafted) return draftNote;
  const couldNot = "I couldn't complete that within the tool-call budget — please narrow the request.";
  return uncertain ? `${couldNot} ${checkBoard}` : couldNot;
}

export interface AgentLoopResult {
  /** The final turn's text alone (titles, summaries, bot replies). */
  text: string;
  /**
   * Every turn's text, a blank line between turns: what `onDelta` streamed.
   * The assistant persists this, so a preamble the reader watched arrive
   * ("Let me look that up.") is still there when the answer lands and after
   * a reload.
   */
  transcript: string;
  toolCalls: AgentToolCall[];
}

const MAX_TOOL_ITERATIONS = 30;
const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-6";

export interface RunAgentLoopOptions {
  orgId: string;
  /** The INVOKING user — tools execute as this identity (perm-scoped). */
  userId: string;
  /**
   * The invoker's AuthContext exactly as the route authenticated it. Tools are
   * authorised against THIS — not against `userId`'s full org permissions — so
   * an API key's scope mask and project ceiling bind the agent too. Its
   * `userId`/`orgId` must match the two above or every tool call is refused.
   */
  auth: AuthContext;
  /** Drives the egress gate. CUI/FOUO data is withheld for both tenants; below that gov default-denies. */
  tenantClass: TenantClass;
  /** Conversation id for egress-decision audit correlation. */
  conversationId: string;
  systemPrompt: string;
  initialPrompt: string;
  /**
   * The user's own words this run: their messages in this conversation (assistant
   * route) or the invoker's prompt (bots). NEVER `initialPrompt` in the assistant
   * route, which holds the rendered history with assistant replies. `fetch_url`
   * opens only a link that appears here; absent, it opens none.
   */
  userTexts?: readonly string[];
  model?: string;
  tools?: ToolDefinition[];
  maxIterations?: number;
  /**
   * Stream the run's text as it arrives. `textSoFar` is cumulative across EVERY
   * model turn (a blank line between turns), so each call extends the last —
   * the assistant route forwards only the newly-appended slice and relies on
   * that. The returned `text` is still the final turn alone.
   */
  onDelta?: (textSoFar: string) => void;
  /**
   * What the user has open (project, board, work item, board filters), as the
   * client reported it — UNTRUSTED. Checked against `scopedAuth` in
   * page-context.ts before any of it reaches the prompt.
   */
  pageContext?: PageContextInput;
  /** Told once, before the first model turn, what of `pageContext` was kept. */
  onPageContext?: (accepted: PageContextAccepted) => void;
  /**
   * The USER message that started this run, as the route created it. The
   * confirmation step uses it as this run's message, so a concurrent request's
   * message is never taken for this one's.
   */
  runMessageId?: string;
  /**
   * The preview a Confirm click reserved for this run (with `runMessageId`, the
   * click's message). The run makes exactly that stored call, through every
   * check a model's call goes through, and stops: no model turn.
   */
  forcedConfirmationId?: string;
}

export async function runAgentLoop(opts: RunAgentLoopOptions): Promise<AgentLoopResult> {
  const forced = { claimed: false };
  try {
    return await runLoop(opts, forced);
  } finally {
    // A Confirm click whose run ended without making the change (a refusal
    // before the claim, or an error anywhere): close the row, never leave it
    // reserved.
    if (opts.forcedConfirmationId && !forced.claimed && opts.runMessageId) {
      await refuseApproved(opts.forcedConfirmationId, opts.runMessageId).catch(() => undefined);
    }
  }
}

async function runLoop(opts: RunAgentLoopOptions, forced: { claimed: boolean }): Promise<AgentLoopResult> {
  // ── D5 gov-block, LAYER 1 (the model never SEES a commercial-only tool) ────────
  // The base catalog (`cosmosTools`) has every connector tool baked in at module
  // load (the full, tenant-agnostic snapshot). Rebuild a TENANT-FILTERED list:
  // start from the base, drop ALL connector tools, then re-append exactly the
  // connector tools this tenant class may see (`connectorToolDefs(tenantClass)` —
  // which excludes commercial-only descriptors for gov). Native + "all"-availability
  // connectors (Google/GitHub) are unchanged for BOTH classes; only commercial-only
  // (Nango) tools are withheld from a gov tenant's model. A caller-supplied
  // `opts.tools` is treated the same way (filtered), so no surface bypasses L1.
  // ── GUI runtime-config (design §8) — per-org connector ENABLEMENT ──────────────
  // Load the org's runtime config (a MISSING row ⇒ all enabled / breadth on / mcp off —
  // today's behavior). The connector tool list is narrowed by it: a disabled provider's
  // tools and (when breadthEnabled=false) breadth-connector tools are excluded. The SAME
  // filter is threaded into executeTool below so dispatch refuses a disabled connector too
  // (defense in depth). Default-config ⇒ no narrowing ⇒ behavior unchanged.
  const runtimeConfig = await getRuntimeConfig(opts.orgId);
  // ── AGENT POLICY (design D9/§8) — the MIDDLE gate of RBAC ∩ AgentPolicy ∩ Classification.
  // Load the org's per-call policy ONCE (a MISSING row ⇒ PERMISSIVE: all tools/domains, no arg
  // bounds = today's behavior). It is enforced per-tool BELOW, after handle-resolve and before
  // the write-path taint check (order: resolve → agentpolicy → taint → execute).
  const agentPolicy = await getAgentPolicy(opts.orgId);
  // ── PROJECT ALLOWLIST → a CEILING ON THE CONTEXT, not a check on an argument ──────
  // The policy's `allowedProjectIds` is folded into the AuthContext ONCE, here, so every
  // project gate in the RBAC layer enforces it against the projectId the SERVER resolved
  // from the row — not against a model-supplied `projectId` arg that a tool may not take
  // (`get_work_item` takes only `itemId`) or that a model can simply omit. See
  // policy/project-scope.ts for the bug this closes. Narrowing only: it INTERSECTS with a
  // project-scoped API key's own ceiling, so the agent can never reach past its caller.
  // A null allowlist (the permissive default) returns the context unchanged.
  const scopedAuth = narrowAuthToPolicyProjects(opts.auth, agentPolicy.allowedProjectIds);
  const enabledFilter = {
    enabledConnectors: runtimeConfig.enabledConnectors,
    breadthEnabled: runtimeConfig.breadthEnabled,
  };
  const allConnectorNames = connectorToolNames(); // full set (no class) — to subtract
  const baseTools = opts.tools ?? cosmosTools;
  // Plugin tools are subtracted here and re-added below, exactly as connector
  // tools are, so the re-add is the single place they enter the offered set. A
  // caller that passes plugin defs in `opts.tools` (the chat bots now do, to
  // get past the `requested` narrowing) would otherwise have them counted
  // twice, and a duplicate tool name is an API error from the model.
  const allPluginDefs = await pluginToolDefs(opts.orgId);
  const allPluginNames = new Set(allPluginDefs.map((t) => t.name));
  const nativeAndForeign = baseTools.filter(
    (t) => !allConnectorNames.has(t.name) && !allPluginNames.has(t.name),
  );
  // With a caller-supplied list, connector tools are re-added ONLY where that list
  // named them: the tenant and runtime-config filters narrow the caller's choice,
  // never widen it. (They used to be re-added wholesale, so a READONLY bot or
  // `tools: []` still offered send_email / slack_post_message.) Without one, the
  // default catalog is every connector tool the tenant and config allow.
  const requested = opts.tools ? new Set(opts.tools.map((t) => t.name)) : null;
  // Tools contributed by PLUGINS this org has enabled. Narrowed by a
  // caller-supplied list exactly as connector tools are: these filters narrow a
  // caller's choice, never widen it, so a READONLY bot does not acquire a
  // plugin's writes just by an org having the plugin on.
  const pluginTools = allPluginDefs.filter((t) => !requested || requested.has(t.name));
  const tenantTools: ToolDefinition[] = [
    ...nativeAndForeign,
    ...connectorToolDefs(opts.tenantClass, enabledFilter).filter((t) => !requested || requested.has(t.name)),
    ...pluginTools,
  ];
  // ── CONFIRM-CLASS tools (deletes, access changes, closing a ceremony, bulk
  // changes) run only after the USER answers a preview: see confirmation.ts. That
  // needs this user's own assistant conversation to ask in. A run without one (a
  // chat bot, a meeting summary) is not offered these tools at all; a run with
  // one is offered them with the optional token argument described.
  const forcedId = opts.forcedConfirmationId;
  if (forcedId && !opts.runMessageId) throw new Error("a forced confirmation needs its run message");
  const channel = tenantTools.some(isConfirmClass)
    ? await confirmationChannel({
        orgId: opts.orgId,
        userId: opts.userId,
        conversationId: opts.conversationId,
        runMessageId: opts.runMessageId,
        forcedConfirmationId: forcedId,
      })
    : null;
  const offeredTools = channel
    ? tenantTools.map((t) => (isConfirmClass(t) ? withConfirmationArg(t) : t))
    : tenantTools.filter((t) => !isConfirmClass(t));
  // Each confirm-class tool, with the arguments it declares as its targets (what
  // the preview counts; see `confirmTargets` on ToolDefinition).
  const confirmTargets: ReadonlyMap<string, readonly string[] | undefined> = new Map(
    offeredTools.filter(isConfirmClass).map((t) => [t.name, t.confirmTargets]),
  );
  const confirmClass: ReadonlySet<string> = new Set(confirmTargets.keys());
  // Item-creating tools: tagged, or named on the list. The name check holds a
  // caller-supplied def without the tag to the cap too (dispatch is by name).
  const creating: ReadonlySet<string> = new Set(
    offeredTools.filter((t) => isItemCreating(t) || ITEM_CREATING_NAMES.has(t.name)).map((t) => t.name),
  );
  // Tools that send what they are given outside Cosmos (see the handle check below).
  // Handles minted or resolved in this run belong to this conversation, user and org.
  const handleScope = { conversationId: opts.conversationId, userId: opts.userId, orgId: opts.orgId };
  const sendsOutside = (name: string) => allConnectorNames.has(name) || OUTSIDE_NATIVE_TOOLS.has(name);
  // Confirm-class tools that act on no stored item: one action bound to its arguments.
  const singleAction: ReadonlySet<string> = new Set(
    offeredTools.filter((t) => isConfirmClass(t) && t.confirmSingleAction === true).map((t) => t.name),
  );
  const tools = toModelTools(offeredTools);
  // What the model was offered: the only names this run will execute.
  const offered: ReadonlySet<string> = new Set(offeredTools.map((t) => t.name));
  const max = opts.maxIterations ?? MAX_TOOL_ITERATIONS;
  const model = opts.model ?? DEFAULT_MODEL;
  const messages: ModelMessage[] = [{ role: "user", content: opts.initialPrompt }];
  const toolCalls: AgentToolCall[] = [];
  // Item-creating calls of this run that may have created an item (`usesSlot`).
  let itemsCreated = 0;
  let finalText = "";
  let streamed = "";
  const turnTexts: string[] = [];

  // ── WHICH PROJECTS IS THIS PERSON IN? ───────────────────────────────────
  // Resolved ONCE, from `scopedAuth` — the same context the tools are authorised against,
  // already narrowed by the agent policy — so what the model is TOLD can never exceed what
  // it can REACH. Project names are DATA: the block is gated through the egress chokepoint
  // as a `list_projects` result would be, and degrades to ids alone when withheld. See
  // project-roster.ts. Best-effort: a roster that cannot be built must not fail the run.
  let systemPrompt = opts.systemPrompt;
  let rosterIds: string[] = [];
  // A run a Confirm click started has no model turn: nothing to tell it.
  if (!forcedId) try {
    const roster = await projectRoster({
      auth: scopedAuth,
      orgId: opts.orgId,
      tenantClass: opts.tenantClass,
      conversationId: opts.conversationId,
    });
    if (roster.block) systemPrompt = `${systemPrompt}\n\n${roster.block}`;
    rosterIds = roster.ids;
  } catch {
    // Leaving the roster out costs a discovery round-trip; it never widens access, because
    // every gate below still enforces `scopedAuth` on its own.
  }
  // ── WHAT THE USER HAS OPEN ──────────────────────────────────────────────
  // Client-reported ids, each kept only if this run could already reach the row: checked
  // with `scopedAuth` (never `opts.auth`), the offered tools and the agent policy, through
  // the same functions the read tools call. The project is kept only if the roster above
  // printed it. Best-effort: a failure leaves the block out and never fails the run.
  if (!forcedId && (opts.pageContext || opts.onPageContext)) {
    let accepted: PageContextAccepted = NOTHING_ACCEPTED;
    try {
      const page = await pageContextBlock({
        input: opts.pageContext,
        auth: scopedAuth,
        orgId: opts.orgId,
        userId: opts.userId,
        offered,
        policy: agentPolicy,
        tenantClass: opts.tenantClass,
        conversationId: opts.conversationId,
        rosterIds,
      });
      if (page.block) systemPrompt = `${systemPrompt}\n\n${page.block}`;
      accepted = page.accepted;
    } catch {
      // Left out; nothing is widened.
    }
    opts.onPageContext?.(accepted);
  }
  // The previews still waiting for this user's answer, with their tokens: the
  // history the model gets is text only, so the token would otherwise be lost
  // between the run that showed the preview and the one the user's yes starts.
  if (channel && !forcedId) {
    try {
      const pending = await pendingConfirmationsBlock({ channel, orgId: opts.orgId, userId: opts.userId });
      if (pending) systemPrompt = `${systemPrompt}\n\n${pending}`;
    } catch {
      // Without it a confirmed change can't be made this run; nothing is widened.
    }
  }

  // The one call of a run a Confirm click started, built from the stored
  // preview: its tool and the model's own arguments as previewed.
  let forcedUse: { id: string; name: string; input: Record<string, unknown> } | null = null;
  if (forcedId) {
    const row = channel
      ? await prisma.assistantConfirmation.findFirst({
          where: { id: forcedId, orgId: opts.orgId, userId: opts.userId, conversationId: opts.conversationId },
          select: { toolName: true, args: true },
        })
      : null;
    if (!row || !row.args || typeof row.args !== "object" || Array.isArray(row.args)) {
      const refused = { error: "That proposal can't be confirmed any more. Nothing was changed." };
      toolCalls.push({ id: `confirm-${forcedId}`, name: row?.toolName ?? "unknown", arguments: {}, result: refused });
      return { text: CLICK_NOT_DONE_REPLY, transcript: CLICK_NOT_DONE_REPLY, toolCalls };
    }
    forcedUse = { id: `confirm-${forcedId}`, name: row.toolName, input: row.args as Record<string, unknown> };
  }

  for (let turn = 0; turn < max; turn++) {
    const ctx = { orgId: opts.orgId, userId: opts.userId, conversationId: opts.conversationId, turn, tenantClass: opts.tenantClass, mode: "enforced" as const };
    // Restarting the text each turn made a tool turn's preamble swallow the
    // start of the final answer downstream; separate the turns instead.
    let separator = streamed ? "\n\n" : "";
    const reply = forcedUse
      ? { text: "", toolUses: [forcedUse], stopReason: "tool_use" as const }
      : await runModelTurn({
      ctx,
      system: systemPrompt,
      messages,
      tools,
      model,
      onTextDelta: opts.onDelta
        ? (delta) => {
            if (!delta) return;
            streamed += separator + delta;
            separator = "";
            opts.onDelta?.(streamed);
          }
        : undefined,
    });

    if (reply.text) turnTexts.push(reply.text);
    if (reply.toolUses.length === 0) {
      finalText = reply.text;
      break;
    }

    // Append the assistant's native tool_use blocks verbatim.
    messages.push({
      role: "assistant",
      content: [
        ...(reply.text ? [{ type: "text" as const, text: reply.text }] : []),
        ...reply.toolUses.map((u) => ({ type: "tool_use" as const, id: u.id, name: u.name, input: u.input })),
      ],
    });

    // Run each tool as the invoking user; PROJECT each result through the gate
    // before it can re-enter the model context.
    const toolResultBlocks = [];
    const flagOn = handlesEnabled();
    for (const u of reply.toolUses) {
      // ── OFFERED gate (before anything else) ──────────────────────────────────
      // Run only a tool the model was offered this run. A name outside the list (a
      // forged or hallucinated call, or a tool a bot's scope or the caller removed)
      // is refused and audited, native or connector alike; nothing is resolved or run.
      if (!offered.has(u.name)) {
        logEgressDecision({
          conversationId: opts.conversationId, turn, valueKind: "tool_args",
          toolName: u.name, exposed: false, withheldCount: 1,
          contentHash: sha256Hex(JSON.stringify(u.input ?? {})), decidedBy: "tool_not_offered_block",
          tenantClass: opts.tenantClass, mode: "enforced",
        });
        const notOffered = { error: `tool "${u.name}" is not available in this conversation` };
        toolResultBlocks.push({ type: "tool_result" as const, tool_use_id: u.id, content: JSON.stringify(notOffered) });
        toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: notOffered });
        continue;
      }
      // ── THE CLICKED CALL (a run a Confirm click started) ─────────────────────
      // Only a confirm-class, click-eligible call with no withheld-value handle
      // in it; refused here otherwise, before anything is resolved or run.
      const isForced = forcedUse !== null && u.id === forcedUse.id;
      if (isForced && (!confirmClass.has(u.name) || !isClickConfirmable(u.name, u.input) || containsHandle(u.input))) {
        const notClickable = { error: "That change can't be confirmed with a button. Nothing was changed. Ask for it again and reply to its preview." };
        toolResultBlocks.push({ type: "tool_result" as const, tool_use_id: u.id, content: JSON.stringify(notClickable) });
        toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: notClickable });
        continue;
      }
      // ── ITEM CAP ─────────────────────────────────────────────────────────────
      // At most ITEM_CREATE_CAP item-creating calls may create an item in one run.
      // Refused before anything is resolved or run; the refusal names no row data.
      if (creating.has(u.name) && itemsCreated >= ITEM_CREATE_CAP) {
        const refusal = capRefusal(u.name);
        toolResultBlocks.push({ type: "tool_result" as const, tool_use_id: u.id, content: JSON.stringify(refusal) });
        toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: refusal });
        continue;
      }
      // ── NO HANDLES OUT OF COSMOS ─────────────────────────────────────────────
      // A tool that sends data outside Cosmos (every connector tool, and the link
      // fetchers) never gets a handle resolved into its args: that would carry a
      // withheld value out, which the model never saw. Checked before resolving,
      // whatever the target's ceiling (in a gov org with no classification rows a
      // handle is UNCLASSIFIED, so the taint check below would let it through).
      if (sendsOutside(u.name) && containsHandle(u.input)) {
        logEgressDecision({
          conversationId: opts.conversationId, turn, valueKind: "tool_args",
          toolName: u.name, exposed: false, withheldCount: 1,
          contentHash: sha256Hex(JSON.stringify(u.input)), decidedBy: "handle_taint_block",
          tenantClass: opts.tenantClass, mode: "enforced",
        });
        toolResultBlocks.push({ type: "tool_result" as const, tool_use_id: u.id, content: JSON.stringify(HANDLE_OUT_REFUSAL) });
        toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: HANDLE_OUT_REFUSAL });
        continue;
      }
      // ── RESOLVE handles in the tool args BEFORE execution (in-boundary) ──
      // The model may carry an opaque handle (a token minted for a previously
      // withheld CUI field) into a later tool call. Resolve every whole-string,
      // conversation-scoped handle to its REAL value so the executor acts on the
      // CUI the model never read. resolveHandlesDeep is exact-match + bounded-depth;
      // a non-matching / wrong-conversation / fabricated handle passes through
      // literally (harmless). The RESOLVED value goes ONLY to the executor; its
      // result is re-gated below (no echo-back to the model).
      // The tool's TARGET project scope, if the model's call carried a string
      // `projectId`. Used ONLY by the WRITE-PATH TAINT check below, where it
      // describes where the data would LAND. It is deliberately NOT an input to the
      // per-result READ ceiling any more: see `conservativeCeiling` below.
      const projectId = typeof (u.input as { projectId?: unknown }).projectId === "string"
        ? (u.input as { projectId: string }).projectId : undefined;
      let execInput: Record<string, unknown> = u.input;
      let resolvedCount = 0;
      // C1: the HIGHEST mint-time ceiling among the handles resolved in THIS tool's
      // args. Folded into the result's effective gate ceiling below so a value
      // withheld under a high ceiling can never be resolved-and-echoed back under a
      // lower per-turn ceiling (e.g. a no-projectId turn re-gating at the org ceiling).
      let resolvedMaxCeiling: ClassificationLevel | null = null;
      if (flagOn) {
        const r = await resolveHandlesDeep(u.input, handleScope);
        execInput = r.resolved as Record<string, unknown>;
        resolvedCount = r.count;
        resolvedMaxCeiling = r.maxCeiling;
      }

      // ── AGENT POLICY (the MIDDLE gate, design D9/§8) ─────────────────────────────
      // Order: resolve → AGENTPOLICY → taint → execute. Runs on the RESOLVED args
      // (execInput) so a clamp/deny is decided against what the executor would actually
      // receive (handles only ever resolve CUI *string* fields — never the numeric
      // `limit`/`maxResults` or the allowlist-key `projectId` this gate reads — so the
      // tools/domain/arg axes are stable across resolution).
      //   • deny  ⇒ DO NOT execute. Hand the model a block error (names the axis/reason,
      //             NEVER CUI) + audit decidedBy:"agentpolicy" (hash of the ORIGINAL args,
      //             counts only) + continue. The PERMISSIVE default (no policy row) makes
      //             this a no-op, so a no-policy org runs every tool unchanged.
      //   • clamp ⇒ execute with the clamped args (the executor receives the reduced
      //             limit) + a non-blocking audit note. Clamp re-applies to execInput so
      //             both the clamp AND any handle resolution reach the executor.
      const policyDecision = checkAgentPolicy(agentPolicy, u.name, execInput);
      if (policyDecision.action === "deny") {
        logEgressDecision({
          conversationId: opts.conversationId, turn, valueKind: "tool_args",
          toolName: u.name, exposed: false, withheldCount: 1,
          contentHash: sha256Hex(JSON.stringify(u.input)), decidedBy: "agentpolicy",
          tenantClass: opts.tenantClass, mode: "enforced",
        });
        const policyError = { error: `blocked by agent policy: ${policyDecision.reason}` };
        toolResultBlocks.push({
          type: "tool_result" as const,
          tool_use_id: u.id,
          content: JSON.stringify(policyError),
        });
        // Record the ORIGINAL (handle) args in the UI/audit trail — never the resolved
        // CUI — consistent with the taint-block path; nothing was executed.
        toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: policyError });
        continue;
      }
      if (policyDecision.action === "clamp" && policyDecision.clampedArgs) {
        execInput = policyDecision.clampedArgs;
        // Non-blocking AC-3/AC-6 evidence: an arg was bounded down by policy (the tool
        // still runs). exposed:true marks this as an ALLOW-path (clamp, not a withhold).
        logEgressDecision({
          conversationId: opts.conversationId, turn, valueKind: "tool_args",
          toolName: u.name, exposed: true, withheldCount: 0,
          contentHash: sha256Hex(JSON.stringify(execInput)), decidedBy: "agentpolicy",
          tenantClass: opts.tenantClass, mode: "enforced",
        });
      }

      if (flagOn) {
        if (resolvedCount > 0) {
          // ── WRITE-PATH TAINT (fail-closed) ────────────────────────────────────
          // A value resolved from a handle minted at ceiling X may only be used in a
          // tool call whose TARGET context is classified ≥ X. `targetCeiling` is the
          // RAW effective ceiling of where the data would LAND (org ceiling when no
          // projectId) — NOT the v2.9.0-folded result ceiling. If the target is below
          // the resolved value's mint ceiling, executing this tool would PERSIST CUI
          // into a lower-classification container (down-classification laundering by
          // reference). REJECT before executeTool: the CUI is never written, never
          // logged, and never reaches the model (the error names only LEVELS).
          // `effectiveCeiling(orgId, projectId)` ON PURPOSE, where the read path above
          // uses `conservativeCeiling`. The two paths ask different questions of the same
          // argument. Here `projectId` is LOAD-BEARING rather than a hint: the executor is
          // about to write to that project, so the id describes the destination container,
          // and a model that names the wrong one simply writes somewhere else — a target it
          // misreports is a target it does not reach. Using the conservative ceiling here
          // would instead compare the resolved value against the org's HIGHEST ceiling,
          // which LOOSENS this gate: a write into an UNCLASSIFIED project would pass merely
          // because some other project is CUI. That is the one direction a taint check may
          // not move, so this call keeps per-project semantics.
          const targetCeiling = await effectiveCeiling(opts.orgId, projectId);
          if (resolvedMaxCeiling !== null && rankOf(targetCeiling) < rankOf(resolvedMaxCeiling)) {
            // AC-4 evidence: a down-classification write was PREVENTED. The hash is of
            // the ORIGINAL (handle) args — never the resolved CUI.
            logEgressDecision({
              conversationId: opts.conversationId, turn, valueKind: "tool_args",
              toolName: u.name, exposed: false, withheldCount: resolvedCount,
              contentHash: sha256Hex(JSON.stringify(u.input)), decidedBy: "handle_taint_block",
              tenantClass: opts.tenantClass, mode: "enforced", ceiling: resolvedMaxCeiling,
            });
            // Hand the model a structured taint-violation error (LEVELS only, no CUI)
            // so it sees the rejection and can retarget; do NOT execute the tool.
            const taintError = {
              error: `blocked: a value classified ${resolvedMaxCeiling} cannot be written into a context cleared only for ${targetCeiling} (would spill CUI into a lower-classification container). Use a project cleared for ${resolvedMaxCeiling}.`,
            };
            toolResultBlocks.push({
              type: "tool_result" as const,
              tool_use_id: u.id,
              content: JSON.stringify(taintError),
            });
            // Record the ORIGINAL (handle) args in the trail — never the resolved CUI,
            // consistent with the existing "userView/arguments → UI" rule. The result
            // is the levels-only error (no CUI), since nothing was executed.
            toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: taintError });
            continue;
          }
          // AC-4: record that N handles (CUI) moved by reference into an in-boundary
          // tool (allow path — target cleared ≥ resolved). The hash is of the ORIGINAL
          // (handle) args — never the resolved CUI.
          logEgressDecision({
            conversationId: opts.conversationId, turn, valueKind: "tool_args",
            toolName: u.name, exposed: false, withheldCount: resolvedCount,
            contentHash: sha256Hex(JSON.stringify(u.input)), decidedBy: "handle_resolve",
            tenantClass: opts.tenantClass, mode: "enforced",
          });
        }
      }
      // ── CONFIRMATION (confirm-class tools only; last gate before execution) ──
      // No token: nothing runs; the model gets a preview and a token. A token
      // runs the call only once the user has answered in a later message, with
      // the same arguments and the same resolved targets (confirmation.ts).
      let gateOutput: Record<string, unknown> | undefined;
      let confirmedBound: unknown;
      if (channel && confirmClass.has(u.name)) {
        const gate = await confirmationGate({
          channel, orgId: opts.orgId, userId: opts.userId, toolName: u.name, args: u.input, execInput,
          ctx: { orgId: opts.orgId, userId: opts.userId, auth: scopedAuth },
          targets: confirmTargets.get(u.name),
          singleAction: singleAction.has(u.name),
          ...(isForced && { forcedRowId: forcedId }),
        });
        if (gate.kind === "notice") {
          // Written by the confirmation step from the model's own arguments, ids and
          // counts — no row content — so it is handed over as is (exposed, audited).
          logEgressDecision({
            conversationId: opts.conversationId, turn, valueKind: "tool_result",
            toolName: u.name, exposed: true, withheldCount: 0,
            contentHash: sha256Hex(JSON.stringify(gate.forModel)), decidedBy: "none",
            tenantClass: opts.tenantClass, mode: "enforced",
          });
          toolResultBlocks.push({ type: "tool_result" as const, tool_use_id: u.id, content: JSON.stringify(gate.forModel) });
          toolCalls.push({
            id: u.id, name: u.name, arguments: withoutToken(u.input), result: gate.forUser,
            ...(gate.created && { proposal: gate.created }),
          });
          continue;
        }
        if (gate.kind === "result") gateOutput = gate.output;
        else {
          execInput = gate.execInput;
          confirmedBound = gate.bound;
          if (isForced) forced.claimed = true;
        }
      } else if (isForced) {
        // Never reached: a forced call is confirm-class and the run has a channel. Fail closed.
        const noGate = { error: "That change can't be confirmed here. Nothing was changed." };
        toolResultBlocks.push({ type: "tool_result" as const, tool_use_id: u.id, content: JSON.stringify(noGate) });
        toolCalls.push({ id: u.id, name: u.name, arguments: u.input, result: noGate });
        continue;
      }
      // Thread the tenant class + conversation id so the connector dispatch layer
      // (L2) can hard-refuse a commercial-only tool for a gov tenant and AUDIT it.
      const before: { value?: unknown } = {};
      const output = gateOutput ?? await executeTool(u.name, execInput, {
        original: before,
        orgId: opts.orgId,
        userId: opts.userId,
        // `scopedAuth`, NOT `opts.auth`: the agent policy's project allowlist rides on the
        // context so it binds tools that never name a project. Identical to `opts.auth`
        // for an org with no allowlist set.
        auth: scopedAuth,
        userTexts: opts.userTexts,
        offered,
        tenantClass: opts.tenantClass,
        conversationId: opts.conversationId,
        // Defense in depth: dispatch refuses a tool whose connector this org disabled.
        enabled: enabledFilter,
        // What the confirmed preview bound (an email's final text), from the row.
        ...(confirmedBound !== undefined && { confirmedBound }),
      });
      const original = before.value ?? output;
      if (creating.has(u.name) && usesSlot(u.name, output)) itemsCreated++;
      // C1 FIX: fold the resolved handles' mint-time ceiling into the result's
      // effective gate ceiling (max-by-rank). Resolving a CUI-minted handle forces
      // this turn's result to be gated at ≥CUI ⇒ rank ≥ FOUO ⇒ WITHHELD for BOTH
      // tenants — so a high-ceiling value can never reach the model via a re-gate at
      // a lower per-turn ceiling, even on the otherwise-EXPOSED branch. Adds only a
      // FLOOR (never lowers the per-result ceiling); non-handle turns are unchanged.
      // The per-result READ ceiling is `conservativeCeiling(opts.orgId)` — max over
      // the org row AND every per-project row — NOT `effectiveCeiling(orgId, projectId)`.
      // `projectId` here is MODEL input, and on the read path it is an unverified HINT:
      // nothing checks the executor used it. `get_work_item` takes only `itemId`, so a
      // read of an item in a CUI project carried no project at all and gated at the org
      // ceiling; and a call may name a DECOY lower-classified project while the executor
      // returns the high-classified row regardless, which made the ceiling
      // model-controlled (and prompt-injection-reachable — the instruction can sit in a
      // ticket the model is reading). Deriving the ceiling from the org alone removes
      // model input from this decision entirely. It only ever RAISES the ceiling, and
      // for an org with no per-project rows it is identical to before.
      //
      // The C1 fold is UNCHANGED and still applies on top: a resolved handle's mint-time
      // ceiling is folded in by max-by-rank, so a value withheld under a high ceiling can
      // never be echoed back under a lower one even if the org's rows change between turns.
      const ceiling = maxByRank(await conservativeCeiling(opts.orgId), resolvedMaxCeiling);
      const projected = projectForModel(output, ctx, { valueKind: "tool_result", toolName: u.name, ceiling });
      // AC-4: the gate's verdict on THIS tool result. `EgressDecision` is documented as
      // "Logged for EVERY value the gate processes", and every other caller honours that —
      // `runModelTurn` logs one row for the system prompt and one per message body. But
      // `projectForModel` is PURE and logs nothing itself, so the obligation sits on each
      // call site, and this call site did not meet it. The result: the highest-volume flow
      // in the system, and the only one carrying database rows OUTWARD to the model, was
      // the single flow with no evidence row.
      //
      // The damage was not only a missing row. `withholdRate` on the governance dashboard
      // divides withheld by total over whatever rows exist, and the rows that existed were
      // overwhelmingly system/user prompts — which the gate exposes unconditionally. So the
      // dashboard reported a withhold rate near zero no matter how much data was withheld.
      //
      // NOT sampled, deliberately. `egress_decisions` is append-only (UPDATE/DELETE are
      // REVOKEd from cosmos_app, plus a BEFORE UPDATE OR DELETE guard trigger) and carries
      // an AU-9 hash chain in `row_hash`/`prev_hash`. A sampled audit log still verifies
      // clean while having holes — the one property an evidence trail must not have — and
      // since the table cannot be pruned, sampling would not even buy the space back later.
      //
      // Distinct from the `handle_mint` row below, which hashes the WITHHELD structural view
      // (what the model was handed). This row hashes the SOURCE value the gate judged, so the
      // two are telling you different things and both are wanted.
      logEgressDecision(projected.decision.exposed ? { ...projected.decision, withheldCount: withheldRecords(output) } : projected.decision);
      // On WITHHOLD, don't hand the model the opaque placeholder — give it a
      // STRUCTURAL projection (id + allowlisted enums/dates, never free-text/CUI)
      // so it can still orchestrate entities by id under the MAC ceiling.
      // `projectResult` unwraps executor wrappers ({count, items:[...]}) and is
      // itself default-deny (unknown entity / non-entity ⇒ full withhold).
      let modelView = projected.decision.exposed
        ? projected.modelValue                                        // exposed: full value
        : projectResult(output, entityTypeForTool(u.name), u.name);   // withheld: structural-only view (a refusal keeps its server-written text)
      // ── MINT handles on WITHHOLD (augment the structural view) ──
      // Only on the withheld path (exposed already gives the model the value, so
      // there is nothing to reference). For each HANDLEABLE_FIELDS CUI string field
      // present on a source entity, mint an opaque token and ADD it to the model
      // view (the structural fields stay). The model gets TOKENS, never the values
      // — and can later carry a token into a tool call (resolved above, in-boundary).
      // A result shown with some records withheld mints for those records alone.
      const withheldHere = projected.decision.exposed && withheldRecords(output) > 0;
      if (flagOn && (!projected.decision.exposed || withheldHere)) {
        const entityType = entityTypeForTool(u.name);
        // Bind THIS result's (possibly handle-raised) ceiling to any handle minted on
        // the withheld structural view, so a downstream resolve of one of these tokens
        // re-gates at ≥ this ceiling too (C1 binding propagates transitively).
        const aug = await augmentWithHandles(modelView, withheldHere ? originalsOfMarked(output, original) : original, entityType, handleScope, ceiling);
        modelView = aug.modelView;
        if (aug.minted > 0) {
          // AC-4: record that N withheld CUI fields were minted as opaque handles.
          // The hash is of the WITHHELD structural model view (no CUI), not the source.
          logEgressDecision({
            conversationId: opts.conversationId, turn, valueKind: "tool_result",
            toolName: u.name, exposed: false, withheldCount: aug.minted,
            contentHash: sha256Hex(JSON.stringify(modelView)), decidedBy: "handle_mint",
            tenantClass: opts.tenantClass, mode: "enforced",
          });
        }
      }
      toolResultBlocks.push({
        type: "tool_result" as const,
        tool_use_id: u.id,
        content: JSON.stringify(modelView),
      });
      // userView (the full output) still flows only to the UI, never to the model.
      // Record the ORIGINAL (handle) args in the toolCalls trail — NOT the resolved
      // CUI: the resolved value is a withheld value the model fed back by reference,
      // so widening this UI/audit record to the resolved CUI would re-expose it to a
      // surface that only ever shows what the invoking user already sees. Keep it
      // consistent with the existing "userView/arguments → UI" rule.
      toolCalls.push({ id: u.id, name: u.name, arguments: confirmClass.has(u.name) ? withoutToken(u.input) : u.input, result: original });
    }
    messages.push({ role: "user", content: toolResultBlocks });
    // A run a Confirm click started stops after its one call, with a fixed
    // reply: no model turn reads the result, and no text of it reaches the
    // conversation's history.
    if (forcedUse) {
      const last = toolCalls.at(-1);
      finalText = forced.claimed && last && !isRefusal(last.result) ? CLICK_DONE_REPLY : CLICK_NOT_DONE_REPLY;
      turnTexts.push(finalText);
      break;
    }
  }

  if (!finalText) {
    finalText = toolLimitReply(toolCalls, creating);
    turnTexts.push(finalText);
  }
  return { text: finalText, transcript: turnTexts.join("\n\n"), toolCalls };
}
