import { NextResponse, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import crypto from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { sessionRowId } from "@/lib/auth/session-id";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
} from "@/lib/auth/client";
import {
  MS_AUTHORITY_COOKIE,
  MS_STATE_COOKIE,
  exchangeMicrosoftCode,
  microsoftRedirectUri,
  microsoftTenant,
  readMicrosoftIdToken,
  resolveMicrosoftTenantPolicy,
  tenantAdmission,
  verifiedMicrosoftEmails,
  microsoftTrustedDomains,
  type MicrosoftIdClaims,
  type MicrosoftTenantPolicy,
} from "@/lib/auth/microsoft";
import { isEmailAllowlisted, resolveFirstPartyUser } from "@/lib/auth/first-party-identity";
import { getProviderConfig, providerConfigFromRow, type ProviderConfig } from "@/lib/auth/provider-config";
import { getPublicOrigin } from "@/lib/auth/public-url";
import { unexpectedErrorKind } from "@/lib/auth/unexpected-error";
import { connectIntent, finishConnect } from "@/lib/auth/connect-flow";
import { connectOutcomeUrl, CONNECT_COOKIE } from "@/lib/auth/connect-sign-in";
import { rateLimit, getRateLimitKey } from "@/lib/rate-limit/bucket";
import { consumePendingInvitations } from "@/lib/auth/consume-invitations";
import { forgetReturnTo, landingUrl, loginUrl, rememberedReturnTo } from "@/lib/auth/return-to";
import { isInternalAdmin } from "@/lib/internal/access";
import { emailDomainListed } from "@/lib/auth/allowed-domains";

/** Back to the sign-in page with the error, keeping where the sign-in was headed. */
function redirectToLogin(origin: string, error: string, returnTo: string) {
  return NextResponse.redirect(loginUrl(origin, { error, returnTo }));
}

/** The round trip's recorded authority, if it belongs to this state. */
function recordedAuthority(
  request: NextRequest,
  state: string,
): { authority: string; mode: "signin" | "connect" } | null {
  const raw = request.cookies.get(MS_AUTHORITY_COOKIE)?.value;
  if (!raw) return null;
  const [s, authority, mode] = raw.split(":");
  if (s !== state || !authority || (mode !== "signin" && mode !== "connect")) return null;
  return { authority, mode };
}

/**
 * The authority the code is exchanged at: the one the start recorded for this
 * state, if it is `organizations` or still the stored tenant; otherwise the
 * stored tenant (so a sign-in started before a deploy still finishes).
 */
function exchangeAuthority(cfg: ProviderConfig, recorded: { authority: string } | null): string {
  const tenant = microsoftTenant(cfg.tenant);
  if (!recorded) return tenant;
  const a = recorded.authority.toLowerCase();
  return a === "organizations" || a === tenant.toLowerCase() ? recorded.authority : tenant;
}

/** Microsoft sent back an `error` (cancelled, consent refused, …): our code
 *  for it, and the AADSTS number from its description, if any. The raw values
 *  are never logged: they come from the query string. */
function microsoftError(url: URL): { code: string; aadsts: string | null } | null {
  const error = url.searchParams.get("error");
  if (!error) return null;
  const description = url.searchParams.get("error_description") ?? "";
  return { code: microsoftErrorCode(error, description), aadsts: /\bAADSTS\d{1,9}\b/.exec(description)?.[0] ?? null };
}

function microsoftErrorCode(error: string, description: string): string {
  // Consent and assignment refusals: the person's IT has to act.
  if (/AADSTS(65001|65004|90094|90095|50105|500011)\b/.test(description) || error === "consent_required") {
    return "ms_admin_approval";
  }
  if (error === "access_denied") return "ms_cancelled";
  return "ms_refused";
}

/**
 * The partner re-check: Microsoft still enabled, the same client id the code
 * was exchanged with, and the token's tenant still admitted as a partner. Run
 * on a settings value read again (plain, or locked FOR SHARE inside the create
 * transaction). With `email` (the create), the address must also still be on a
 * partner email domain; a bound partner is not re-checked by address, so
 * clearing the partner domains stops new accounts only.
 */
async function partnerStillAdmitted(
  cfg: ProviderConfig | null,
  clientId: string,
  tid: string,
  email?: string,
): Promise<boolean> {
  if (!cfg || !cfg.enabled || cfg.clientId !== clientId) return false;
  if (email !== undefined && !emailDomainListed(email, cfg.partnerDomains)) return false;
  let policy: MicrosoftTenantPolicy;
  try {
    policy = await resolveMicrosoftTenantPolicy(cfg.tenant, cfg.partnerTenants);
  } catch {
    return false;
  }
  return tenantAdmission(policy, tid) === "partner";
}

/** The settings row, read again inside the create transaction and held FOR
 *  SHARE until it commits, so a concurrent settings save waits for it. */
