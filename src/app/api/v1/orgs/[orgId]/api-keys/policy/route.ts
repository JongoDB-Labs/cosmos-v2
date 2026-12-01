import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { handleApiError, getIpAddress } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { orgContext } from "@/lib/openapi/org-context";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { PROBLEM_CONTENT_TYPE, problemBody } from "@/lib/openapi/problem";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { updateApiKeyPolicy } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

type StoredPolicy = { memberApiKeysEnabled: boolean; blockedRoles: string[] };

/** The save was built on an older policy than the stored one. */
class StalePolicyError extends Error {
  constructor(readonly current: StoredPolicy) {
    super("Someone changed who can create API keys since this page loaded. It now shows the saved settings: check them and save again.");
  }
}

const samePolicy = (a: StoredPolicy, b: StoredPolicy) =>
  a.memberApiKeysEnabled === b.memberApiKeysEnabled && [...a.blockedRoles].sort().join() === [...b.blockedRoles].sort().join();

/**
 * Replace the org's API key policy: the switch ("Members can create their own
 * API keys") and the roles blocked from holding keys. The API keys page and
 * the Security page both save through here, and nothing else writes these two
 * fields. Each save names the policy its form was built on (`expected`); under
 * a per-org lock, a save whose `expected` no longer matches what is stored
 * writes nothing and gets a 409 with the stored policy. So a stale form (a
 * tab left open, or a page the browser's Back restored from its cache) can't
 * quietly undo a newer change.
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
      // One policy save per org at a time, held to commit: the compare below
      // and the write can't interleave with another save. An advisory lock,
      // not a row lock, because an org with no settings row has no row to lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('api-key-policy'), hashtext(${p.orgId}))`;
      const prior = await tx.orgSecuritySettings.findUnique({
        where: { orgId: p.orgId },
        select: { memberApiKeysEnabled: true, apiKeyBlockedRoles: true },
      });
      // A missing row is the default: on, no role blocked.
      const current: StoredPolicy = {
        memberApiKeysEnabled: prior?.memberApiKeysEnabled ?? true,
        blockedRoles: [...(prior?.apiKeyBlockedRoles ?? [])].sort(),
      };
      if (!samePolicy(current, body.expected)) throw new StalePolicyError(current);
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
        metadata: { before: current, after },
        ipAddress: getIpAddress(request),
      }, tx);
      return row;
    });

    return respond(updateApiKeyPolicy, 200, {
      memberApiKeysEnabled: saved.memberApiKeysEnabled,
      blockedRoles: saved.apiKeyBlockedRoles,
    });
  } catch (error) {
    if (error instanceof StalePolicyError) {
      // A problem, with the stored policy beside it so the form can show it.
      return NextResponse.json(
        { ...problemBody(409, "conflict", error.message, { request }), current: error.current },
        { status: 409, headers: { "Content-Type": PROBLEM_CONTENT_TYPE } },
      );
    }
    return handleApiError(error, request);
  }
}
