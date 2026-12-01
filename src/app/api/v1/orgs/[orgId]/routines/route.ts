import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { success, created, readJsonBody } from "@/lib/api-helpers";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { cqlErrorResponse, cqlGate } from "@/lib/query/route.server";
import { createRoutine, listOwnRoutines, orgRoutinesEnabled } from "@/lib/routines/store.server";
import { ROUTINE_LIMITS, routineInput } from "@/lib/routines/types";
import { createRoutine as createRoutineContract, listRoutines } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

/**
 * Cosmo routines (personal scheduled checks).
 * GET   your routines, with the projects you can pick from.
 * POST  create one for yourself.
 * Browser sessions with Cosmo (CHAT_USE) and ITEM_READ; behind the
 * query-language switch like every CQL surface.
 */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const gate = await cqlGate(orgId, listRoutines);
    if ("response" in gate) return gate.response;
    requirePermission(gate.ctx, Permission.CHAT_USE);
    requirePermission(gate.ctx, Permission.ITEM_READ);
    const readable = await getReadableProjectIds(gate.ctx);
    const projects = await prisma.project.findMany({
      where: { id: { in: readable }, orgId, archived: false },
      select: { id: true, key: true, name: true },
      orderBy: { name: "asc" },
    });
    return success({
      enabled: await orgRoutinesEnabled(orgId),
      routines: await listOwnRoutines(gate.ctx),
      projects,
      limits: { perUser: ROUTINE_LIMITS.perUser },
    });
  } catch (e) {
    return cqlErrorResponse(e);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const gate = await cqlGate(orgId, createRoutineContract);
    if ("response" in gate) return gate.response;
    requirePermission(gate.ctx, Permission.CHAT_USE);
    requirePermission(gate.ctx, Permission.ITEM_READ);
    const body = routineInput.parse(await readJsonBody(request, { orElse: {} }));
    return created({ routine: await createRoutine(gate.ctx, body) });
  } catch (e) {
    return cqlErrorResponse(e);
  }
}
