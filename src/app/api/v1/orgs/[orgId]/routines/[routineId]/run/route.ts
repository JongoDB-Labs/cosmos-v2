import { NextRequest } from "next/server";
import { success } from "@/lib/api-helpers";
import { ProblemError } from "@/lib/openapi/problem";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { cqlErrorResponse, cqlGate } from "@/lib/query/route.server";
import { loadOwnRoutine } from "@/lib/routines/store.server";
import { RunNowRefused, runNow } from "@/lib/routines/run.server";
import { runRoutineNow } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; routineId: string }> };

/**
 * Run now. The run uses the ROUTINE's context (its owner re-loaded, capped at
 * the saved mask, narrowed by agent policy and its projects), never this
 * request's session, so pressing the button can't reach more than the
 * schedule would.
 */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, routineId } = await params;
    const gate = await cqlGate(orgId, runRoutineNow);
    if ("response" in gate) return gate.response;
    requirePermission(gate.ctx, Permission.CHAT_USE);
    requirePermission(gate.ctx, Permission.ITEM_READ);
    const routine = await loadOwnRoutine(gate.ctx, routineId);
    try {
      return success({ run: await runNow(routine) });
    } catch (e) {
      if (e instanceof RunNowRefused) throw new ProblemError(e.status, e.status === 429 ? "rate_limited" : "conflict", e.message);
      throw e;
    }
  } catch (e) {
    return cqlErrorResponse(e);
  }
}
