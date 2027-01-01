import type { ChangeRequestStatus, ControlStatus, DeliverableStatus, RiskStatus } from "@prisma/client";
import type { ToolContext } from "./_ctx";

/**
 * A status that is a person's judgement on the record (a change approved, a
 * deliverable accepted, a control assessed) is not an outside app's to set.
 * Scope and role would allow it, since the app acts as someone who could; but
 * what others read there is that a person decided, and with an app nobody did.
 * Progress is not that: moving a ticket to Done, or a milestone to Completed,
 * says what happened.
 *
 * `judged` can't be set by an app. `settled` closes the whole record to it: what
 * was approved is the words as they were. lib/mcp/__tests__/sign-off.db.test.ts
 * lists every write tool with which of the two it is, and why.
 */
const SIGN_OFFS = {
  change_request: { judged: ["APPROVED", "REJECTED", "IMPLEMENTED"], settled: ["APPROVED", "REJECTED", "IMPLEMENTED"] } satisfies Rule<ChangeRequestStatus>,
  // Sent back for revision is the customer's answer too, but the work goes on.
  deliverable: {
    judged: ["ACCEPTED", "ACCEPTED_WITH_COMMENTS", "REJECTED", "REVISION_REQUIRED"], settled: ["ACCEPTED", "ACCEPTED_WITH_COMMENTS", "REJECTED"],
  } satisfies Rule<DeliverableStatus>,
  // Closing a risk accepts what is left of it. A mitigated one is still watched.
  risk: { judged: ["MITIGATED", "CLOSED"], settled: ["CLOSED"] } satisfies Rule<RiskStatus>,
  // Any status of a control is an assessment of it, and is recorded with the assessor's name.
  compliance_control: {
    judged: ["NOT_ASSESSED", "IN_PROGRESS", "IMPLEMENTED", "PARTIALLY_IMPLEMENTED", "NOT_APPLICABLE", "FAILED"], settled: [],
  } satisfies Rule<ControlStatus>,
};
type Rule<S extends string> = { judged: readonly S[]; settled: readonly S[] };

/** The refusal when an outside app would sign something off, or change what was; null when it may go on. */
export function signOffRefusal(ctx: ToolContext, kind: keyof typeof SIGN_OFFS, change: { from?: string; to?: string }): { error: string } | null {
  if (!ctx.insideCosmosOnly) return null;
  const { judged, settled }: Rule<string> = SIGN_OFFS[kind];
  const { from, to } = change;
  if ((from !== undefined && settled.includes(from)) || (to !== undefined && to !== from && judged.includes(to))) {
    return { error: "This records a person's decision or sign-off, so it is done in Cosmos by a person. Nothing was changed." };
  }
  return null;
}
