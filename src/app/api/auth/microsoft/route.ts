import { NextResponse, type NextRequest } from "next/server";
import crypto from "node:crypto";
import { rateLimit, getRateLimitKey } from "@/lib/rate-limit/bucket";
import { getPublicOrigin } from "@/lib/auth/public-url";
import {
  MS_AUTHORITY_COOKIE,
  MS_STATE_COOKIE,
  microsoftAuthority,
  microsoftAuthorizeUrl,
  microsoftRedirectUri,
} from "@/lib/auth/microsoft";
import { getProviderConfig } from "@/lib/auth/provider-config";
import { CONNECT_COOKIE } from "@/lib/auth/connect-sign-in";
import { RETURN_TO_PARAM, loginUrl, rememberReturnTo } from "@/lib/auth/return-to";

/** Begin Microsoft (Entra ID) sign-in: stash a CSRF state cookie and redirect
 *  to the Microsoft authorize endpoint. Creds come from the vault-backed
 *  provider config (set in /admin), not env. */
export async function GET(request: NextRequest) {
  const origin = getPublicOrigin(request);
  const returnTo = request.nextUrl.searchParams.get(RETURN_TO_PARAM);

  const cfg = await getProviderConfig("microsoft");
  if (!cfg || !cfg.enabled) {
    return NextResponse.redirect(loginUrl(origin, { error: "ms_not_configured", returnTo }));
  }

  const rl = rateLimit(getRateLimitKey(request, "auth.start"), {
    capacity: 15,
    refillPerSecond: 1,
  });
  if (!rl.allowed) {
    return NextResponse.redirect(loginUrl(origin, { error: "rate_limited", returnTo }));
  }

  const state = crypto.randomBytes(16).toString("hex");
  // `organizations` when partner directories are listed (each person signs in
  // at their home directory); otherwise the pinned tenant, as before.
  const authority = microsoftAuthority(cfg);
  const authUrl = microsoftAuthorizeUrl({
    clientId: cfg.clientId,
    tenant: authority,
    state,
    redirectUri: microsoftRedirectUri(request),
  });

  const response = NextResponse.redirect(authUrl);
  const cookie = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 5 * 60,
    secure: process.env.NODE_ENV === "production",
  };
  response.cookies.set(MS_STATE_COOKIE, state, cookie);
  // The callback exchanges the code at the same authority.
  response.cookies.set(MS_AUTHORITY_COOKIE, `${state}:${authority}:signin`, cookie);
  // A sign-in, not a connect: drop any connect request left from an abandoned
  // round trip (its state would not match anyway).
  response.cookies.delete(CONNECT_COOKIE);
  // Where to land once the callback has signed the visitor in.
  rememberReturnTo(response, request);
  return response;
}
