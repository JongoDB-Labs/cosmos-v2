import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getIpAddress, handleApiError, readJsonBody } from "@/lib/api-helpers";
import { getPublicOrigin } from "@/lib/auth/public-url";
import { getCurrentUser } from "@/lib/auth/session";
import { allProjectsVisible, consentOrg, loadRequest } from "@/lib/auth/oauth/consent.server";
import { NO_STORE } from "@/lib/auth/oauth/error";
import { approve } from "@/lib/auth/oauth/grants.server";
import { withResponseParams } from "@/lib/auth/oauth/redirect-uri";
import { GRANTABLE_SCOPES, MCP_SCOPE, OFFLINE_SCOPE, SCOPE_LABEL, type GrantableScope } from "@/lib/auth/oauth/scopes";
import { missingSee } from "@/lib/auth/scope-pairs";
import { ProblemError } from "@/lib/openapi/problem";

const Answer = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("deny") }),
  z.object({
    decision: z.literal("approve"),
    orgId: z.string().uuid(),
    scopes: z.array(z.enum(GRANTABLE_SCOPES)),
    projectIds: z.array(z.string().uuid()).max(200),
    offline: z.boolean(),
  }),
]);

/**
 * The person's answer on the consent page. Needs their browser session (a key
 * or token can't approve an app: `getCurrentUser` is null for one) and, like
 * every cookie route, the same origin, so no other site can answer for them.
 * Answers with the address to go to next.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) throw new ProblemError(401, "unauthorized");
    const pending = await loadRequest((await params).requestId);
    if (!pending) throw new ProblemError(404, "not_found", "This request has expired. Start again from the app.");
    const body = Answer.parse(await readJsonBody(request));
    const iss = getPublicOrigin(request);

    if (body.decision === "deny") {
      await prisma.oAuthAuthorizationRequest.deleteMany({ where: { id: pending.id } });
      return NextResponse.json({
        redirectTo: withResponseParams(pending.redirectUri, {
          error: "access_denied", error_description: "The person declined.", state: pending.state, iss,
        }),
      }, { headers: NO_STORE });
    }

    const row = await prisma.organization.findUnique({
      where: { id: body.orgId }, select: { id: true, name: true, slug: true },
    });
    const org = row && (await consentOrg(user, row, pending));
    if (!org) throw new ProblemError(403, "forbidden", "You can't connect this app to that organization.");

    const scopes = new Set([...body.scopes, "read" as const]);
    const refused = org.scopes.find((s) => scopes.has(s.scope) && s.refusal);
    if (refused) throw new ProblemError(400, "invalid_request", refused.refusal!);

    const half = missingSee([...scopes]) as { change: GrantableScope; see: GrantableScope } | null;
    if (half) {
      throw new ProblemError(400, "invalid_request", `"${SCOPE_LABEL[half.change].title}" needs "${SCOPE_LABEL[half.see].title}" too. Allow both, or neither.`);
    }

    const projectIds = [...new Set(body.projectIds)];
    if (!(await allProjectsVisible(org, projectIds))) {
      throw new ProblemError(400, "invalid_request", "You can only limit an app to projects you can see.");
    }

    const code = await approve({
      request: pending, orgId: org.id, userId: user.id,
      scopes: [MCP_SCOPE, ...GRANTABLE_SCOPES.filter((s) => scopes.has(s)), ...(body.offline ? [OFFLINE_SCOPE] : [])],
      projectIds, offline: body.offline, idpConnId: user.idpConnId, maxDays: org.maxDays,
      ipAddress: getIpAddress(request),
    });
    return NextResponse.json(
      { redirectTo: withResponseParams(pending.redirectUri, { code, state: pending.state, iss }) },
      { headers: NO_STORE },
    );
  } catch (e) {
    return handleApiError(e, request);
  }
}
