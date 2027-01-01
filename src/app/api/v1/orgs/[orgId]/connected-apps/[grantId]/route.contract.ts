import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

export const disconnectApp = defineRoute({
  method: "delete",
  path: "/orgs/{orgId}/connected-apps/{grantId}",
  operationId: "disconnectApp",
  summary: "Disconnect an app",
  description: "Ends a connection at once. Your own, or anyone's with the security-manage permission. From a browser session.",
  tags: ["Connected apps"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid, grantId: Uuid }) },
  responses: { 204: null },
  errors: [400, 401, 403, 404],
});
