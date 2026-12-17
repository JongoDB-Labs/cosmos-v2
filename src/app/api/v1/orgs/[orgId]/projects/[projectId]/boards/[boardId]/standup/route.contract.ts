import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { IsoDateTime, Uuid } from "@/lib/openapi/schemas/common";

const params = z.object({ orgId: Uuid, projectId: Uuid, boardId: Uuid });

/** What kind of field changed since `since`. Never the old or new value. */
const ChangeKind = z.enum(["status", "assignee", "sprint"]);

/**
 * Team layout stand-up (USMCPO-58 1d). Kinds, flags and counts only, for the
 * items the caller already reads on this sprint board: no titles, values,
 * user ids, comment text or other items' details.
 */
export const getBoardStandup = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/projects/{projectId}/boards/{boardId}/standup",
  operationId: "getBoardStandup",
  summary: "Stand-up summary for items on a sprint board",
  description:
    "Change kinds, flags and counts since a time in the last 7 days, for the given work items, for a Team-layout project's sprint board. Browser sessions only. Read-only.",
  tags: ["Boards"],
  stability: "internal",
  // Session only: an empty list refuses every API key (org-context.ts).
  scopes: [],
  request: {
    params,
    body: z.object({ since: IsoDateTime, ids: z.array(Uuid).min(1).max(500) }).strict(),
  },
  responses: {
    200: z.object({
      since: IsoDateTime,
      commentsCounted: z.boolean(),
      items: z.array(
        z.object({
          id: Uuid,
          changes: z.array(ChangeKind),
          inProgress: z.boolean(),
          movedToDone: z.boolean(),
          newComments: z.number().int().min(0).nullable(),
          blocked: z.boolean(),
        }),
      ),
    }),
  },
  errors: [400, 401, 403, 404, 429],
});
