import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

// The state of the assistant's previews in one conversation, for the chip's
// Confirm / Cancel buttons. The conversation's owner, from a browser session.

export const listAssistantConfirmations = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/assistant/conversations/{conversationId}/confirmations",
  operationId: "listAssistantConfirmations",
  summary: "Read the state of the assistant's proposed actions",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: {
    params: z.object({ orgId: Uuid, conversationId: Uuid }),
    query: z.object({ ids: z.string().describe("Comma-separated preview ids, at most 50") }),
  },
  responses: {
    200: z.array(
      z.object({
        id: Uuid,
        state: z.enum(["pending", "approved", "confirmed", "cancelled", "refused", "expired", "gone"]),
        clickable: z.boolean().optional(),
        toolName: z.string().optional(),
        args: z.record(z.string(), z.unknown()).optional(),
        targets: z.array(z.object({
          id: z.string(), label: z.string().nullable(),
          person: z.object({ email: z.string().nullable(), sameName: z.boolean(), mixedAlphabets: z.boolean() }).optional(),
          key: z.string().optional(),
          project: z.union([z.object({ name: z.string(), key: z.string() }), z.literal("none")]).nullable().optional(),
        })).optional(),
        expiresAt: z.string().optional(),
        emailText: z.string().optional(),
        newThread: z.boolean().optional(),
        currentRole: z.string().nullable().optional(),
        unnamed: z.boolean().optional(),
      }),
    ),
  },
  errors: [400, 401, 403, 404],
});
