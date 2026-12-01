import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

export const runRoutineNow = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/routines/{routineId}/run",
  operationId: "runRoutineNow",
  summary: "Run one of your assistant routines now",
  description: "Runs with the routine's own access (as on its schedule), at most once every five minutes. Sends no notification.",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid, routineId: Uuid }) },
  responses: { 200: z.object({ run: z.object({}).passthrough() }) },
  errors: [401, 403, 404, 409, 429],
});
