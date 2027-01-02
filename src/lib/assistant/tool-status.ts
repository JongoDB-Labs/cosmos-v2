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
import { personRows, type Person } from "@/lib/mcp/person-name";

export type ToolCallStatus = "running" | "done";

/** Loose shape accepted from any of the three sources above. */
export interface ToolCallLike {
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  result?: unknown;
  status?: ToolCallStatus | string;
  /** Set by the server only when the call stored a preview the chip's buttons can answer. */
  proposal?: unknown;
}

/** The preview a call stored, as the server marked it; null for anything else. */
export interface ToolCallProposal {
  confirmationId: string;
  expiresAt: string;
  clickable: boolean;
}

export function proposalOf(tc: ToolCallLike): ToolCallProposal | null {
  const p = tc.proposal;
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const r = p as Record<string, unknown>;
  if (typeof r.confirmationId !== "string" || typeof r.expiresAt !== "string" || typeof r.clickable !== "boolean") return null;
  return { confirmationId: r.confirmationId, expiresAt: r.expiresAt, clickable: r.clickable };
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

// ── The Confirm / Cancel buttons ─────────────────────────────────────────

/** A preview as the state endpoint returns it, read from the stored row. */
export interface ConfirmationViewDto {
  id: string;
  state: "pending" | "approved" | "confirmed" | "cancelled" | "refused" | "expired" | "gone";
  clickable?: boolean;
  toolName?: string;
  args?: Record<string, unknown>;
  targets?: { id: string; label: string | null; person?: Person; key?: string; project?: { name: string; key: string } | "none" | null }[];
  expiresAt?: string;
  emailText?: string;
  newThread?: boolean;
  currentRole?: string | null;
  /** Something it would change can't be named to this person: it can be cancelled, not confirmed. */
  unnamed?: boolean;
}

/** May the buttons show for this view now? */
export function canAnswer(view: ConfirmationViewDto | undefined, now = Date.now()): boolean {
  return !!view && view.state === "pending" && view.clickable === true && !!view.expiresAt && Date.parse(view.expiresAt) > now;
}

/** May it be confirmed, and not only cancelled? Not while part of it can't be named. */
export const canConfirm = (view: ConfirmationViewDto | undefined, now = Date.now()) => canAnswer(view, now) && !view?.unnamed;

/** Arguments shown with a default when the call leaves them out. */
const SHOWN_DEFAULTS: Record<string, Record<string, { label: string; value: string }>> = {
  add_project_member: { role: { label: "Role", value: "MEMBER" } },
  add_team_member: { isLead: { label: "Lead", value: "no" } },
};

/** What else a click-eligible call does, beyond the row it names. */
const SIDE_NOTES: Record<string, string> = {
  remove_project_member: "Also removes them from this project's teams.",
  delete_comment: "Replies to it stay, without a parent. If it is a feedback item's official answer, that answer is cleared.",
  delete_milestone: "Its deliverables stay, no longer linked to it.",
  jira_create_issue: "Jira's project settings may assign the issue and notify people.",
};

const show = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x) ?? "");
const showValue = (v: unknown) => (Array.isArray(v) ? v.map(show).join(", ") : show(v));

/** Slack markup in a message: who it notifies, and links shown as "label → url". */
export function slackNotes(text: string): { notifies: string[]; shown: string } {
  const notifies: string[] = [];
  for (const [re, who] of [
    [/<!channel>/, "everyone in the channel (@channel)"],
    [/<!here>/, "everyone active in the channel (@here)"],
    [/<!everyone>/, "everyone in the workspace (@everyone)"],
  ] as const) {
    if (re.test(text)) notifies.push(who);
  }
  const people = text.match(/<@[A-Z0-9]+(\|[^>]*)?>/gi) ?? [];
  if (people.length) notifies.push(`${people.length} mentioned ${people.length === 1 ? "person" : "people"}`);
  const shown = text.replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/gi, (_m, url: string, label: string) => `${label} → ${url}`);
  return { notifies, shown };
}

