import { NextRequest } from "next/server";
import { getPublicOrigin } from "@/lib/auth/public-url";
import { getIpAddress, handleApiError, success } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { orgContext } from "@/lib/openapi/org-context";
import { ProblemError } from "@/lib/openapi/problem";
import { parseRequest } from "@/lib/openapi/respond";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { EmailNotifyConflict, emailNotifySetup, setEmailNotifySwitch } from "@/lib/integrations/email-notify/settings.server";
import { getEmailNotificationsSetup, updateEmailNotificationsSetup } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

/**
 * For admins: the org's email-notifications switch and its delivery health.
 * Email goes only through the org's own sender (an owner sets it up in
 * Settings > Organization), and only to members who turn it on themselves.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getEmailNotificationsSetup);
    requirePermission(ctx, Permission.INTEGRATION_MANAGE);
    return success(await emailNotifySetup(ctx.orgId));
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const raw = await params;
    const { ctx } = await orgContext(raw.orgId, updateEmailNotificationsSetup);
    requirePermission(ctx, Permission.INTEGRATION_MANAGE);
    const { body } = await parseRequest(updateEmailNotificationsSetup, request, raw);
    let changed: boolean;
    try {
      changed = await setEmailNotifySwitch({ orgId: ctx.orgId, enabled: body.enabled, actorUserId: ctx.userId, origin: getPublicOrigin(request) });
    } catch (e) {
      if (e instanceof EmailNotifyConflict) throw new ProblemError(409, "conflict", e.message);
      throw e;
    }
    if (changed) {
      await logAudit({
        orgId: ctx.orgId, userId: ctx.userId, action: body.enabled ? "email_notifications.enabled" : "email_notifications.disabled",
        entity: "organization", entityId: ctx.orgId, ipAddress: getIpAddress(request),
      });
    }
    return success(await emailNotifySetup(ctx.orgId));
  } catch (error) {
    return handleApiError(error, request);
  }
}
