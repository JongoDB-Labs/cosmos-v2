import { prisma } from "@/lib/db/client";
import { resolvePermissions, type AuthContext } from "./check";
import { Permission, maskFromDb, permissionNames, type PermissionKey } from "./permissions";
import { coerceRules, type AbacRule } from "@/lib/abac/engine";
import type { OrgRole, Prisma } from "@prisma/client";

/**
 * The actor's fully-resolved access state for an org, used by every seam that
 * resolves a USER (getAuthContext for sessions, verifyApiKey for the user behind
 * a key, `loadMemberAuthContext` for server-initiated jobs) so work-role grants
 * + ABAC rules are folded in EXACTLY ONCE. AI tools do NOT call this: they are
 * authorised against the caller's own AuthContext (see ai/executors/_ctx.ts).
 *
 * `permissions` is WIDENED by work-role grants (role base | stored override |
 * Σ grants), so adding work-roles can never lock anyone out. The one thing
 * that takes bits away is the org's own actionRestrictions: a restriction with
 * NO conditions denies its actions outright, so those bits are removed here,
 * once, and every bit-only check (requirePermission, Cosmo's assertPermission)
 * honours it without knowing restrictions exist. Except for an OWNER's own
 * session, the same break-glass requireAccess gives it, so an owner can always
 * undo a restriction; a key (`forApiKey`) gets no break-glass and always loses
 * them. `abacRules` (member rules ++ assigned work-role policies ++ the org's
 * actionRestrictions) NARROW further, wherever requireAccess() evaluates them:
 * that is where a restriction WITH conditions applies. The resolved BigInt +
 * rules stay server-side; never serialize `permissions`.
 */
export interface EffectivePermissions {
  orgRole: OrgRole;
  permissions: bigint;
  /**
   * Role base | explicit per-member override, EXCLUDING work-role grants. This
   * is the ceiling used when authoring/assigning work-roles: granting is bounded
   * by the permissions the actor holds *by their org role*, never by permissions
   * they only hold *via a work-role they were assigned* — otherwise a member
   * could launder a self-assigned grant into new roles (escalation feedback
   * loop). `permissions` (the widened set) is still used for ordinary access
   * checks; `basePermissions` is only the grant ceiling.
   */
  basePermissions: bigint;
  /**
   * `basePermissions` before the org's unconditional restrictions take bits out:
   * what the actor could grant were no restriction in force. Only the ceiling on
   * CURRENT access reads it (grant-ceiling.ts `currentAccessRefusal`). A
   * restriction limits what anyone may do, not whom they may manage, so the
   * target's held bits are compared with this, like with like. Granting stays on
   * `basePermissions`: a grant outlives the restriction.
   */
  unrestrictedBasePermissions: bigint;
  abacRules: AbacRule[];
}

/** The bits of every action an org's restrictions deny with no conditions. */
export function unconditionalDenyMask(rules: AbacRule[]): bigint {
  let mask = 0n;
  for (const rule of rules) {
    if (rule.effect !== "deny" || rule.conditions.length > 0) continue;
    for (const action of rule.actions) {
      const bit = (Permission as Record<string, bigint>)[action];
      if (typeof bit === "bigint") mask |= bit;
    }
  }
  return mask;
}

export async function loadEffectivePermissions(
  orgId: string,
  userId: string,
  opts: {
    /** The caller is an API key acting for this user: no OWNER break-glass. */
    forApiKey?: boolean;
    /** Read through this client (a transaction's), not the global one. */
    db?: Pick<Prisma.TransactionClient, "orgMember">;
  } = {},
): Promise<EffectivePermissions | null> {
  const member = await (opts.db ?? prisma).orgMember.findUnique({
    where: { orgId_userId: { orgId, userId } },
    select: {
      role: true,
      permissions: true,
      abacRules: true,
      workRoles: {
        select: { workRole: { select: { grants: true, policies: true } } },
      },
      // The org's own deny rules (security settings), which apply to every
      // member and every key alike; an OWNER's session passes them (its
      // break-glass). See the note above on how they apply.
      org: { select: { securitySettings: { select: { actionRestrictions: true } } } },
    },
  });
  if (!member) return null;

  const workRolePolicies = member.workRoles.flatMap((a) => coerceRules(a.workRole.policies));
  const restrictions = coerceRules(member.org.securitySettings?.actionRestrictions);
  const breakGlass = member.role === "OWNER" && !opts.forApiKey;
  const { basePermissions, unrestrictedBasePermissions, permissions } = foldMemberMask(
    member,
    breakGlass ? 0n : unconditionalDenyMask(restrictions),
  );
  return {
    orgRole: member.role,
    permissions,
    basePermissions,
    unrestrictedBasePermissions,
    abacRules: [...coerceRules(member.abacRules), ...workRolePolicies, ...restrictions],
  };
}

