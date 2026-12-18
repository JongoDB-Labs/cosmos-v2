import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

const params = z.object({ orgId: Uuid, projectId: Uuid });

const Percent = z.number().int().min(0).max(100).nullable();

/**
 * Cross-project allocation for every current member of this project
 * (USMCPO-59). Other projects appear by name only when the caller may read
 * them and their staffing; the rest are one "other" number.
 */
export const getStaffingAllocation = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/projects/{projectId}/staffing/allocation",
  operationId: "getStaffingAllocation",
  summary: "Cross-project allocation totals for this project's members",
  description:
    "Each current member's allocation % summed across the org's active projects, with the split the caller may see and their team %s in this project. Browser sessions only.",
  tags: ["Projects"],
  stability: "internal",
  // Session only: an empty list refuses every API key (org-context.ts).
  scopes: [],
  request: { params },
  responses: {
    200: z.array(
      z.object({
        orgMemberId: Uuid,
        projectMemberId: Uuid,
        total: z.number().int().min(0),
        anySet: z.boolean(),
        projects: z.array(
          z.object({
            projectId: Uuid,
            name: z.string(),
            key: z.string(),
            percent: Percent,
            isThisProject: z.boolean(),
          }),
        ),
        other: z.number().int().min(0),
        teams: z.array(z.object({ teamId: Uuid, name: z.string(), percent: Percent })),
        teamSum: z.number().int().min(0),
      }),
    ),
  },
  errors: [400, 401, 403, 404],
});
