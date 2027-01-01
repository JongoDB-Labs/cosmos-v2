import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getPublicOrigin } from "@/lib/auth/public-url";
import { resolveClient } from "@/lib/auth/oauth/clients.server";
import { OAuthError } from "@/lib/auth/oauth/error";
import { mcpResource, tooManyRequests } from "@/lib/auth/oauth/http";
import { isLoopbackRedirect, redirectUriRegistered, withResponseParams } from "@/lib/auth/oauth/redirect-uri";
import { DEFAULT_SCOPES, parseScope } from "@/lib/auth/oauth/scopes";
import { isS256Challenge, REQUEST_SECONDS } from "@/lib/auth/oauth/tokens";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

/**
 * Where an app sends a person to connect it. Checks the request, keeps it, and
 * goes to the consent page, which asks them to sign in first if they need to.
 * Nothing is granted here, and no session is read.
 *
 * A problem goes back to the app only when the app is on this computer.
 * Anyone can register a client with any https address, so redirecting there
 * before a person has agreed to anything would let a link to Cosmos send
 * people anywhere (RFC 9700 §4.11.2). Those problems are shown here instead.
 */
export async function GET(request: NextRequest) {
  const limited = tooManyRequests(request, "authorize");
  if (limited) return limited;
  const q = request.nextUrl.searchParams;
  const one = (name: string) => {
    const all = q.getAll(name);
    if (all.length > 1) throw new OAuthError("invalid_request", `${name} was sent more than once.`);
    return all[0] || null;
  };
  const origin = getPublicOrigin(request);
  let back: { uri: string; state: string | null } | null = null;
  try {
    const clientId = one("client_id");
    const redirectUri = one("redirect_uri");
    if (!clientId || !redirectUri) throw new OAuthError("invalid_request", "client_id and redirect_uri are required.");
    const client = await resolveClient(clientId);
    if (!redirectUriRegistered(client.redirectUris, redirectUri)) {
      throw new OAuthError("invalid_request", "redirect_uri isn't one this app registered.");
    }
    back = { uri: redirectUri, state: q.get("state") };

    const state = one("state");
    if (state !== null && state.length > 2000) throw new OAuthError("invalid_request", "state is too long.");
    if (one("response_type") !== "code") throw new OAuthError("unsupported_response_type", "Use response_type=code.");
    const challenge = one("code_challenge");
    if (one("code_challenge_method") !== "S256" || !challenge || !isS256Challenge(challenge)) {
      throw new OAuthError("invalid_request", "PKCE with code_challenge_method=S256 is required.");
    }
    const resource = one("resource") ?? mcpResource(origin);
    if (resource !== mcpResource(origin)) throw new OAuthError("invalid_target", `resource must be ${mcpResource(origin)}.`);
    const scope = one("scope");
    const scopes = scope === null ? [...DEFAULT_SCOPES] : parseScope(scope);

    const kept = await client.save();
    await prisma.oAuthAuthorizationRequest.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    const row = await prisma.oAuthAuthorizationRequest.create({
      data: {
        clientId: kept.id, redirectUri, scopes, state, codeChallenge: challenge, resource,
        expiresAt: new Date(Date.now() + REQUEST_SECONDS * 1000),
      },
      select: { id: true },
    });
    return NextResponse.redirect(`${origin}/oauth/consent/${row.id}`, { status: 302, headers: NO_STORE });
  } catch (e) {
    const err = e instanceof OAuthError ? e : new OAuthError("server_error", "Something went wrong. Try again.");
    if (!(e instanceof OAuthError)) console.error("[oauth] authorize failed:", e instanceof Error ? e.name : "unknown error");
    if (back && isLoopbackRedirect(back.uri)) {
      return NextResponse.redirect(
        withResponseParams(back.uri, { error: err.code, error_description: err.message, state: back.state, iss: origin }),
        { status: 302, headers: NO_STORE },
      );
    }
    // Plain text: what the app sent is never echoed, and there is nothing to style.
    return new NextResponse(`This app can't connect to Cosmos.\n\n${err.message}\n`, {
      status: err.code === "server_error" ? 500 : 400,
      headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}
