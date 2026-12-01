import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

// Admin view of an org's assistant routines (agent policy managers): who has
// which routine, its schedule and status, and the org switch. Never findings.

const params = z.object({ orgId: Uuid });

export const listOrgRoutines = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/routines/org",
  operationId: "listOrgRoutines",
  summary: "Every assistant routine in the organization (admins)",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: { 200: z.object({ enabled: z.boolean(), routines: z.array(z.object({}).passthrough()) }) },
  errors: [401, 403, 404],
});

export const updateOrgRoutines = defineRoute({
  method: "patch",
  path: "/orgs/{orgId}/routines/org",
  operationId: "updateOrgRoutines",
  summary: "Turn assistant routines on or off for the organization",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params, body: z.object({ enabled: z.boolean() }) },
  responses: { 200: z.object({ enabled: z.boolean() }) },
  errors: [400, 401, 403, 404],
});
