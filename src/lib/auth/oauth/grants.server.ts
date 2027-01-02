/**
 * Connected apps: approving one, exchanging and renewing its tokens, checking
 * a token on every request, and ending it.
 *
 * A grant acts as the person who approved it, in one org, through the same
 * narrowing an API key gets (`delegatedContext`). Nothing about the person or
 * the org is remembered in a token: membership, role, the org's switch and its
 * client list are read again each time, so a change takes effect on the next
 * request.
 */
import type { OAuthClient, OAuthGrant, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { logAudit } from "@/lib/audit";
import { delegatedContext } from "@/lib/auth/api-key";
import { madeThroughRequiredIdp } from "@/lib/auth/api-key-policy";
import { ipAllowlistAdmits } from "@/lib/auth/ip-allowlist";
import { requiredIdpConnectionId } from "@/lib/auth/sso-enforcement";
import type { AuthContext } from "@/lib/rbac/check";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { clientAllowed } from "./clients.server";
import { OAuthError } from "./error";
import { isReadScope } from "./scopes";
import { loadApiAccess, type OrgAccess } from "./settings.server";
import {
  ACCESS_TOKEN_SECONDS, CODE_SECONDS, mintToken, newCode, splitToken, safeEqual, sha256, verifierMatches,
} from "./tokens";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * A refresh token used twice means a copy is loose, and ends the grant. But one
 * app with two windows open renews twice in the same moment, and a renewal
 * whose answer was lost is tried again. So ONE repeat within this long of the
 * first use is answered like the first, and written to the audit log. A second
 * repeat, or a later one, ends the grant.
 */
const REUSE_GRACE_MS = 30_000;
/** Used refresh tokens are kept this long to recognise a repeat. */
const KEEP_USED_MS = 7 * DAY_MS;
const LAST_USED_THROTTLE_MS = 60_000;

type GrantWithClient = OAuthGrant & { client: OAuthClient };

export type GrantRefusal =
  | "revoked" | "expired" | "client_disabled" | "org_off" | "client_not_allowed" | "not_member" | "sso";

/** Why a grant doesn't work right now, or what it may do. */
async function standing(grant: GrantWithClient): Promise<
  { refusal: GrantRefusal } | { refusal: null; access: OrgAccess; ctx: AuthContext }
> {
  if (grant.revokedAt) return { refusal: "revoked" };
  if (grant.expiresAt.getTime() <= Date.now()) return { refusal: "expired" };
  if (grant.client.disabledAt) return { refusal: "client_disabled" };
  const access = await loadApiAccess(grant.orgId);
  if (!access?.mcpServerEnabled) return { refusal: "org_off" };
  if (!clientAllowed(grant.client, access)) return { refusal: "client_not_allowed" };
  const eff = await loadEffectivePermissions(grant.orgId, grant.userId, { forApiKey: true });
  if (!eff) return { refusal: "not_member" };
  if (!madeThroughRequiredIdp(await requiredIdpConnectionId(grant.orgId), grant.idpConnId)) return { refusal: "sso" };
  const scopes = access.mcpWritesEnabled ? grant.scopes : grant.scopes.filter(isReadScope);
  return { refusal: null, access, ctx: delegatedContext(grant.orgId, grant.userId, eff, { scopes, projectIds: grant.projectIds, viaMcp: true }) };
}

// ─── Approving ───────────────────────────────────────────────────────────────

export interface Approval {
  request: { id: string; clientId: string; redirectUri: string; codeChallenge: string; resource: string };
  orgId: string;
  userId: string;
  scopes: string[];
  projectIds: string[];
  offline: boolean;
  idpConnId: string | null;
  maxDays: number;
  ipAddress?: string;
}

/**
 * The person said yes: write the grant and a one-minute code for it, and use up
 * the request, in one transaction. The caller has already checked that this
 * person may grant this, here. Throws if the request was answered already.
 */
export async function approve(a: Approval): Promise<string> {
  const { code, codeHash } = newCode();
  await prisma.$transaction(async (tx) => {
    const taken = await tx.oAuthAuthorizationRequest.deleteMany({
      where: { id: a.request.id, expiresAt: { gt: new Date() } },
    });
    if (taken.count !== 1) throw new OAuthError("invalid_request", "This request has already been answered or has expired.");
    const grant = await tx.oAuthGrant.create({
      data: {
        orgId: a.orgId, userId: a.userId, clientId: a.request.clientId,
        scopes: a.scopes, projectIds: a.projectIds, resource: a.request.resource, offline: a.offline,
        idpConnId: a.idpConnId, expiresAt: new Date(Date.now() + a.maxDays * DAY_MS),
      },
      select: { id: true, client: { select: { name: true, clientId: true } } },
    });
    await tx.oAuthAuthorizationCode.create({
      data: {
        codeHash, grantId: grant.id, codeChallenge: a.request.codeChallenge, redirectUri: a.request.redirectUri,
        expiresAt: new Date(Date.now() + CODE_SECONDS * 1000),
      },
    });
    await logAudit({
      orgId: a.orgId, userId: a.userId, action: "oauth.grant.created", entity: "oauth_grant", entityId: grant.id,
      metadata: {
        clientId: grant.client.clientId, clientName: grant.client.name, scopes: a.scopes, projectIds: a.projectIds,
      },
      ipAddress: a.ipAddress,
    }, tx);
  });
  return code;
}

// ─── Tokens ──────────────────────────────────────────────────────────────────

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

async function issue(tx: Prisma.TransactionClient, grant: OAuthGrant): Promise<TokenResponse> {
  const now = Date.now();
  const accessUntil = Math.min(now + ACCESS_TOKEN_SECONDS * 1000, grant.expiresAt.getTime());
  const access_token = await mintToken(tx, { grantId: grant.id, kind: "ACCESS", expiresAt: new Date(accessUntil) });
  const refresh_token = grant.offline
    ? await mintToken(tx, { grantId: grant.id, kind: "REFRESH", expiresAt: grant.expiresAt })
    : undefined;
  await tx.oAuthToken.deleteMany({
    where: {
      grantId: grant.id,
      OR: [{ expiresAt: { lt: new Date(now) } }, { usedAt: { lt: new Date(now - KEEP_USED_MS) } }],
    },
  });
  return {
    access_token, token_type: "Bearer", expires_in: Math.max(1, Math.floor((accessUntil - now) / 1000)),
    ...(refresh_token && { refresh_token }), scope: grant.scopes.join(" "),
  };
}

const BAD_CODE = "The authorization code is wrong, used or expired.";
const BAD_REFRESH = "The refresh token is wrong, used or expired. Connect the app again.";

export async function exchangeCode(p: {
  code: string; clientId: string; redirectUri: string; codeVerifier: string; resource: string | null;
}): Promise<TokenResponse> {
  const codeHash = sha256(p.code);
  // Used up first, in one statement, so two exchanges at once can't both pass,
  // and a wrong guess at the rest spends the code.
  const now = new Date();
  const first = await prisma.oAuthAuthorizationCode.updateMany({
    where: { codeHash, consumedAt: null }, data: { consumedAt: now },
  });
  const row = await prisma.oAuthAuthorizationCode.findUnique({
    where: { codeHash }, include: { grant: { include: { client: true } } },
  });
  if (!row) throw new OAuthError("invalid_grant", BAD_CODE);
  if (first.count === 0) {
    // A code seen twice has been copied: what the first use got ends too (RFC 6749 §4.1.2).
    await revokeGrant(row.grant, { reason: "code_reuse", action: "oauth.code_reuse" });
    throw new OAuthError("invalid_grant", BAD_CODE);
  }
  const ok = row.expiresAt > now
    && row.grant.client.clientId === p.clientId
    && row.redirectUri === p.redirectUri
    && verifierMatches(p.codeVerifier, row.codeChallenge);
  if (!ok) throw new OAuthError("invalid_grant", BAD_CODE);
  if (p.resource !== null && p.resource !== row.grant.resource) {
    throw new OAuthError("invalid_target", "resource doesn't match the one that was approved.");
  }
  if ((await standing(row.grant)).refusal) throw new OAuthError("invalid_grant", BAD_CODE);
  return prisma.$transaction((tx) => issue(tx, row.grant));
}

export async function refresh(p: { refreshToken: string; clientId: string; resource: string | null }): Promise<TokenResponse> {
  const row = await matchToken(p.refreshToken, "REFRESH");
  if (!row || row.grant.client.clientId !== p.clientId) throw new OAuthError("invalid_grant", BAD_REFRESH);
  if (p.resource !== null && p.resource !== row.grant.resource) {
    throw new OAuthError("invalid_target", "resource doesn't match the one that was approved.");
  }
  // Checked before the token is used up: an org that turns connections off and
  // on again, or an outage of its sign-on, shouldn't cost everyone theirs.
  if ((await standing(row.grant)).refusal) throw new OAuthError("invalid_grant", BAD_REFRESH);

  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const first = await tx.oAuthToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
    if (first.count === 0) {
      const repeat = await tx.oAuthToken.updateMany({
        where: { id: row.id, repeatedAt: null, usedAt: { gte: new Date(now.getTime() - REUSE_GRACE_MS) } },
        data: { repeatedAt: now },
      });
      if (repeat.count === 0) return null;
      await logAudit({
        orgId: row.grant.orgId, userId: row.grant.userId, action: "oauth.refresh_repeat",
        entity: "oauth_grant", entityId: row.grantId, metadata: { authMethod: "oauth", withinSeconds: REUSE_GRACE_MS / 1000 },
      }, tx);
    }
    return issue(tx, row.grant);
  });
  if (!result) {
    await revokeGrant(row.grant, { reason: "refresh_reuse", action: "oauth.refresh_reuse" });
    throw new OAuthError("invalid_grant", BAD_REFRESH);
  }
  return result;
}

