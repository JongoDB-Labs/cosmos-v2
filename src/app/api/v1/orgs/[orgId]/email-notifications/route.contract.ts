import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

const Setup = z.object({
  enabled: z.boolean().describe("Email notifications are on for the org."),
  senderConfigured: z.boolean().describe("The org's own email sender is set up (Settings > Organization). Never the instance's."),
  from: z.string().nullable().describe("The org sender's From address, when set up. Never the key."),
  linkOrigin: z.string().nullable().describe("Where email links point: COSMOS_PUBLIC_URL, else the address the switch was turned on from."),
  queued: z.number().int(),
  lastSentAt: z.string().nullable(),
  lastErrorAt: z.string().nullable(),
  lastErrorCode: z.string().nullable().describe("A fixed code, never the provider's message."),
  heldUntil: z.string().nullable().describe("Sending is paused until then (the sender refused, rate-limited or timed out)."),
});

export const getEmailNotificationsSetup = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/email-notifications",
  operationId: "getEmailNotificationsSetup",
  summary: "Email notifications setup",
  description:
    "For admins (INTEGRATION_MANAGE): whether notification email is on for the org, whether the org's own sender is set up, " +
    "and delivery health. Never a key. Never available to API keys (403).",
  tags: ["Integrations"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid }) },
  responses: { 200: Setup },
  errors: [401, 403, 404],
});

export const updateEmailNotificationsSetup = defineRoute({
  method: "put",
  path: "/orgs/{orgId}/email-notifications",
  operationId: "updateEmailNotificationsSetup",
  summary: "Turn email notifications on or off",
  description:
    "For admins (INTEGRATION_MANAGE). Turning on needs the org's own email sender (409 without it). Turning off deletes the " +
    "emails still waiting. Members still choose for themselves; everyone starts opted out. Never available to API keys (403).",
  tags: ["Integrations"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid }), body: z.strictObject({ enabled: z.boolean() }) },
  responses: { 200: Setup },
  errors: [400, 401, 403, 404, 409],
});
