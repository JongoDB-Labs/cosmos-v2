import type { ToolDefinition } from "./tools";
import { internalFailureRefusal } from "./egress/refusal";

/**
 * Item-creating tools and the per-run cap on them.
 *
 * In one agent run, at most `ITEM_CREATE_CAP` calls of an item-creating tool
 * may create an item; once that many have counted, every further call of one is
 * refused before it runs. A call counts when it may have created an item
 * (`usesSlot`): a call refused by a gate or by the executor's own checks made
 * nothing, so it keeps its slot.
 *
 * `ITEM_CREATING_TOOLS` is the list `item-creating.arch.test.ts` compares with:
 * every `dispatchTool` case that reaches a `create…` writer of
 * `work-items/write.server.ts` must be on it and tagged `createsWorkItems`.
 */
export const ITEM_CREATING_TOOLS = ["create_work_item", "promote_ceremony_action"] as const;

/** `ITEM_CREATING_TOOLS` as a `string` lookup (dispatch is by name). */
export const ITEM_CREATING_NAMES: ReadonlySet<string> = new Set(ITEM_CREATING_TOOLS);

export const ITEM_CREATE_CAP = 3;

export function isItemCreating(t: ToolDefinition): boolean {
  return t.createsWorkItems === true;
}

/** A refusal or failure (`{ error }`), as the chat chip reads it. */
export function isRefusal(result: unknown): boolean {
  return result !== null && typeof result === "object" && !Array.isArray(result) && typeof (result as { error?: unknown }).error === "string";
}

/** The executor threw (`executeTool` folds a throw into this). It may have thrown after its item was committed. */
export function isInternalFailure(name: string, result: unknown): boolean {
  return isRefusal(result) && (result as { error: string }).error === internalFailureRefusal(name);
}

/**
 * Whether a call of an item-creating tool may have created an item: it was not
 * refused and did not report `created: false` (an already-promoted action), or
 * the executor threw (possibly after commit; counted so a retry can't pass the cap).
 */
export function usesSlot(name: string, result: unknown): boolean {
  if (isInternalFailure(name, result)) return true;
  if (isRefusal(result)) return false;
  const created = result !== null && typeof result === "object" ? (result as { created?: unknown }).created : undefined;
  return created !== false;
}

const LIMIT = `Limit reached: at most ${ITEM_CREATE_CAP} items can be created one at a time in one reply.`;

/** The answer to an item-creating call once the cap is reached. Names no row data. */
export function capRefusal(name: string): { error: string } {
  if (name === "create_work_item") {
    return {
      error: `${LIMIT} Nothing was created. If draft_work_item_batch is in your tools, put the remaining items in one draft for the user to review. Otherwise list them for the user to create.`,
    };
  }
  if (name === "promote_ceremony_action") {
    return { error: `${LIMIT} Nothing was promoted. Tell the user which action items are still to promote.` };
  }
  return { error: `${LIMIT} Nothing was done.` };
}
