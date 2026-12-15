import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";
import { CommitWorkItemBatchBody, WorkItemBatchCommitResult } from "@/lib/openapi/schemas/work-item-batch";

const params = z.object({ orgId: Uuid, projectId: Uuid, batchId: Uuid });

export const commitWorkItemBatch = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/projects/{projectId}/work-item-batches/{batchId}/commit",
  operationId: "commitWorkItemBatch",
  summary: "Create the items of a plan",
  description:
    "Creates every item of the plan in one step: all of them or none. Send the `revision` and `reviewHash` the "
    + "person reviewed. If the plan was saved since, or anything it shows changed (a warning, a starting status), "
    + "the answer is 409 and nothing is created; if it has errors, 422 with the findings in `issues`. A plan "
    + "already created answers 200 with its result and `alreadyCommitted: true`, so a retry is safe. "
    + "Browser session only: every API key is refused. Needs the create-items permission for every assignee.",
  tags: ["Work items"],
  stability: "internal",
  scopes: [],
  request: { params, body: CommitWorkItemBatchBody },
  responses: { 200: WorkItemBatchCommitResult },
  errors: [400, 401, 403, 404, 409, 422, 429],
});
