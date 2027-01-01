import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleApiError, readJsonBody } from "@/lib/api-helpers";
import { NO_STORE } from "@/lib/auth/oauth/error";
import { getCurrentUser } from "@/lib/auth/session";
import { answer } from "@/lib/mcp/approvals.server";
import { ProblemError } from "@/lib/openapi/problem";

const Answer = z.object({ decision: z.enum(["approve", "deny"]), seen: z.string().length(64) });

/**
 * The person's answer to what a connected app asked. Their browser session
 * only (`getCurrentUser` is null for any Cosmos bearer, so no app can approve
 * its own request) and, like every cookie route, the same origin.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ actionId: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) throw new ProblemError(401, "unauthorized");
    const { decision, seen } = Answer.parse(await readJsonBody(request));
    const result = await answer(user, (await params).actionId, decision, seen);
    if (result.outcome === "gone") throw new ProblemError(404, "not_found", "There's no such request for you to answer.");
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (e) {
    return handleApiError(e, request);
  }
}
