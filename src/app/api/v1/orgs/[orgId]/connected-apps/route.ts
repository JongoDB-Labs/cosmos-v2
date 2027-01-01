import { NextRequest } from "next/server";
import { handleApiError } from "@/lib/api-helpers";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { listGrantsFor } from "@/lib/auth/oauth/manage.server";
import { orgContext } from "@/lib/openapi/org-context";
import { respond } from "@/lib/openapi/respond";
import { listConnectedApps } from "./route.contract";

export async function GET(request: NextRequest, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const { ctx } = await orgContext((await params).orgId, listConnectedApps);
    refuseApiKey(ctx, "An API key can't list connected apps. Sign in to see them.");
    return respond(listConnectedApps, 200, await listGrantsFor(ctx));
  } catch (e) {
    return handleApiError(e, request);
  }
}
