import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { handleApiError, getIpAddress } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { updateApiKeyPolicy } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

/**
 * Replace the org's API key policy: the switch ("Members can create their own
 * API keys") and the roles blocked from holding keys. The API keys page and
 * the Security page both save through here, and nothing else writes these two
 * fields, so neither page can overwrite the other's change with a stale form.
 *
 * Takes effect on the next request every key makes: the verifier asks
 * `keyInactiveReason` each time, so a blocked role's keys stop at once, and
 * work again when it is allowed (keys are never deleted here).
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    // The contract names no scope, so the gate refuses every key; and a key
    // must never change who may hold keys, so the refusal is said outright too.
    const { ctx } = await orgContext((await params).orgId, updateApiKeyPolicy);
    refuseApiKey(ctx, "An API key can't change who may hold API keys. Sign in to change it.");
    // The org's security policy bit, as for every other security setting.
    // Not keyManagementAccess: a security admin may hold no key bits at all.
    requirePermission(ctx, Permission.SECURITY_MANAGE);
    const { params: p, body } = await parseRequest(updateApiKeyPolicy, request, params);

    const after = { memberApiKeysEnabled: body.memberApiKeysEnabled, blockedRoles: [...body.blockedRoles].sort() };
    const saved = await prisma.$transaction(async (tx) => {
      const prior = await tx.orgSecuritySettings.findUnique({
        where: { orgId: p.orgId },
        select: { memberApiKeysEnabled: true, apiKeyBlockedRoles: true },
      });
      const row = await tx.orgSecuritySettings.upsert({
        where: { orgId: p.orgId },
        create: { orgId: p.orgId, memberApiKeysEnabled: after.memberApiKeysEnabled, apiKeyBlockedRoles: after.blockedRoles },
        update: { memberApiKeysEnabled: after.memberApiKeysEnabled, apiKeyBlockedRoles: after.blockedRoles },
        select: { id: true, memberApiKeysEnabled: true, apiKeyBlockedRoles: true },
      });
      await logAudit({
        orgId: p.orgId,
        userId: ctx.userId,
        action: "api_key.policy_updated",
        entity: "org_security_settings",
        entityId: row.id,
        metadata: {
          // A missing row is the default: on, no role blocked.
          before: {
            memberApiKeysEnabled: prior?.memberApiKeysEnabled ?? true,
            blockedRoles: prior?.apiKeyBlockedRoles ?? [],
          },
          after,
        },
        ipAddress: getIpAddress(request),
      }, tx);
      return row;
    });

    return respond(updateApiKeyPolicy, 200, {
      memberApiKeysEnabled: saved.memberApiKeysEnabled,
      blockedRoles: saved.apiKeyBlockedRoles,
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
