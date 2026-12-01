import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

// assistant routines: personal, report-only scheduled checks. Internal, and for
// browser sessions only: empty `scopes` refuses every API key.

const params = z.object({ orgId: Uuid });
const routine = z.object({}).passthrough();

export const listRoutines = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/routines",
  operationId: "listRoutines",
  summary: "List your assistant routines",
  description: "The caller's own routines with their latest run, the projects they can choose from, and the limits.",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: {
    200: z.object({
      enabled: z.boolean(),
      routines: z.array(routine),
      projects: z.array(z.object({ id: Uuid, key: z.string(), name: z.string() })),
      limits: z.object({ perUser: z.number() }),
    }),
  },
  errors: [401, 403, 404],
});

export const createRoutine = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/routines",
  operationId: "createRoutine",
  summary: "Create a assistant routine for yourself",
  description: "A duplicates or stale-items check on a schedule of at most once a day, in an IANA time zone.",
  tags: ["Assistant"],
  stability: "internal",
  scopes: [],
  request: {
    params,
    body: z.object({
      name: z.string(),
      check: z.enum(["DUPLICATES", "STALE"]),
      params: z.object({}).passthrough().optional(),
      projectIds: z.array(Uuid).optional(),
      cron: z.string(),
      timezone: z.string(),
      notifyWhenUnchanged: z.boolean().optional(),
    }),
  },
  responses: { 201: z.object({ routine }) },
  errors: [400, 401, 403, 404, 409],
});
