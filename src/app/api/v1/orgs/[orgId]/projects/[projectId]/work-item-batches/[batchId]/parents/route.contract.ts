import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";
import { WorkItemBatchParent } from "@/lib/openapi/schemas/work-item-batch";

const params = z.object({ orgId: Uuid, projectId: Uuid, batchId: Uuid });

export const searchWorkItemBatchParents = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches/{batchId}/parents",
  operationId: "searchWorkItemBatchParents",
  summary: "Find an existing item to plan under",
  description:
    "Items of this project the caller can read (never archived ones) whose ticket number or title matches `q`: "
    + "an exact ticket number first (`123`, `#123` or `KEY-123`), then title matches. At most 20. An empty `q` "
    + "finds nothing; more than 100 characters is a 400. Browser session only: every API key is refused.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params, query: z.object({ q: z.string().optional() }) },
  responses: { 200: z.array(WorkItemBatchParent) },
  errors: [400, 401, 403, 404, 429],
});
