import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

const params = z.object({ orgId: Uuid, projectId: Uuid });

/**
 * The Members "Add" row's warning (USMCPO-59): one person's allocation total
 * across the org's active projects, before they are added. One number and
 * whether anything is set; no project names and no split.
 */
export const getAllocationPreview = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/projects/{projectId}/members/allocation-preview",
  operationId: "getAllocationPreview",
  summary: "Allocation total for a person about to be added",
  description:
    "A person's allocation % summed across the org's active projects, for someone not yet on this project. Total only. For people who may add members. Browser sessions only.",
  tags: ["Projects"],
  stability: "internal",
  // Session only: an empty list refuses every API key (org-context.ts).
  scopes: [],
  request: {
    params,
    query: z.object({ orgMemberId: Uuid.describe("The org member about to be added.") }),
  },
  responses: {
    200: z.object({ total: z.number().int().min(0), anySet: z.boolean() }),
  },
  errors: [400, 401, 403, 404, 409],
});
