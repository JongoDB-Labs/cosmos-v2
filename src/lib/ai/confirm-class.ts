/**
 * Confirm-class tools: the ones that delete something, grant, remove or change
 * access (a project or team membership, a role, a permission, sharing), close a
 * ceremony, or change many things at once.
 *
 * The agent loop never runs one on the model's word alone. A call without a
 * confirmation token gets a preview and a token back instead; the change is
 * made only when that token comes back after the USER has sent a new message
 * (see confirmation.ts). A caller with no way to ask the user (a chat bot)
 * is never offered one.
 *
 * This module is deliberately free of server imports so the chat bots' tool
 * filter and the arch test can use it without loading the executors.
 */

/** Names that are confirm-class by their shape. A new tool so named must be tagged `confirm: true`. */
const CONFIRM_CLASS_PREFIX = /^(bulk_|delete_|share_|grant_|revoke_)/;
/**
 * A change of access: adding, removing or changing someone's membership, role
 * or permissions (`add_project_member`, `remove_team_member`,
 * `set_project_member_role`, `update_work_role`). A prompt injection in
 * anything the assistant reads must not be able to grant access on the
 * model's word.
 */
const ACCESS_CHANGE = /^(add|remove|set|change|update|assign|unassign)_(?:\w+_)?(members?|roles?|permissions?|access)$/;
const CONFIRM_CLASS_EXACT: ReadonlySet<string> = new Set(["close_ceremony"]);

/** Does this NAME say the tool is confirm-class? The arch test holds every such tool to a `confirm: true` tag. */
export function nameIsConfirmClass(name: string): boolean {
  return CONFIRM_CLASS_PREFIX.test(name) || ACCESS_CHANGE.test(name) || CONFIRM_CLASS_EXACT.has(name);
}

/**
 * Is this tool confirm-class? The tag is the source of truth; the name rule is
 * a floor, so a plugin tool (which no core arch test sees) named `delete_…`
 * still gets the confirmation step.
 */
export function isConfirmClass(def: { name: string; confirm?: boolean }): boolean {
  return def.confirm === true || nameIsConfirmClass(def.name);
}

/** The argument a confirm-class tool takes the token in. Never passed on to the executor. */
export const CONFIRMATION_TOKEN_ARG = "confirmationToken";

/**
 * Confirm-class tools whose preview can be answered with the Confirm / Cancel
 * buttons: everything the call will do is in the arguments and target ids the
 * chip shows. Every other confirm-class tool keeps the typed reply.
 */
export const CLICK_CONFIRM_TOOLS: ReadonlySet<string> = new Set([
  "add_project_member",
  "add_team_member",
  "remove_project_member",
  "remove_team_member",
  "close_ceremony",
  "delete_ceremony_action",
  "delete_ceremony_note",
  "delete_comment",
  "delete_milestone",
  "delete_note",
  "share_note",
  "nango_proxy_write",
  "send_email",
]);

/**
 * Click-eligible only when the call names where it goes: without it the
 * executor picks a configured default at run time, which the chip can't show.
 * The test is the executor's own (`typeof x === "string" && x`).
 */
export const CLICK_CONFIRM_IF_NAMED: Readonly<Record<string, string>> = {
  slack_post_message: "channel",
  jira_create_issue: "projectKey",
};

/**
 * Confirm-class tools that never get the buttons, each because it does more
 * than its preview shows (it notifies or cancels for people not listed, runs
 * its selection again, removes other people's content or subscriptions, or
 * returns something only the model would read).
 */
export const TYPED_CONFIRM_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "bulk_update_work_items",
  "update_calendar_event",
  "share_calendar_event",
  "delete_calendar_event",
  "delete_meeting",
  "fetch_found_url",
  "delete_work_item",
  "delete_board",
  "delete_objective",
  "delete_saved_view",
  "share_saved_view",
]);

/** May this preview be answered with the buttons? Plugin tools never (their effects are not declared). */
export function isClickConfirmable(toolName: string, args: Record<string, unknown>): boolean {
  if (CLICK_CONFIRM_TOOLS.has(toolName)) return true;
  const named = CLICK_CONFIRM_IF_NAMED[toolName];
  if (named) {
    const v = args[named];
    return typeof v === "string" && v.length > 0;
  }
  return false;
}
