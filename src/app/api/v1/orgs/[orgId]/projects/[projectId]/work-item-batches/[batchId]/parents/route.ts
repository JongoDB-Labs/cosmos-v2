import type { NextRequest } from "next/server";
import { handleApiError } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { BATCH_API_KEY_REFUSAL } from "@/lib/work-items/batch/access.server";
import { parentsRateLimit } from "@/lib/work-items/batch/http.server";
import { searchParents } from "@/lib/work-items/batch/parents.server";
import { searchWorkItemBatchParents } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; projectId: string; batchId: string }> };

/** Existing items of this project the caller can read, to plan rows under. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, searchWorkItemBatchParents);
    refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
    const limited = parentsRateLimit(request, ctx.userId);
    if (limited) return limited;
    const { params: p, query } = await parseRequest(searchWorkItemBatchParents, request, params);
    await requireProjectVisible(ctx, p.projectId);
    return respond(searchWorkItemBatchParents, 200, await searchParents(ctx, p, query.q ?? ""));
  } catch (error) {
    return handleApiError(error, request);
  }
}