export interface ProposalDetail {
  label: string;
  value: string;
  /** Long text, shown in its own block. */
  long?: boolean;
}

/**
 * Everything the chip shows for a click-eligible preview, from the stored row:
 * the known fields first, then every other argument untruncated, defaults
 * marked, the targets by name, and what else the call does.
 */
export function confirmationDetails(view: ConfirmationViewDto): { details: ProposalDetail[]; notes: string[]; email?: string } {
  const tool = view.toolName ?? "";
  const args = view.args ?? {};
  const details: ProposalDetail[] = [];
  const notes: string[] = [];
  const done = new Set<string>();
  const push = (label: string, value: string) => details.push({ label, value, ...(value.length > 120 || value.includes("\n") ? { long: true } : {}) });

  for (const [key, label] of PROPOSAL_FIELDS[tool] ?? []) {
    done.add(key);
    const v = args[key];
    if (v !== undefined && v !== null && v !== "") push(label, showValue(v));
  }
  for (const [key, d] of Object.entries(SHOWN_DEFAULTS[tool] ?? {})) {
    done.add(key);
    const v = args[key];
    const value = v === undefined || v === null || v === "" ? `${d.value} (default)` : key === "isLead" ? (v ? "yes" : "no") : showValue(v);
    if (tool === "add_project_member" && key === "role" && view.currentRole !== undefined) {
      const next = v === undefined || v === null || v === "" ? d.value : showValue(v);
      push(d.label, view.currentRole === null ? `${value} (not on the project yet)` : view.currentRole === next ? `${value} (unchanged)` : `${view.currentRole} → ${value}`);
    } else {
      push(d.label, value);
    }
  }
  // The email's own text is shown whole below; its raw body would repeat it.
  if (tool === "send_email") done.add("body");
  const targetKeys = new Set((view.targets ?? []).map((t) => t.id));
  const placed = (view.targets ?? []).some((t) => t.project && t.project !== "none");
  for (const [key, v] of Object.entries(args)) {
    if (done.has(key) || v === undefined || v === null || v === "") continue;
    if (typeof v === "string" && targetKeys.has(v)) continue; // shown by name below
    if (key === "projectId" && placed) continue; // so is where it is
    const value = tool === "slack_post_message" && key === "text" && typeof v === "string" ? slackNotes(v).shown : showValue(v);
    push(key, value);
  }
  for (const t of view.targets ?? []) {
    push("Target", t.label ? `${t.label} (${t.id})` : t.id);
    if (t.person) for (const r of personRows(t.person)) push(r.label, r.value);
    if (t.project === "none") push("Project", "not in one");
    else if (t.project) push("Project", t.project.name);
    const key = t.key ?? (t.project && t.project !== "none" ? t.project.key : undefined);
    if (key) push("Project key", key);
  }

  if (tool === "nango_proxy_write") notes.push(`Acts as your organization's ${show(args.provider) || "app"} connection.`);
  if (tool === "slack_post_message" && typeof args.text === "string") {
    const { notifies } = slackNotes(args.text);
    if (notifies.length) notes.push(`This will notify ${notifies.join(", ")}.`);
  }
  if (SIDE_NOTES[tool]) notes.push(SIDE_NOTES[tool]);
  if (view.newThread) notes.push("Will be sent as a new email (not a reply).");
  return { details, notes, ...(view.emailText !== undefined && { email: view.emailText }) };
}

/** The chip's words for a preview's state. */
export function confirmationStateLabel(state: ConfirmationViewDto["state"]): string {
  switch (state) {
    case "pending":
      return "Waiting for your answer";
    case "approved":
      return "Confirming…";
    case "confirmed":
      return "Confirmed";
    case "cancelled":
      return "Cancelled";
    case "refused":
      return "Not done";
    case "expired":
      return "Expired — ask again";
    case "gone":
      return "No longer waiting";
  }
}
