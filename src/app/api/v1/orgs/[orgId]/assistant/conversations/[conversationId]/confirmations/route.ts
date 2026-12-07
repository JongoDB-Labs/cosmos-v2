import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { success, handleApiError } from "@/lib/api-helpers";
import { confirmationViews } from "@/lib/ai/confirmation-view";

type RouteParams = { params: Promise<{ orgId: string; conversationId: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The state of the assistant's previews in this conversation, as the chip's
 * Confirm / Cancel buttons need it. The conversation's owner only, from a
 * browser session (never an API key). A preview that isn't theirs, or was
 * cleaned up, reads as "gone".
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, conversationId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return Response.json({ error: "Not found" }, { status: 404 });
    const ctx = await getAuthContext(org.slug);
    if (!ctx) return Response.json({ error: "Unauthorized" }, { status: 401 });
    requirePermission(ctx, Permission.CHAT_USE);
    if (ctx.isApiKey) return Response.json({ error: "This needs a signed-in session." }, { status: 403 });
    if (!UUID.test(conversationId)) return Response.json({ error: "Not found" }, { status: 404 });

    const conversation = await prisma.assistantConversation.findFirst({
      where: { id: conversationId, orgId, userId: ctx.userId },
      select: { id: true },
    });
    if (!conversation) return Response.json({ error: "Not found" }, { status: 404 });

    const ids = [...new Set((request.nextUrl.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
    if (ids.length === 0 || ids.length > 50 || !ids.every((id) => UUID.test(id))) {
      return Response.json({ error: "ids must be 1 to 50 preview ids" }, { status: 400 });
    }
    return success(await confirmationViews({ orgId, userId: ctx.userId, conversationId, auth: ctx, ids }));
  } catch (error) {
    return handleApiError(error);
  }
}
