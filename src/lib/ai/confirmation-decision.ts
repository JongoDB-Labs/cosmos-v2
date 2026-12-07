/**
 * Words for the chip's Confirm / Cancel buttons, shared by the routes and the
 * panel. Pure.
 */

/** `delete_board` -> "delete board". */
export const toolPhrase = (name: string) => name.replace(/_/g, " ");

/** The message a button writes into the conversation. */
export function decisionReceipt(decision: "confirm" | "cancel", toolName: string): string {
  return `${decision === "confirm" ? "Confirmed" : "Cancelled"}: ${toolPhrase(toolName)}`;
}

/** Why a button's request was turned down, per the preview's state. */
export function decisionConflict(state: string): string {
  switch (state) {
    case "confirmed":
      return "This proposal was already confirmed.";
    case "approved":
      return "This proposal is already being confirmed.";
    case "cancelled":
      return "This proposal was cancelled.";
    case "refused":
      return "This proposal was not carried out. Ask again for a fresh one.";
    case "expired":
      return "This proposal expired. Ask again.";
    case "not_clickable":
      return "This proposal can only be confirmed by replying in the chat.";
    default:
      return "This proposal can't be answered now.";
  }
}