/**
 * What a person's browser session may do in each of their orgs, as permission
 * KEYS: {@link loadEffectivePermissions} per org, the fold `getAuthContext`
 * gates every request on (work roles, the stored override, the org's
 * restrictions, an owner's break-glass). The dashboard shell sends these so the
 * client's `can()` shows what the server allows. Keys, never the mask: a mask
 * is not to be serialized, and keys are what the client builds one from. An
 * org the person is no longer in gets none.
 */
export async function sessionPermissionKeysByOrg(
  userId: string,
  orgIds: string[],
): Promise<Map<string, PermissionKey[]>> {
  const keys = await Promise.all(
    orgIds.map(async (orgId) => {
      const eff = await loadEffectivePermissions(orgId, userId);
      return [orgId, eff ? permissionNames(eff.permissions) : []] as const;
    }),
  );
  return new Map(keys);
}

/** The member fields {@link memberPermissions} reads, for a Prisma `select`. */
export const MEMBER_MASK_FIELDS = {
  role: true,
  permissions: true,
  workRoles: { select: { workRole: { select: { grants: true } } } },
} as const;

type MemberMaskRow = {
  role: OrgRole;
  permissions: string | null;
  workRoles: { workRole: { grants: string } }[];
};

/** Role base | stored override, then | work-role grants, with `removed` taken out of both. */
function foldMemberMask(member: MemberMaskRow, removed: bigint) {
  let grants = 0n;
  for (const assignment of member.workRoles) grants |= maskFromDb(assignment.workRole.grants);
  const unrestrictedBasePermissions = resolvePermissions(member.role, maskFromDb(member.permissions));
  const basePermissions = unrestrictedBasePermissions & ~removed;
  return { basePermissions, unrestrictedBasePermissions, permissions: (basePermissions | grants) & ~removed };
}

/**
 * What a member may do in their org, from their member row and the org's
 * restrictions: the fold {@link loadEffectivePermissions} makes for one actor,
 * for code that asks it of many members at once (who is asked to approve time,
 * who may be named a supervisor). Select the row with {@link MEMBER_MASK_FIELDS}
 * and read the restrictions once with {@link orgRestrictions}.
 *
 * There is no break-glass here. An owner gets restricted bits back only in their
 * own session, and a member row does not say how its person will act, so an
 * owner counts as restricted like everyone else. Use this, never a hand-written
 * `role | override | grants`: that is how a restriction gets skipped.
 */
export function memberPermissions(member: MemberMaskRow, restrictions: AbacRule[]): bigint {
  return foldMemberMask(member, unconditionalDenyMask(restrictions)).permissions;
}

/** The org's action restrictions (security settings), as the engine reads them. */
export async function orgRestrictions(orgId: string): Promise<AbacRule[]> {
  const settings = await prisma.orgSecuritySettings.findUnique({
    where: { orgId },
    select: { actionRestrictions: true },
  });
  return coerceRules(settings?.actionRestrictions);
}

/**
 * A session-shaped AuthContext for `userId` in `orgId`, built from the member's
 * stored permissions — what `getAuthContext` returns for that user's cookie,
 * minus the request-time floors (MFA, IP allowlist, idle timeout) a job has no
 * request to evaluate. `null` when the user is not a member.
 *
 * ONLY for server-initiated work that acts as a user WITHOUT an inbound
 * credential: an operator acceptance script, a scheduled job. Anything handling
 * a request must pass the AuthContext that request authenticated with instead.
 * Rebuilding it from the user id is precisely how an API key's scope mask and
 * project ceiling got dropped on the way into the AI tools — this returns the
 * user's FULL access, and there is no `isApiKey` or `projectScope` on it.
 */
export async function loadMemberAuthContext(
  orgId: string,
  userId: string,
  /** Read through this client (a transaction's), not the global one. */
  db?: Pick<Prisma.TransactionClient, "orgMember">,
): Promise<AuthContext | null> {
  const eff = await loadEffectivePermissions(orgId, userId, db ? { db } : {});
  if (!eff) return null;
  return {
    userId,
    orgId,
    orgRole: eff.orgRole,
    permissions: eff.permissions,
    basePermissions: eff.basePermissions,
    unrestrictedBasePermissions: eff.unrestrictedBasePermissions,
    abacRules: eff.abacRules,
  };
}
