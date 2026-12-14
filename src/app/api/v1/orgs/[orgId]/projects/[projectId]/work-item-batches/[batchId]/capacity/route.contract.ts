import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";
import { WorkItemBatchCapacity } from "@/lib/openapi/schemas/work-item-batch";

const params = z.object({ orgId: Uuid, projectId: Uuid, batchId: Uuid });

export const getWorkItemBatchCapacity = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches/{batchId}/capacity",
  operationId: "getWorkItemBatchCapacity",
  summary: "Capacity impact of a plan of work items",
  description:
    "Per sprint the plan's rows name: the load already there, the load the plan adds, and the stored capacity, "
    + "per person and per team (people and teams only with project read access). Load counts only items the caller "
    + "can read, and never archived ones; without read access, it is unavailable. Needs sprint access. A plan that is no longer a draft answers 409. "
    + "Browser session only: every API key is refused.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: { 200: WorkItemBatchCapacity },
  errors: [401, 403, 404, 409, 429],
});
