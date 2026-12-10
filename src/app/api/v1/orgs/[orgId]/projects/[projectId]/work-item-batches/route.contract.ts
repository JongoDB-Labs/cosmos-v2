import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";
import {
  CreateWorkItemBatchBody,
  WorkItemBatchDetail,
  WorkItemBatchSummary,
} from "@/lib/openapi/schemas/work-item-batch";

const params = z.object({ orgId: Uuid, projectId: Uuid });

export const listWorkItemBatches = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches",
  operationId: "listWorkItemBatches",
  summary: "List your open plans of work items",
  description:
    "The caller's own draft plans in this project, newest first. A plan is many work items drafted and checked "
    + "before any is created. Browser session only: every API key is refused. Needs the create-items permission.",
  tags: ["Work items"],
  stability: "internal",
  // No scope: every API key is refused at the gate.
  scopes: [],
  request: { params },
  responses: { 200: z.array(WorkItemBatchSummary) },
  errors: [401, 403, 404],
});

export const createWorkItemBatch = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches",
  operationId: "createWorkItemBatch",
  summary: "Start a plan of work items",
  description:
    "Creates a draft plan, empty or with rows (at most 250). Unfinished rows are kept; the answer's `findings` "
    + "say what must be fixed before the plan can be created. At most 20 open plans per person per project. "
    + "Browser session only: every API key is refused. Needs the create-items permission.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params, body: CreateWorkItemBatchBody },
  responses: { 201: WorkItemBatchDetail },
  errors: [400, 401, 403, 404, 409, 429],
});