/** The unexpired token this string is, with its grant, when its secret matches. */
async function matchToken(token: string, kind: "ACCESS" | "REFRESH") {
  const parsed = splitToken(token);
  if (!parsed || parsed.kind !== kind) return null;
  const row = await prisma.oAuthToken.findUnique({
    where: { prefix: parsed.prefix }, include: { grant: { include: { client: true } } },
  });
  if (!row || row.kind !== kind || !safeEqual(row.tokenHash, sha256(parsed.secret))) return null;
  return row.expiresAt.getTime() > Date.now() ? row : null;
}

// ─── Using ───────────────────────────────────────────────────────────────────

export interface VerifiedGrant {
  ctx: AuthContext;
  access: OrgAccess;
  grant: { id: string; clientId: string; clientName: string };
}

/**
 * Check an access token for `resource` (the address it was presented at).
 * `{ refusal: "invalid" }` covers a token that is wrong, expired, or meant for
 * another address: a caller learns nothing more about it.
 */
export async function verifyAccessToken(
  token: string, resource: string, requestHeaders: Headers,
): Promise<{ refusal: GrantRefusal | "invalid" | "ip" } | ({ refusal: null } & VerifiedGrant)> {
  const row = await matchToken(token, "ACCESS");
  if (!row || row.grant.resource !== resource) return { refusal: "invalid" };
  const s = await standing(row.grant);
  if (s.refusal) return { refusal: s.refusal };
  if (!(await ipAllowlistAdmits(row.grant.orgId, requestHeaders))) return { refusal: "ip" };
  const last = row.grant.lastUsedAt?.getTime() ?? 0;
  if (Date.now() - last > LAST_USED_THROTTLE_MS) {
    void prisma.oAuthGrant.update({ where: { id: row.grantId }, data: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return {
    refusal: null, ctx: s.ctx, access: s.access,
    grant: { id: row.grantId, clientId: row.grant.client.clientId, clientName: row.grant.client.name },
  };
}

/**
 * A grant as it stands now, without a token: for what its person approves in
 * their browser. They are checked there as anyone signed in is; this says what
 * the app may still do.
 */
export async function grantContext(grantId: string): Promise<{ refusal: GrantRefusal } | ({ refusal: null } & VerifiedGrant)> {
  const grant = await prisma.oAuthGrant.findUnique({ where: { id: grantId }, include: { client: true } });
  if (!grant) return { refusal: "revoked" };
  const s = await standing(grant);
  if (s.refusal) return { refusal: s.refusal };
  return { refusal: null, ctx: s.ctx, access: s.access, grant: { id: grant.id, clientId: grant.client.clientId, clientName: grant.client.name } };
}

// ─── Ending ──────────────────────────────────────────────────────────────────

/** End a connection: its tokens are deleted, and the row stays to show it was there. */
export async function revokeGrant(
  grant: Pick<OAuthGrant, "id" | "orgId" | "userId">,
  p: { reason: string; action?: string; actorUserId?: string; ipAddress?: string },
  db?: Prisma.TransactionClient,
): Promise<boolean> {
  const run = async (tx: Prisma.TransactionClient) => {
    const ended = await tx.oAuthGrant.updateMany({
      where: { id: grant.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedById: p.actorUserId ?? null },
    });
    await tx.oAuthToken.deleteMany({ where: { grantId: grant.id } });
    if (ended.count === 0) return false;
    await logAudit({
      orgId: grant.orgId, userId: p.actorUserId ?? grant.userId, action: p.action ?? "oauth.grant.revoked",
      entity: "oauth_grant", entityId: grant.id, metadata: { reason: p.reason, grantUserId: grant.userId, ...(!p.actorUserId && { authMethod: "oauth" }) },
      ipAddress: p.ipAddress,
    }, tx);
    return true;
  };
  return db ? run(db) : prisma.$transaction(run);
}

/** RFC 7009: the app disconnects itself. Says nothing about whether the token was real. */
export async function revokeByToken(token: string, clientId: string | null): Promise<void> {
  const row = (await matchToken(token, "REFRESH")) ?? (await matchToken(token, "ACCESS"));
  if (!row || (clientId !== null && row.grant.client.clientId !== clientId)) return;
  if (row.kind === "REFRESH") await revokeGrant(row.grant, { reason: "app" });
  else await prisma.oAuthToken.deleteMany({ where: { id: row.id } });
}

/** Every connection a member has in an org, ended with their membership (members/credentials.server.ts). */
export async function revokeMemberGrantsIn(
  tx: Prisma.TransactionClient,
  p: { orgId: string; userId: string; actorUserId?: string | null; reason: string; ipAddress?: string },
): Promise<number> {
  const grants = await tx.oAuthGrant.findMany({
    where: { orgId: p.orgId, userId: p.userId, revokedAt: null }, select: { id: true, orgId: true, userId: true },
  });
  for (const g of grants) {
    await revokeGrant(g, { reason: p.reason, actorUserId: p.actorUserId ?? undefined, ipAddress: p.ipAddress }, tx);
  }
  return grants.length;
}

/**
 * Every connection in an org, for when it raises its sign-in requirements: one
 * approved under the old rules must not outlive them. Returns their ids.
 */
export async function revokeOrgGrantsIn(tx: Prisma.TransactionClient, orgId: string): Promise<string[]> {
  const ids = (await tx.oAuthGrant.findMany({ where: { orgId, revokedAt: null }, select: { id: true } })).map((g) => g.id);
  await tx.oAuthGrant.updateMany({ where: { id: { in: ids } }, data: { revokedAt: new Date() } });
  await tx.oAuthToken.deleteMany({ where: { grantId: { in: ids } } });
  return ids;
}
