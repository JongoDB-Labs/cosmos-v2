import { clientIpForRecords } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit/bucket";
import { NextResponse } from "next/server";
import { NO_STORE, OAuthError } from "./error";

/** The address tokens for the MCP server are bound to (RFC 8707). */
export const mcpResource = (origin: string) => `${origin}/api/mcp`;

const LIMITS = {
  authorize: { capacity: 30, refillPerSecond: 0.5 },
  token: { capacity: 60, refillPerSecond: 1 },
  register: { capacity: 10, refillPerSecond: 10 / 3600 },
} as const;

/** One bucket per client address and endpoint. A 429 when it is empty, else null. */
export function oauthRateLimited(request: Request, endpoint: keyof typeof LIMITS): NextResponse | null {
  const r = rateLimit(`oauth:${endpoint}|ip:${clientIpForRecords(request.headers) ?? "anon"}`, LIMITS[endpoint]);
  if (r.allowed) return null;
  return NextResponse.json(
    { error: "temporarily_unavailable", error_description: "Too many requests. Try again shortly." },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(r.retryAfter) } },
  );
}

/** The form body the token and revocation endpoints take. A repeated parameter is refused (RFC 6749 §3.2). */
export async function readForm(request: Request): Promise<(name: string) => string | null> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    throw new OAuthError("invalid_request", "Send the parameters as application/x-www-form-urlencoded.");
  }
  const text = await request.text();
  if (text.length > 10_000) throw new OAuthError("invalid_request", "The request is too large.");
  const form = new URLSearchParams(text);
  return (name) => {
    const all = form.getAll(name);
    if (all.length > 1) throw new OAuthError("invalid_request", `${name} was sent more than once.`);
    return all[0] || null;
  };
}

export function required(value: string | null, name: string): string {
  if (value === null) throw new OAuthError("invalid_request", `${name} is missing.`);
  return value;
}
