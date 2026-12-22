import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

const NotifyType = z.enum(["assigned", "mentioned"]);

const MyEmailNotifications = z.object({
  available: z.boolean().describe("The org has notification email on and its own sender set up."),
  email: z.string().describe("The member's account email: where notification email goes."),
  eligible: z.boolean().describe("That address can receive notification email (not a placeholder)."),
  notifyTypes: z.array(NotifyType).describe("Which notifications are emailed. Empty = opted out."),
  addressChanged: z.boolean().describe("The member opted in with an address their account no longer has: nothing is sent until they turn it on again."),
});

export const getMyEmailNotifications = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/email-notifications/me",
  operationId: "getMyEmailNotifications",
  summary: "My email notifications",
  description: "Which of the signed-in member's notifications are emailed to them in this org." +
    " Needs NOTIFICATION_READ; never available to API keys (403).",
  tags: ["Integrations"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid }) },
  responses: { 200: MyEmailNotifications },
  errors: [401, 403, 404],
});

export const updateMyEmailNotifications = defineRoute({
  method: "put",
  path: "/orgs/{orgId}/email-notifications/me",
  operationId: "updateMyEmailNotifications",
  summary: "Turn one email notification on or off",
  description:
    "One type per call. Turning off always works. Turning on needs the feature available and `email` to be the address the " +
    "member was shown (409 otherwise); the first type turned on pins that address. Needs NOTIFICATION_READ; never available to API keys (403).",
  tags: ["Integrations"],
  stability: "internal",
  scopes: [],
  request: {
    params: z.object({ orgId: Uuid }),
    body: z.strictObject({ type: NotifyType, on: z.boolean(), email: z.string().max(320) }),
  },
  responses: { 200: MyEmailNotifications },
  errors: [400, 401, 403, 404, 409],
});
