import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";
import {
  SaveWorkItemBatchBody,
  WorkItemBatchDetail,
  WorkItemBatchSummary,
} from "@/lib/openapi/schemas/work-item-batch";

const params = z.object({ orgId: Uuid, projectId: Uuid, batchId: Uuid });

export const getWorkItemBatch = defineRoute({
  method: "get",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches/{batchId}",
  operationId: "getWorkItemBatch",
  summary: "Get a plan of work items",
  description:
    "One of the caller's plans: its rows, the server's findings and review hash, and the teams, people, sprints "
    + "and types the grid offers (sprints only with sprint access). Another person's plan is not found. "
    + "Browser session only: every API key is refused.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params },
  responses: { 200: WorkItemBatchDetail },
  errors: [401, 403, 404],
});

export const saveWorkItemBatch = defineRoute({
  method: "put",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches/{batchId}",
  operationId: "saveWorkItemBatch",
  summary: "Save a plan of work items",
  description:
    "Replaces the plan's rows (at most 250). Send the `revision` the page read: if the plan was saved since, "
    + "nothing changes and the answer is 409. A plan already created answers with its result. "
    + "Browser session only: every API key is refused.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params, body: SaveWorkItemBatchBody },
  responses: { 200: WorkItemBatchDetail },
  errors: [400, 401, 403, 404, 409, 429],
});

export const discardWorkItemBatch = defineRoute({
  method: "delete",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches/{batchId}",
  operationId: "discardWorkItemBatch",
  summary: "Discard a plan of work items",
  description:
    "Discards the plan. Send the `revision` the page read: if the plan was saved since, nothing changes and the "
    + "answer is 409. A plan already created stays created. Browser session only: every API key is refused.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params, query: z.object({ revision: z.coerce.number().int().min(0) }) },
  responses: { 200: WorkItemBatchSummary },
  errors: [400, 401, 403, 404, 409],
});
