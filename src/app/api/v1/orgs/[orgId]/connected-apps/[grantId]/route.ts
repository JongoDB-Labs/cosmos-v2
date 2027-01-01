import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getIpAddress, handleApiError, noContent } from "@/lib/api-helpers";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { revokeGrant } from "@/lib/auth/oauth/grants.server";
import { visibleGrants } from "@/lib/auth/oauth/manage.server";
import { orgContext } from "@/lib/openapi/org-context";
import { ProblemError } from "@/lib/openapi/problem";
import { parseRequest } from "@/lib/openapi/respond";
import { disconnectApp } from "./route.contract";

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ orgId: string; grantId: string }> }) {
  try {
    const { ctx } = await orgContext((await params).orgId, disconnectApp);
    refuseApiKey(ctx, "An API key can't disconnect apps. Sign in to do it.");
    const { params: p } = await parseRequest(disconnectApp, request, params);
    // Someone else's answers like one that doesn't exist, unless the caller may see it.
    const grant = await prisma.oAuthGrant.findFirst({
      where: { id: p.grantId, ...visibleGrants(ctx) }, select: { id: true, orgId: true, userId: true },
    });
    if (!grant) throw new ProblemError(404, "not_found", "That app isn't connected.");
    await revokeGrant(grant, { reason: "disconnected", actorUserId: ctx.userId, ipAddress: getIpAddress(request) });
    return noContent();
  } catch (e) {
    return handleApiError(e, request);
  }
}
