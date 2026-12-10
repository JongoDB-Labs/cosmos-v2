import type { NextRequest } from "next/server";
import { handleApiError } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { BATCH_API_KEY_REFUSAL } from "@/lib/work-items/batch/access.server";
import { discardBatch, getBatch, saveBatch } from "@/lib/work-items/batch/drafts.server";
import { refuseLargeBody, saveRateLimit } from "@/lib/work-items/batch/http.server";
import { discardWorkItemBatch, getWorkItemBatch, saveWorkItemBatch } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; projectId: string; batchId: string }> };

/** One of the caller's plans, with the server's findings and review hash. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getWorkItemBatch);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const { params: p } = await parseRequest(getWorkItemBatch, request, params);
    await requireProjectVisible(ctx, p.projectId);
    return respond(getWorkItemBatch, 200, await getBatch(ctx, p));
  } catch (error) {
    return handleApiError(error, request);
  }
}

/** Save the plan's rows, if nobody saved it since the page read it. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, saveWorkItemBatch);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const limited = saveRateLimit(request, ctx.userId);
    if (limited) return limited;
    refuseLargeBody(request);
    const { params: p, body } = await parseRequest(saveWorkItemBatch, request, params);
    await requireProjectVisible(ctx, p.projectId);
    return respond(saveWorkItemBatch, 200, await saveBatch(ctx, p, body));
  } catch (error) {
    return handleApiError(error, request);
  }
}

/** Discard the plan, if nobody saved it since the page read it. */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, discardWorkItemBatch);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const { params: p, query } = await parseRequest(discardWorkItemBatch, request, params);
    await requireProjectVisible(ctx, p.projectId);
    return respond(discardWorkItemBatch, 200, await discardBatch(ctx, p, query.revision));
  } catch (error) {
    return handleApiError(error, request);
  }
}
