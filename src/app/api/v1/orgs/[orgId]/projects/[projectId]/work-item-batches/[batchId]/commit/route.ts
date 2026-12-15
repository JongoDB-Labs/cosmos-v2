import type { NextRequest } from "next/server";
import { handleApiError } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { BATCH_API_KEY_REFUSAL } from "@/lib/work-items/batch/access.server";
import { commitBatch } from "@/lib/work-items/batch/commit.server";
import { commitRateLimit, refuseLargeBody } from "@/lib/work-items/batch/http.server";
import { commitWorkItemBatch } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; projectId: string; batchId: string }> };

/** Create every item of the plan the person reviewed, all or none. Safe to send twice. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, commitWorkItemBatch);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const limited = commitRateLimit(request, ctx.userId);
    if (limited) return limited;
    refuseLargeBody(request);
    const { params: p, body } = await parseRequest(commitWorkItemBatch, request, params);
    await requireProjectVisible(ctx, p.projectId);
    const outcome = await commitBatch(ctx, p, { revision: body.revision, reviewHash: body.reviewHash });
    return respond(commitWorkItemBatch, 200, outcome);
  } catch (error) {
    return handleApiError(error, request);
  }
}
