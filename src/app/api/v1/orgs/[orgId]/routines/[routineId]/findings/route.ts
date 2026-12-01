import { NextRequest } from "next/server";
import { success } from "@/lib/api-helpers";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { cqlErrorResponse, cqlGate } from "@/lib/query/route.server";
import { loadOwnRoutine, routineFindings } from "@/lib/routines/store.server";
import { getRoutineFindings } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; routineId: string }> };

/** The owner's latest findings, re-read as them. An admin gets a 404 like anyone else. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, routineId } = await params;
    const gate = await cqlGate(orgId, getRoutineFindings);
    if ("response" in gate) return gate.response;
    requirePermission(gate.ctx, Permission.CHAT_USE);
    requirePermission(gate.ctx, Permission.ITEM_READ);
    const routine = await loadOwnRoutine(gate.ctx, routineId);
    return success(await routineFindings(gate.ctx, routine));
  } catch (e) {
    return cqlErrorResponse(e);
  }
}
