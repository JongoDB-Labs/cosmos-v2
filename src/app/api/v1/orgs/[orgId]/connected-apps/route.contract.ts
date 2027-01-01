import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

export const listConnectedApps = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/connected-apps",
  operationId: "listConnectedApps",
  summary: "List connected apps",
  description: "The apps you connected to this org. With the security-manage permission, everyone's. From a browser session.",
  tags: ["Connected apps"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid }) },
  responses: {
    200: z.array(z.object({
      id: Uuid,
      clientName: z.string(),
      clientHost: z.string().nullable(),
      userId: Uuid,
      userName: z.string(),
      scopes: z.array(z.string()),
      projectCount: z.number().int().describe("0 when it can use every project its person can"),
      createdAt: z.iso.datetime(),
      lastUsedAt: z.iso.datetime().nullable(),
      expiresAt: z.iso.datetime(),
    })),
  },
  errors: [400, 401, 403, 404],
});
