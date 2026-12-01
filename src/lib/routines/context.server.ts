/**
 * Who a routine runs as, decided afresh on every run (scheduled or Run now).
 *
 * The owner's CURRENT access, loaded with `forApiKey: true`: a routine runs
 * with nobody there, so an org OWNER gets no break-glass past the org's own
 * deny rules. Then:
 *   - not a member, or deactivated            -> pause ("owner is no longer a member")
 *   - no Cosmo (CHAT_USE) or ITEM_READ now     -> pause, owner told
 *   - every permission bit capped at the mask saved with the routine
 *     (`actorCap`), and `isApiKey: true`, as automation's `ruleContext` does
 *   - the org's agent policy: its project allowlist folded into the context;
 *     a policy that keeps Cosmo off the work-item query tools or the search
 *     domain -> SKIPPED (an admin's "Cosmo may not read work items" applies here)
 *   - the org's routines switch or query-language switch off -> SKIPPED
 *   - the routine's chosen projects narrow the context too (projectScope), so
 *     BOTH checks, including the sorted stale query, see only those projects;
 *     none of them readable any more -> pause.
 *
 * It never takes the context of whoever pressed a button: Run now goes through
 * here exactly like the schedule does.
 */
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { Permission, hasPermission, maskFromDb } from "@/lib/rbac/permissions";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { getAgentPolicy, type AgentPolicy } from "@/lib/ai/policy";
import { checkAgentPolicy } from "@/lib/ai/policy/enforce";
import { narrowAuthToPolicyProjects } from "@/lib/ai/policy/project-scope";
import { cqlEnabled } from "@/lib/query/flag";
import { routinesEnabled } from "./types";

export type RoutineAccess =
  | { ok: true; ctx: AuthContext }
  | { ok: false; action: "pause"; reason: string; tellOwner: boolean }
  | { ok: false; action: "skip"; reason: string };

/** The tools Cosmo reads work items with; a routine does the same reads. */
export const ROUTINE_QUERY_TOOLS = ["query_work_items", "list_work_items", "get_work_item", "search_work_items"] as const;

export const REASONS = {
  notMember: "owner is no longer a member",
  noCosmo: "you no longer have access to the assistant",
  noProjects: "none of the chosen projects can be read any more",
  orgOff: "routines are turned off for this organization",
  cqlOff: "the query language is turned off for this organization",
} as const;

/** Why the agent policy keeps routines from reading work items, or null. */
export function policyBlocksRoutines(policy: AgentPolicy): string | null {
  if (policy.deniedDomains.includes("search")) return 'agent policy denies the "search" domain';
  for (const tool of ROUTINE_QUERY_TOOLS) {
    const d = checkAgentPolicy(policy, tool, {});
    if (d.action === "deny") return d.reason ?? `agent policy denies ${tool}`;
  }
  return null;
}

export async function routineContext(routine: { orgId: string; ownerId: string; actorCap: string; projectIds: readonly string[] }): Promise<RoutineAccess> {
  const user = await prisma.user.findUnique({ where: { id: routine.ownerId }, select: { deactivatedAt: true } });
  if (!user || user.deactivatedAt) return { ok: false, action: "pause", reason: REASONS.notMember, tellOwner: false };
  const eff = await loadEffectivePermissions(routine.orgId, routine.ownerId, { forApiKey: true });
  if (!eff) return { ok: false, action: "pause", reason: REASONS.notMember, tellOwner: false };

  const cap = maskFromDb(routine.actorCap);
  const permissions = eff.permissions & cap;
  if (!hasPermission(permissions, Permission.CHAT_USE) || !hasPermission(permissions, Permission.ITEM_READ)) {
    return { ok: false, action: "pause", reason: REASONS.noCosmo, tellOwner: true };
  }

  const org = await prisma.organization.findUnique({ where: { id: routine.orgId }, select: { settings: true } });
  if (!org || !routinesEnabled(org.settings)) return { ok: false, action: "skip", reason: REASONS.orgOff };
  if (!cqlEnabled(org.settings)) return { ok: false, action: "skip", reason: REASONS.cqlOff };

  const policy = await getAgentPolicy(routine.orgId);
  const blocked = policyBlocksRoutines(policy);
  if (blocked) return { ok: false, action: "skip", reason: blocked };

  const owner: AuthContext = {
    userId: routine.ownerId,
    orgId: routine.orgId,
    orgRole: eff.orgRole,
    permissions,
    basePermissions: eff.basePermissions & cap,
    unrestrictedBasePermissions: eff.unrestrictedBasePermissions & cap,
    abacRules: eff.abacRules,
    isApiKey: true,
  };

  if (routine.projectIds.length > 0) {
    // Lost them all (as the owner, before the policy narrows further): pause
    // with a reason rather than report nothing forever.
    const readable = new Set(await getReadableProjectIds(owner));
    if (!routine.projectIds.some((p) => readable.has(p))) {
      return { ok: false, action: "pause", reason: REASONS.noProjects, tellOwner: true };
    }
  }

  let ctx = narrowAuthToPolicyProjects(owner, policy.allowedProjectIds);
  // The chosen projects are a ceiling like the policy's: intersect, never widen.
  if (routine.projectIds.length > 0) ctx = narrowAuthToPolicyProjects(ctx, [...routine.projectIds]);
  return { ok: true, ctx };
}
