import { NextRequest } from "next/server";
import { getIpAddress, handleApiError, success } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { orgContext } from "@/lib/openapi/org-context";
import { ProblemError } from "@/lib/openapi/problem";
import { parseRequest } from "@/lib/openapi/respond";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import {
  EmailNotifyConflict,
  EmailNotifyForbidden,
  myEmailNotify,
  setMyEmailNotifyType,
} from "@/lib/integrations/email-notify/settings.server";
import { getMyEmailNotifications, updateMyEmailNotifications } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

/**
 * The signed-in member's own notification email in this org: see it, and
 * turn one type on or off. Only their own choices. Like the bell, Teams and
 * Slack, for people whose role reads notifications (NOTIFICATION_READ).
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getMyEmailNotifications);
    requirePermission(ctx, Permission.NOTIFICATION_READ);
    return success(await myEmailNotify(ctx.orgId, ctx.userId));
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const raw = await params;
    const { ctx } = await orgContext(raw.orgId, updateMyEmailNotifications);
    requirePermission(ctx, Permission.NOTIFICATION_READ);
    const { body } = await parseRequest(updateMyEmailNotifications, request, raw);
    try {
      await setMyEmailNotifyType({ orgId: ctx.orgId, userId: ctx.userId, type: body.type, on: body.on, email: body.email });
    } catch (e) {
      if (e instanceof EmailNotifyConflict) throw new ProblemError(409, "conflict", e.message);
      if (e instanceof EmailNotifyForbidden) throw new ProblemError(403, "forbidden", e.message);
      throw e;
    }
    await logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: body.on ? "email_notifications.type_on" : "email_notifications.type_off",
      entity: "user", entityId: ctx.userId, metadata: { type: body.type }, ipAddress: getIpAddress(request),
    });
    return success(await myEmailNotify(ctx.orgId, ctx.userId));
  } catch (error) {
    return handleApiError(error, request);
  }
}
