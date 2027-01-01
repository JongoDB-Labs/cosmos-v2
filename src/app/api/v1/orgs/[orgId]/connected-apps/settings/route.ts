import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getIpAddress, handleApiError } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { API_ACCESS_DEFAULTS, API_ACCESS_SELECT } from "@/lib/auth/oauth/settings.server";
import { orgContext } from "@/lib/openapi/org-context";
import { ProblemError } from "@/lib/openapi/problem";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { updateConnectedAppSettings } from "./route.contract";

export async function PUT(request: NextRequest, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const { org, ctx } = await orgContext((await params).orgId, updateConnectedAppSettings);
    refuseApiKey(ctx, "An API key can't change which apps may connect. Sign in to change it.");
    requirePermission(ctx, Permission.SECURITY_MANAGE);
    const { body } = await parseRequest(updateConnectedAppSettings, request, params);
    if (body.mcpServerEnabled && org.tenantClass === "GOV") {
      throw new ProblemError(403, "forbidden", "A GOV-class organization can't connect outside apps.");
    }
    const after = { ...body, allowedClients: [...new Set(body.allowedClients)] };
    const saved = await prisma.$transaction(async (tx) => {
      const before = await tx.orgApiAccessSettings.findUnique({ where: { orgId: org.id }, select: API_ACCESS_SELECT });
      const row = await tx.orgApiAccessSettings.upsert({
        where: { orgId: org.id }, create: { orgId: org.id, ...after }, update: after, select: { id: true, ...API_ACCESS_SELECT },
      });
      await logAudit({
        orgId: org.id, userId: ctx.userId, action: "mcp.settings.updated", entity: "org_api_access_settings", entityId: row.id,
        metadata: { before: { ...(before ?? API_ACCESS_DEFAULTS) }, after }, ipAddress: getIpAddress(request),
      }, tx);
      return { ...after };
    });
    return respond(updateConnectedAppSettings, 200, saved);
  } catch (e) {
    return handleApiError(e, request);
  }
}
