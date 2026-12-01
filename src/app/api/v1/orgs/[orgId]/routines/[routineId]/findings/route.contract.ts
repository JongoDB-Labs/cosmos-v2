import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

export const getRoutineFindings = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/routines/{routineId}/findings",
  operationId: "getRoutineFindings",
  summary: "The latest findings of one of your assistant routines",
  description: "Only the routine's owner. Items are re-read as the caller: anything they can no longer open, and dismissed pairs, are left out.",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid, routineId: Uuid }) },
  responses: {
    200: z.object({
      run: z.object({}).passthrough().nullable(),
      duplicates: z.array(z.object({}).passthrough()),
      stale: z.array(z.object({}).passthrough()),
    }),
  },
  errors: [401, 403, 404],
});
