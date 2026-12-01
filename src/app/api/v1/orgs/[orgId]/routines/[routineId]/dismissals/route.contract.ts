import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

export const dismissRoutinePair = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/routines/{routineId}/dismissals",
  operationId: "dismissRoutinePair",
  summary: "Mark a pair as not a duplicate",
  description: "Affects only this routine: the pair is never flagged by it again.",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params: z.object({ orgId: Uuid, routineId: Uuid }), body: z.object({ a: Uuid, b: Uuid }) },
  responses: { 204: null },
  errors: [400, 401, 403, 404],
});
