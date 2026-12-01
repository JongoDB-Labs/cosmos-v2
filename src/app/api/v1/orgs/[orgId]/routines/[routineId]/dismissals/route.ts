import { NextRequest } from "next/server";
import { z } from "zod";
import { noContent, readJsonBody } from "@/lib/api-helpers";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { cqlErrorResponse, cqlGate } from "@/lib/query/route.server";
import { dismissPair, loadOwnRoutine } from "@/lib/routines/store.server";
import { dismissRoutinePair } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; routineId: string }> };

const body = z.strictObject({ a: z.string().uuid(), b: z.string().uuid() });

/** "Not a duplicate", for this routine only. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, routineId } = await params;
    const gate = await cqlGate(orgId, dismissRoutinePair);
    if ("response" in gate) return gate.response;
    requirePermission(gate.ctx, Permission.CHAT_USE);
    requirePermission(gate.ctx, Permission.ITEM_READ);
    const routine = await loadOwnRoutine(gate.ctx, routineId);
    const { a, b } = body.parse(await readJsonBody(request, { orElse: {} }));
    await dismissPair(gate.ctx, routine, a, b);
    return noContent();
  } catch (e) {
    return cqlErrorResponse(e);
  }
}
