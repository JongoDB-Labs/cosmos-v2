import { NextRequest } from "next/server";
import { CosmoRoutinePausedBy } from "@prisma/client";
import { success, noContent, handleApiError, readJsonBody } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { ProblemError } from "@/lib/openapi/problem";
import { requirePermission } from "@/lib/rbac/check";
import { Permission, hasPermission } from "@/lib/rbac/permissions";
import { adminSetPaused, deleteRoutine, loadOrgRoutine, updateOwnRoutine } from "@/lib/routines/store.server";
import { routinePatch } from "@/lib/routines/types";
import { deleteRoutine as deleteRoutineContract, updateRoutine } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; routineId: string }> };

/**
 * Who may act on a routine: its owner (holding Cosmo and ITEM_READ), or an
 * agent-policy admin, who may only pause, resume what an admin paused, or
 * delete. Anyone else is told it doesn't exist.
 */
async function actor(orgId: string, routineId: string, contract: typeof updateRoutine | typeof deleteRoutineContract) {
  const { org, ctx } = await orgContext(orgId, contract);
  const routine = await loadOrgRoutine(org.id, routineId);
  if (routine.ownerId === ctx.userId) {
    requirePermission(ctx, Permission.CHAT_USE);
    requirePermission(ctx, Permission.ITEM_READ);
    return { ctx, routine, as: "owner" as const };
  }
  if (!hasPermission(ctx.permissions, Permission.AGENT_POLICY_MANAGE)) throw new ProblemError(404, "not_found", "Routine not found");
  requirePermission(ctx, Permission.AGENT_POLICY_MANAGE);
  return { ctx, routine, as: "admin" as const };
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, routineId } = await params;
    const { ctx, routine, as } = await actor(orgId, routineId, updateRoutine);
    const patch = routinePatch.parse(await readJsonBody(request, { orElse: {} }));
    if (as === "admin") {
      const keys = Object.keys(patch);
      if (keys.length !== 1 || patch.paused === undefined) {
        throw new ProblemError(403, "forbidden", "An admin can only pause, resume or delete someone else's routine.");
      }
      await adminSetPaused(ctx, routine, patch.paused);
      return success({ routine: { id: routine.id, paused: patch.paused } });
    }
    return success({ routine: await updateOwnRoutine(ctx, routine, patch) });
  } catch (e) {
    return handleApiError(e, request);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, routineId } = await params;
    const { ctx, routine, as } = await actor(orgId, routineId, deleteRoutineContract);
    await deleteRoutine(ctx, routine, as === "admin" ? CosmoRoutinePausedBy.ADMIN : CosmoRoutinePausedBy.OWNER);
    return noContent();
  } catch (e) {
    return handleApiError(e, request);
  }
}
