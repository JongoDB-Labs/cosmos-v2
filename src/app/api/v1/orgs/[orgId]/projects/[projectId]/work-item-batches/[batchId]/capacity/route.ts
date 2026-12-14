import type { NextRequest } from "next/server";
import { handleApiError } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { BATCH_API_KEY_REFUSAL } from "@/lib/work-items/batch/access.server";
import { batchCapacity } from "@/lib/work-items/batch/capacity.server";
import { capacityRateLimit } from "@/lib/work-items/batch/http.server";
import { getWorkItemBatchCapacity } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; projectId: string; batchId: string }> };

/** The plan's effect on each sprint's capacity. Reads only; creates nothing. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getWorkItemBatchCapacity);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const limited = capacityRateLimit(request, ctx.userId);
    if (limited) return limited;
    const { params: p } = await parseRequest(getWorkItemBatchCapacity, request, params);
    await requireProjectVisible(ctx, p.projectId);
    return respond(getWorkItemBatchCapacity, 200, await batchCapacity(ctx, p));
  } catch (error) {
    return handleApiError(error, request);
  }
}
