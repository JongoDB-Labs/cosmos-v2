import type { NextRequest } from "next/server";
import { handleApiError } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { BATCH_API_KEY_REFUSAL } from "@/lib/work-items/batch/access.server";
import { createBatch, listBatches } from "@/lib/work-items/batch/drafts.server";
import { refuseLargeBody, saveRateLimit } from "@/lib/work-items/batch/http.server";
import { createWorkItemBatch, listWorkItemBatches } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; projectId: string }> };

/** The caller's open plans in this project. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, listWorkItemBatches);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const { params: p } = await parseRequest(listWorkItemBatches, request, params);
    await requireProjectVisible(ctx, p.projectId);
    return respond(listWorkItemBatches, 200, await listBatches(ctx, p.orgId, p.projectId));
  } catch (error) {
    return handleApiError(error, request);
  }
}

/** Start a plan, empty or with rows. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, createWorkItemBatch);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const limited = saveRateLimit(request, ctx.userId);
    if (limited) return limited;
    refuseLargeBody(request);
    const { params: p, body } = await parseRequest(createWorkItemBatch, request, params);
    await requireProjectVisible(ctx, p.projectId);
    const batch = await createBatch(ctx, { orgId: p.orgId, projectId: p.projectId }, body, "WIZARD");
    return respond(createWorkItemBatch, 201, batch);
  } catch (error) {
    return handleApiError(error, request);
  }
}
