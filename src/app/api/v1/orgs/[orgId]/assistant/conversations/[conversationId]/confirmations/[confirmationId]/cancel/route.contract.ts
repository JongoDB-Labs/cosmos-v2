import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

// The chip's Cancel button on one of the assistant's proposed actions. The
// conversation's owner, from a browser session.

export const cancelAssistantConfirmation = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/assistant/conversations/{conversationId}/confirmations/{confirmationId}/cancel",
  operationId: "cancelAssistantConfirmation",
  summary: "Cancel a proposed action",
  description:
    "Closes the preview so it can't be confirmed, by a button or a reply, and records the decision in the " +
    "conversation. 404 for a preview that isn't the caller's; 409 once it was answered or expired.",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: {
    params: z.object({ orgId: Uuid, conversationId: Uuid, confirmationId: Uuid }),
  },
  responses: {
    200: z.object({ state: z.literal("cancelled"), messageId: Uuid, content: z.string() }),
  },
  errors: [401, 403, 404, 409, 429],
});