async function lockedMicrosoftConfig(tx: Prisma.TransactionClient): Promise<ProviderConfig | null> {
  const rows = await tx.$queryRaw<{ enabled: boolean; secret_enc: string }[]>`
    SELECT enabled, secret_enc FROM auth_provider_configs WHERE provider = 'microsoft' FOR SHARE`;
  return rows[0] ? providerConfigFromRow({ enabled: rows[0].enabled, secretEnc: rows[0].secret_enc }) : null;
}

async function signInWithMicrosoft(request: NextRequest): Promise<NextResponse> {
  const url = new URL(request.url);
  const origin = getPublicOrigin(request);
  // The page the sign-in started from (kept by the start route), or "/".
  const back = rememberedReturnTo(request);

  const cfg = await getProviderConfig("microsoft");
  if (!cfg || !cfg.enabled) {
    return redirectToLogin(origin, "ms_not_configured", back);
  }

  const rl = rateLimit(getRateLimitKey(request, "auth.callback"), {
    capacity: 10,
    refillPerSecond: 1,
  });
  if (!rl.allowed) return redirectToLogin(origin, "rate_limited", back);

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = request.cookies.get(MS_STATE_COOKIE)?.value;

  if (!state || !cookieState || state !== cookieState) {
    const res = redirectToLogin(origin, "invalid_state", back);
    res.cookies.delete(MS_STATE_COOKIE);
    return res;
  }

  const connect = connectIntent(request, "microsoft", state);
  const recorded = recordedAuthority(request, state);
  /** Leave the round trip: back to Profile for a Connect, else to sign-in. */
  const leave = (error: string) => {
    const res = connect
      ? NextResponse.redirect(connectOutcomeUrl(origin, connect.returnTo, { error }))
      : redirectToLogin(origin, error, back);
    res.cookies.delete(MS_STATE_COOKIE);
    res.cookies.delete(CONNECT_COOKIE);
    return res;
  };

  // A round trip started as a Connect whose Connect request is gone (e.g. a
  // Google Connect in another tab replaced it) does not fall through to a
  // sign-in, which could create an account or replace the session. This relies
  // on the authority cookie. It is set with the state cookie and lasts as long
  // (5 minutes), so an expired round trip already stopped at invalid_state
  // above. Only a round trip whose authority cookie was never set (started
  // before this code) or was cleared while the state cookie survived runs as a
  // sign-in.
  if (recorded?.mode === "connect" && !connect) {
    const res = NextResponse.redirect(connectOutcomeUrl(origin, "/", { error: "session_changed" }));
    res.cookies.delete(MS_STATE_COOKIE);
    return res;
  }

  // Microsoft refused or the person cancelled. Read only once the state
  // matched, so nobody can plant a message.
  const msError = microsoftError(url);
  if (msError) {
    console.warn(`[auth:microsoft] Microsoft returned an error: ${msError.code}${msError.aadsts ? ` (${msError.aadsts})` : ""}`);
    return leave(msError.code);
  }
  if (!code) {
    const res = redirectToLogin(origin, "invalid_state", back);
    res.cookies.delete(MS_STATE_COOKIE);
    return res;
  }

  let claims: MicrosoftIdClaims;
  let policy: MicrosoftTenantPolicy;
  try {
    const tokens = await exchangeMicrosoftCode({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      tenant: exchangeAuthority(cfg, recorded),
      code,
      redirectUri: microsoftRedirectUri(request),
    });
    if (!tokens.id_token) {
      console.error("[auth:microsoft] token exchange returned no id_token");
      const res = redirectToLogin(origin, "auth_failed", back);
      res.cookies.delete(MS_STATE_COOKIE);
      return res;
    }
    claims = readMicrosoftIdToken(tokens.id_token, cfg.clientId);
    policy = await resolveMicrosoftTenantPolicy(cfg.tenant, cfg.partnerTenants);
  } catch (err) {
    console.error(
      "[auth:microsoft] token exchange / id_token check failed:",
      err instanceof Error ? err.message : String(err),
    );
    const res = redirectToLogin(origin, "auth_failed", back);
    res.cookies.delete(MS_STATE_COOKIE);
    return res;
  }

  // A configured tenant is enforced here as well as in the authority URL: the
  // token's own `tid` must be that tenant, or a listed partner directory. For a
  // sign-in and a connect alike, before any identity lookup.
  const admission = tenantAdmission(policy, claims.tenantId);
  if (!admission) {
    console.warn("[auth:microsoft] refused: token tenant is not the configured tenant or a partner");
    return leave("ms_wrong_tenant");
  }
  const partner = admission === "partner";
  const clientId = cfg.clientId;
  const recheck = async () => partnerStillAdmitted(await getProviderConfig("microsoft"), clientId, claims.tenantId);

  // Connecting Microsoft to the signed-in account (Profile, Sign-in methods):
  // bind (tid, oid) to that account by the person's own request. No address is
  // consulted, so this is how an account Microsoft can't link by email gets it.
  if (connect) {
    return finishConnect(
      request,
      connect,
      { provider: "microsoft", tenantId: claims.tenantId, objectId: claims.objectId },
      {
        stateCookie: MS_STATE_COOKIE,
        ...(partner && {
          // A partner's Microsoft account never reaches a platform admin.
          recheck: async (user: { email: string }) => {
            if (isInternalAdmin(user.email, process.env.INTERNAL_ADMINS)) return "ms_partner_admin";
            return (await recheck()) ? null : "ms_wrong_tenant";
          },
        }),
      },
    );
  }

  // The (tid, oid) binding decides. Email links a FIRST sign-in only when it is
  // an address Microsoft vouches for (see verifiedMicrosoftEmails); the
  // directory `mail` attribute never counts on its own. The allowlist
  // (ALLOWED_EMAILS plus the allowed_emails table) applies inside
  // resolveFirstPartyUser. When nothing could count because the deployment
  // isn't set up for it, the person is told an administrator must act.
  //
  // A partner token counts only addresses on the partner email domains, may
  // only CREATE an account for an address with a current invitation, and
  // never links to an existing account by address.
  const vouched = partner
    ? verifiedMicrosoftEmails(claims, cfg.partnerDomains, { emailOnTrustedDomainsOnly: true })
    : verifiedMicrosoftEmails(claims, microsoftTrustedDomains(cfg.trustedDomains));
  const resolved = await resolveFirstPartyUser({
    identity: { provider: "microsoft", tenantId: claims.tenantId, objectId: claims.objectId },
    verifiedEmails: vouched.emails,
    noVerifiedEmail: !partner && vouched.setupIncomplete ? "ms_setup_incomplete" : "email_unverified",
    profile: {
      displayName:
        claims.name || (claims.email ?? claims.preferredUsername ?? "").split("@")[0] || "Microsoft user",
    },
    ...(partner && {
      partner: {
        recheck: async (tx: Prisma.TransactionClient, address: string) =>
          partnerStillAdmitted(await lockedMicrosoftConfig(tx), clientId, claims.tenantId, address),
      },
    }),
  });
  if (!resolved.ok) {
    console.warn(`[auth:microsoft] sign-in refused: ${resolved.reason}`);
    return leave(resolved.reason);
  }
  const user: User = resolved.user;

  // A partner sign-in that ends on an already-bound account (the bound path, or
  // another tab's bind) passes the bound-account checks again, then the plain
  // partner re-check, right before invites and the session. A partner's
  // Microsoft account never reaches a platform admin, however it was bound.
  if (partner) {
    if (isInternalAdmin(user.email, process.env.INTERNAL_ADMINS)) {
      console.warn("[auth:microsoft] sign-in refused: ms_partner_admin (partner, bound)");
      return leave("ms_partner_admin");
    }
    if (resolved.outcome === "bound" && (user.deactivatedAt || !(await isEmailAllowlisted(user.email)))) {
      console.warn("[auth:microsoft] sign-in refused: not_allowed (partner, bound)");
      return leave("not_allowed");
    }
    if (resolved.outcome !== "created" && !(await recheck())) {
      console.warn("[auth:microsoft] sign-in refused: ms_wrong_tenant (partner re-check)");
      return leave("ms_wrong_tenant");
    }
  }
  const email = user.email;

  // An org that requires single sign-on refuses this session where the org is
  // opened (lib/auth/org-session-scope); the person's other orgs still open.

  // Consume pending invitations (membership + invite-time work-roles + #general),
  // so an invited user lands in their org instead of the empty /onboarding screen.
  // Keyed on the ACCOUNT's address, which a verified address linked or created,
  // never on whatever the token carries today.
  await consumePendingInvitations(user.id, email);

  // The cookie gets the token; the row is stored under its hash.
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  await prisma.session.create({
    // The session counts for system admin only through the bound Microsoft
    // identity (see lib/internal/access).
    data: { id: sessionRowId(token), userId: user.id, expiresAt, authMethod: "microsoft" },
  });

  const response = NextResponse.redirect(landingUrl(origin, back));
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
    secure: process.env.NODE_ENV === "production",
  });
  response.cookies.delete(MS_STATE_COOKIE);
  return response;
}

/**
 * Whatever the outcome, the address kept for this sign-in is spent: clear it
 * (forgetReturnTo), and so is the recorded authority. A failure the handler
 * didn't catch goes to the sign-in page as auth_failed, like the failures it
 * does catch, rather than a bare 500 that would leave the cookies behind. Next's
 * own control flow (redirect(), notFound()) is thrown on to Next first
 * (unstable_rethrow): it is not a failure. Nothing in the handler uses it
 * today; a redirect() added there would skip this clear, so it must clear the
 * cookies itself.
 */
export async function GET(request: NextRequest) {
  let response: NextResponse;
  try {
    response = await signInWithMicrosoft(request);
  } catch (err) {
    unstable_rethrow(err);
    console.error("[auth:microsoft] sign-in failed", unexpectedErrorKind(err));
    response = redirectToLogin(getPublicOrigin(request), "auth_failed", rememberedReturnTo(request));
    response.cookies.delete(MS_STATE_COOKIE);
  }
  response.cookies.delete(MS_AUTHORITY_COOKIE);
  return forgetReturnTo(response);
}
