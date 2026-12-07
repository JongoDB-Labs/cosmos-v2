import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { success, handleApiError, getIpAddress } from "@/lib/api-helpers";
import { checkRateLimit } from "@/lib/rate-limit/guard";
import { decideConfirmation } from "@/lib/ai/confirmation";
import { decisionConflict, decisionReceipt } from "@/lib/ai/confirmation-decision";

type RouteParams = { params: Promise<{ orgId: string; conversationId: string; confirmationId: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The chip's Cancel button: the user says no to a preview. It can then be
 * confirmed by neither a button nor a reply. The decision is written into the
 * conversation and the audit log; no model runs. The owner only, from a
 * browser session.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, conversationId, confirmationId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return Response.json({ error: "Not found" }, { status: 404 });
    const ctx = await getAuthContext(org.slug);
    if (!ctx) return Response.json({ error: "Unauthorized" }, { status: 401 });
    requirePermission(ctx, Permission.CHAT_USE);
    if (ctx.isApiKey) return Response.json({ error: "Cancelling with a button needs a signed-in session." }, { status: 403 });
    if (![conversationId, confirmationId].every((id) => UUID.test(id))) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    // The same bucket as sending a message.
    const limited = checkRateLimit(request, "chat.message", ctx.userId, { capacity: 20, refillPerSecond: 0.5 });
    if (limited) return limited;

    const decided = await decideConfirmation({
      orgId,
      userId: ctx.userId,
      conversationId,
      confirmationId,
      decision: "cancel",
      receipt: (toolName) => decisionReceipt("cancel", toolName),
      ipAddress: getIpAddress(request),
    });
    if (!decided.ok) {
      return decided.status === 404
        ? Response.json({ error: "Not found" }, { status: 404 })
        : Response.json({ error: decisionConflict(decided.state), state: decided.state }, { status: 409 });
    }
    await prisma.assistantConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    return success({ state: "cancelled", messageId: decided.messageId, content: decisionReceipt("cancel", decided.toolName) });
  } catch (error) {
    return handleApiError(error);
  }
}
