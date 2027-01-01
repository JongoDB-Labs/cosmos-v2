/**
 * Where an authorization code may be sent. PURE.
 *
 * A code goes only to an https address, to the person's own machine (RFC 8252
 * loopback), or to a desktop app that opens its own links (§7.1, the few named
 * below), and only to one the client registered. The match is exact,
 * with one exception the RFC requires (§7.3): a loopback address matches on
 * any port, because a desktop client listens on whichever port is free.
 * Claude Code registers `http://localhost/callback` and then asks for
 * `http://localhost:54321/callback`.
 */
/**
 * Desktop apps that take the answer through a link of their own, by that link's
 * whole address, compared character for character. Never by scheme: an app's
 * other links do other things (Cursor's `anysphere.cursor-deeplink` installs
 * servers), and a scheme like `javascript:` runs something. Any app on a
 * computer can claim a scheme, so the answer may reach the wrong one; it is no
 * use to an app that didn't start the request, which has no PKCE verifier for
 * it. PKCE protects only a flow the real app started: one that another app
 * began is that app's to finish. Add one only from its maker's own word.
 */
const APP_CALLBACKS: ReadonlyMap<string, string> = new Map([["cursor://anysphere.cursor-mcp/oauth/callback", "Cursor"]]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(uri: string): URL | null {
  if (uri.length > 2000 || /[\s\\\x00-\x1f\x7f]/.test(uri)) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.username || url.password || uri.includes("#")) return null;
  return url;
}

export function isLoopbackRedirect(uri: string): boolean {
  const url = parse(uri);
  return url !== null && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/** The desktop app this address is the callback of, or null for any other address. */
export const appForRedirect = (uri: string): string | null => APP_CALLBACKS.get(uri) ?? null;

/** May a client register this address at all? */
export function isAllowedRedirectUri(uri: string): boolean {
  const url = parse(uri);
  if (!url) return false;
  return url.protocol === "https:" || isLoopbackRedirect(uri) || appForRedirect(uri) !== null;
}

/** Is `requested` one of the client's registered addresses? */
export function redirectUriRegistered(registered: readonly string[], requested: string): boolean {
  if (!isAllowedRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  if (!isLoopbackRedirect(requested)) return false;
  const want = parse(requested)!;
  return registered.some((r) => {
    if (!isLoopbackRedirect(r)) return false;
    const have = parse(r)!;
    return have.hostname === want.hostname && have.pathname === want.pathname && have.search === want.search;
  });
}

/** What the consent screen says about where the person is sent next. */
export function redirectHost(uri: string): string {
  const url = parse(uri);
  return url ? url.host : "";
}

/** `uri` with the response parameters added, keeping any query it already has. */
export function withResponseParams(uri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  return url.toString();
}
