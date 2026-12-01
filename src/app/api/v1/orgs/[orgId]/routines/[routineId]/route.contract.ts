import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

// One assistant routine. Its owner changes it; an admin (agent policy) may only
// pause, resume what an admin paused, or delete it. Browser sessions only.

const params = z.object({ orgId: Uuid, routineId: Uuid });

export const updateRoutine = defineRoute({
  method: "patch",
  path: "/orgs/{orgId}/routines/{routineId}",
  operationId: "updateRoutine",
  summary: "Change, pause or resume a assistant routine",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: {
    params,
    body: z.object({
      name: z.string().optional(),
      params: z.object({}).passthrough().optional(),
      projectIds: z.array(Uuid).optional(),
      cron: z.string().optional(),
      timezone: z.string().optional(),
      notifyWhenUnchanged: z.boolean().optional(),
      paused: z.boolean().optional(),
    }),
  },
  responses: { 200: z.object({ routine: z.object({}).passthrough() }) },
  errors: [400, 401, 403, 404, 409],
});

export const deleteRoutine = defineRoute({
  method: "delete",
  path: "/orgs/{orgId}/routines/{routineId}",
  operationId: "deleteRoutine",
  summary: "Delete a assistant routine",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: { 204: null },
  errors: [401, 403, 404],
});
