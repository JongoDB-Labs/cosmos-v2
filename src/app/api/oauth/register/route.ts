import { NextResponse } from "next/server";
import { registerClient } from "@/lib/auth/oauth/clients.server";
import { NO_STORE, OAuthError, oauthErrorResponse } from "@/lib/auth/oauth/error";
import { oauthRateLimited } from "@/lib/auth/oauth/http";

/**
 * RFC 7591, for apps that can't use a metadata document as their client_id
 * yet. It hands out an id and nothing else: access needs a person's approval.
 */
export async function POST(request: Request) {
  const limited = oauthRateLimited(request, "register");
  if (limited) return limited;
  try {
    const text = await request.text();
    if (text.length > 20_000) throw new OAuthError("invalid_client_metadata", "The request is too large.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new OAuthError("invalid_client_metadata", "The body must be JSON.");
    }
    return NextResponse.json(await registerClient(body), { status: 201, headers: NO_STORE });
  } catch (e) {
    return oauthErrorResponse(e);
  }
}
