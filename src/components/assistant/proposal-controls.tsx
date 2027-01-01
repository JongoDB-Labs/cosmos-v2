"use client";

import { createContext, useContext } from "react";
import { Button } from "@/components/ui/button";
import {
  canAnswer,
  canConfirm,
  confirmationDetails,
  confirmationStateLabel,
  type ConfirmationViewDto,
  type ToolCallProposal,
} from "@/lib/assistant/tool-status";
import { unnamedReason } from "@/lib/assistant/unnamed-reason";

/** What the panel gives every proposal chip: each preview's state, and the two buttons' actions. */
export interface ProposalActions {
  views: Readonly<Record<string, ConfirmationViewDto>>;
  /** Proposals whose state couldn't be read: their chip asks for a typed reply. */
  loadFailed?: ReadonlySet<string>;
  onConfirm: (confirmationId: string, toolName: string) => void;
  onCancel: (confirmationId: string, toolName: string) => void;
  /** A message is being sent: the buttons wait. */
  disabled: boolean;
}

export const ProposalActionsContext = createContext<ProposalActions | null>(null);

const phrase = (name: string) => name.replace(/_/g, " ");

/**
 * The part of a proposal chip that answers it: what it will do, read from the
 * stored preview (never from the model's account), and the Confirm / Cancel
 * buttons while it waits. Plain text only: nothing in it is rendered as HTML
 * or Markdown.
 */
export function ProposalControls({ proposal, toolName }: { proposal: ToolCallProposal; toolName: string }) {
  const actions = useContext(ProposalActionsContext);
  if (!actions) return null;
  const view = actions.views[proposal.confirmationId];
  if (!proposal.clickable) {
    return (
      <span data-testid="proposal-controls" className="basis-full text-muted-foreground">
        Reply yes to confirm, or no to cancel.
      </span>
    );
  }
  if (!view) {
    return (
      <span data-testid="proposal-controls" className="basis-full text-muted-foreground">
        {actions.loadFailed?.has(proposal.confirmationId)
          ? "Couldn't load this proposal. Reply yes to confirm, or no to cancel."
          : "Loading…"}
      </span>
    );
  }
  const answerable = canAnswer(view);
  const { details, notes, email } = view.state === "gone" ? { details: [], notes: [], email: undefined } : confirmationDetails(view);
  return (
    <span data-testid="proposal-controls" data-state={view.state} className="basis-full flex flex-col gap-1 text-foreground">
      {details.length > 0 && (
        <span data-testid="proposal-details" className="flex flex-col text-muted-foreground [overflow-wrap:anywhere]">
          {details.map((d, i) =>
            d.long ? (
              <details key={i} open>
                <summary>{d.label}</summary>
                <span className="block whitespace-pre-wrap">{d.value}</span>
              </details>
            ) : (
              <span key={i} className={d.label === "Careful" ? "block font-medium text-foreground" : "block"}>
                {d.label}: {d.value}
              </span>
            ),
          )}
        </span>
      )}
      {email !== undefined && (
        <details open data-testid="proposal-email">
          <summary>This is the email as it will be sent</summary>
          <span className="block whitespace-pre-wrap break-words rounded border bg-muted/40 p-1.5 font-mono text-[11px]">{email}</span>
        </details>
      )}
      {notes.map((n, i) => (
        <span key={i} className="block text-muted-foreground">
          {n}
        </span>
      ))}
      {answerable && view.unnamed && (
        <span role="alert" className="block text-danger">
          {unnamedReason(toolName, "confirmed here")}
        </span>
      )}
      {answerable ? (
        <span className="flex gap-1.5">
          {canConfirm(view) && (
            <Button
              size="xs"
              disabled={actions.disabled}
              aria-label={`Confirm ${phrase(toolName)}`}
              onClick={() => actions.onConfirm(proposal.confirmationId, toolName)}
            >
              Confirm
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            disabled={actions.disabled}
            aria-label={`Cancel ${phrase(toolName)}`}
            onClick={() => actions.onCancel(proposal.confirmationId, toolName)}
          >
            Cancel
          </Button>
        </span>
      ) : (
        <span data-testid="proposal-state" className="font-medium">
          {confirmationStateLabel(view.state)}
        </span>
      )}
    </span>
  );
}
