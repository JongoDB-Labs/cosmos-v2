import { NextRequest } from "next/server";
import { z } from "zod";
import { success, handleApiError, readJsonBody } from "@/lib/api-helpers";
import { orgContext } from "@/lib/openapi/org-context";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { listOrgRoutines, orgRoutinesEnabled, setOrgRoutinesEnabled } from "@/lib/routines/store.server";
import { listOrgRoutines as listOrgRoutinesContract, updateOrgRoutines } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

/**
 * The admin view (AGENT_POLICY_MANAGE, like the rest of Cosmo's governance):
 * every routine's owner, name, check, schedule and status, never its findings;
 * and the org switch.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const { org, ctx } = await orgContext(orgId, listOrgRoutinesContract);
    requirePermission(ctx, Permission.AGENT_POLICY_MANAGE);
    return success({ enabled: await orgRoutinesEnabled(org.id), routines: await listOrgRoutines(org.id) });
  } catch (e) {
    return handleApiError(e, request);
  }
}

const patchBody = z.strictObject({ enabled: z.boolean() });

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const { ctx } = await orgContext(orgId, updateOrgRoutines);
    requirePermission(ctx, Permission.AGENT_POLICY_MANAGE);
    const { enabled } = patchBody.parse(await readJsonBody(request, { orElse: {} }));
    await setOrgRoutinesEnabled(ctx, enabled);
    return success({ enabled });
  } catch (e) {
    return handleApiError(e, request);
  }
}
