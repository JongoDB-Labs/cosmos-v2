import { NextResponse } from "next/server";
import { NO_STORE, OAuthError, oauthErrorResponse } from "@/lib/auth/oauth/error";
import { exchangeCode, refresh } from "@/lib/auth/oauth/grants.server";
import { oauthRateLimited, readForm, required } from "@/lib/auth/oauth/http";

/** RFC 6749 §3.2: a code, or a refresh token, for tokens. Reads no cookie. */
export async function POST(request: Request) {
  const limited = oauthRateLimited(request, "token");
  if (limited) return limited;
  try {
    const param = await readForm(request);
    const grantType = required(param("grant_type"), "grant_type");
    const clientId = required(param("client_id"), "client_id");
    const resource = param("resource");
    if (grantType === "authorization_code") {
      return NextResponse.json(await exchangeCode({
        code: required(param("code"), "code"),
        clientId, resource,
        redirectUri: required(param("redirect_uri"), "redirect_uri"),
        codeVerifier: required(param("code_verifier"), "code_verifier"),
      }), { headers: NO_STORE });
    }
    if (grantType === "refresh_token") {
      return NextResponse.json(await refresh({
        refreshToken: required(param("refresh_token"), "refresh_token"), clientId, resource,
      }), { headers: NO_STORE });
    }
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  } catch (e) {
    return oauthErrorResponse(e);
  }
}
