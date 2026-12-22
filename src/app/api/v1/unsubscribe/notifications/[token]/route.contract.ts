import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";

// Unsubscribe from notification email: the token in the link is the
// credential, no session. GET answers a confirmation page; only its POST acts.
// Both answer HTML.

const params = z.object({ token: z.string().max(200) });

export const confirmNotificationUnsubscribe = defineRoute({
  method: "get",
  path: "/unsubscribe/notifications/{token}",
  operationId: "confirmNotificationUnsubscribe",
  summary: "Ask to confirm unsubscribing from notification email",
  tags: ["Integrations"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: { 200: z.string() },
  errors: [404],
});

export const notificationUnsubscribe = defineRoute({
  method: "post",
  path: "/unsubscribe/notifications/{token}",
  operationId: "notificationUnsubscribe",
  summary: "Unsubscribe from notification email",
  tags: ["Integrations"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: { 200: z.string() },
  errors: [404],
});
