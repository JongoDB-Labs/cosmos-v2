/**
 * Tool-call status normalization for the chat UI.
 *
 * The assistant surfaces each tool call as a status chip ("Listing projects…",
 * "Updated work item"). Three shapes of tool call reach the renderer and they do
 * NOT agree on whether a `status` field is present:
 *
 *   1. LIVE, streaming    — the client mints `{…, status: "running"}` on
 *      `tool_call_start` and flips it to `"done"` on `tool_call_result`.
 *   2. The `done` SSE event — carries the agent loop's `AgentToolCall[]`
 *      (`{id, name, arguments, result}`) which has NO `status` field.
 *   3. PERSISTED history   — `AssistantMessage.toolCalls` is stored in the same
 *      status-less `AgentToolCall` shape, so a reopened conversation replays
 *      status-less chips.
 *
 * The original renderer treated "done" as `status === "done"`, so both (2) and
 * (3) — every finished tool call whose status was absent — rendered as the
 * spinning "running" state forever. These helpers make the state machine
 * explicit and default-closed: a chip is running ONLY when explicitly marked so;
 * everything else is done.
 */

export type ToolCallStatus = "running" | "done";

/** Loose shape accepted from any of the three sources above. */
export interface ToolCallLike {
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  result?: unknown;
  status?: ToolCallStatus | string;
}

/**
 * A tool call is still running ONLY when it is explicitly marked `"running"`.
 * A `"done"` status, or NO status at all (the `done` event and persisted
 * history), means the call has completed — so it never spins. This is the fix
 * for chips stuck in the loading state after `done` and on conversation reload.
 */
export function isToolCallRunning(tc: ToolCallLike): boolean {
  return tc.status === "running";
}

/**
 * Force every tool call to `done`. Called when the turn completes (`done`
 * event) and when the stream closes or is aborted, so no chip is left spinning:
 * a tool call present on a completed/closed turn has, by definition, finished
 * (or will never report a result — either way it must stop spinning).
 */
export function finalizeToolCalls<T extends ToolCallLike>(
  tcs: readonly T[],
): (T & { status: ToolCallStatus })[] {
  return tcs.map((tc) => ({ ...tc, status: "done" as const }));
}

/**
 * True when any tool call in the list is still (explicitly) running — used to
 * decide whether a closing stream needs finalizing.
 */
export function hasRunningToolCall(tcs: readonly ToolCallLike[]): boolean {
  return tcs.some(isToolCallRunning);
}

/**
 * What a call came to, for its chip.
 *
 *   - `running`  : still executing (see `isToolCallRunning`).
 *   - `proposed` : a confirm-class call made without its token. Nothing ran:
 *                  the loop answered with a preview and is waiting for the
 *                  user's yes (lib/ai/confirmation.ts).
 *   - `refused`  : the answer is a refusal, `{ error }`. Nothing was done.
 *   - `done`     : anything else.
 *
 * The chip used to say "Deleted work item" (or "Ran delete_board") for every
 * finished call, so a preview read as the change it was only asking about.
 */
export type ToolCallOutcome = "running" | "proposed" | "refused" | "done";

export function toolCallOutcome(tc: ToolCallLike): ToolCallOutcome {
  if (isToolCallRunning(tc)) return "running";
  const r = tc.result;
  if (r !== null && typeof r === "object" && !Array.isArray(r)) {
    const rec = r as Record<string, unknown>;
    if (rec.status === "confirmation_required") return "proposed";
    if (typeof rec.error === "string") return "refused";
  }
  return "done";
}

/**
 * The arguments of a proposed outside action that the user must see to judge it,
 * per tool, in display order. The preview (`result.change`) holds the model's
 * exact arguments, so the chip shows them as sent, not as the model describes them.
 */
const PROPOSAL_FIELDS: Record<string, readonly (readonly [key: string, label: string])[]> = {
  fetch_found_url: [["url", "Link"]],
  send_email: [["to", "To"], ["cc", "Cc"], ["bcc", "Bcc"], ["subject", "Subject"]],
  slack_post_message: [["channel", "Channel"]],
  jira_create_issue: [["projectKey", "Project"], ["summary", "Summary"]],
  update_calendar_event: [["eventId", "Event"]],
  nango_proxy_write: [["provider", "App"], ["method", "Method"], ["endpoint", "Path"]],
};

/** The key details of a proposed outside action, as `[label, value]` pairs. Empty when not proposed or not listed. */
export function proposalDetails(tc: ToolCallLike): [string, string][] {
  if (toolCallOutcome(tc) !== "proposed" || !tc.name) return [];
  const fields = PROPOSAL_FIELDS[tc.name];
  const change = (tc.result as { change?: unknown }).change;
  if (!fields || !change || typeof change !== "object" || Array.isArray(change)) return [];
  const out: [string, string][] = [];
  for (const [key, label] of fields) {
    const v = (change as Record<string, unknown>)[key];
    // Show every value as the executor would receive it; never drop one it might act on.
    const show = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x) ?? "");
    const text = v === undefined || v === null ? "" : Array.isArray(v) ? v.map(show).join(", ") : show(v);
    if (text) out.push([label, text]);
  }
  return out;
}
