import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

const Settings = z.object({
  mcpServerEnabled: z.boolean(),
  mcpWritesEnabled: z.boolean(),
  mcpContentMode: z.enum(["FULL", "STRUCTURAL"]),
  oauthGrantMaxDays: z.number().int().min(1).max(365),
  clientAllowlistOnly: z.boolean(),
  /** client_ids, or hosts such as claude.ai. */
  allowedClients: z.array(z.string().trim().min(1).max(500)).max(100),
});

export const updateConnectedAppSettings = defineRoute({
  method: "put",
  path: "/orgs/{orgId}/connected-apps/settings",
  operationId: "updateConnectedAppSettings",
  summary: "Choose whether and how outside apps may connect",
  description:
    "Replaces the org's settings for connected apps (MCP). Takes effect on the next request every app makes. "
    + "Needs the security-manage permission, from a browser session. A GOV-class org can't turn it on.",
  tags: ["Connected apps"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid }), body: Settings },
  responses: { 200: Settings },
  errors: [400, 401, 403, 404],
});
