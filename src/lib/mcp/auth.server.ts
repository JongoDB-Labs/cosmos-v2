/**
 * Who is calling the MCP endpoint. A bearer in the Authorization header, and
 * nothing else: an OAuth access token issued for this address, or an API key
 * carrying the `mcp` scope. Never the session cookie.
 */
import { prisma } from "@/lib/db/client";
import { scopeMask, verifyApiKeyHeader } from "@/lib/auth/api-key";
import { effectiveScopes } from "@/lib/auth/api-key-scopes";
import { classifyBearer, parseKeyToken } from "@/lib/auth/bearer";
import { verifyAccessToken } from "@/lib/auth/oauth/grants.server";
import { DEFAULT_SCOPES, isReadScope, MCP_SCOPE } from "@/lib/auth/oauth/scopes";
import { loadApiAccess, type OrgAccess } from "@/lib/auth/oauth/settings.server";
import { splitToken } from "@/lib/auth/oauth/tokens";
import type { AuthContext } from "@/lib/rbac/check";

export interface McpSession {
  ctx: AuthContext;
  access: OrgAccess;
  credential: { kind: "oauth" | "api_key"; id: string; client: string };
}

export type McpRefusal = { status: 401 | 403; error: string; message: string };

const INVALID: McpRefusal = { status: 401, error: "invalid_token", message: "This access has ended or expired. Connect again." };
const OFF: McpRefusal = {
  status: 403, error: "mcp_disabled_for_org",
  message: "This organization doesn't allow connected apps. An admin can turn them on in Settings, under Connected Apps.",
};
const NOT_LISTED: McpRefusal = { status: 403, error: "client_not_allowed", message: "This organization doesn't allow this app." };
const ADDRESS: McpRefusal = { status: 403, error: "ip_not_allowed", message: "This organization doesn't allow connections from your network." };

export async function authenticateMcp(headers: Headers, resource: string): Promise<McpSession | McpRefusal> {
  const authorization = headers.get("authorization");
  switch (classifyBearer(authorization)) {
    case "oauth_access": {
      const token = authorization!.trim().replace(/^Bearer\s+/, "");
      const v = await verifyAccessToken(token, resource, headers);
      if (v.refusal === null) {
        return { ctx: v.ctx, access: v.access, credential: { kind: "oauth", id: v.grant.id, client: v.grant.clientName } };
      }
      // Said plainly only to someone holding a real token for this address.
      if (v.refusal === "org_off") return OFF;
      if (v.refusal === "client_not_allowed") return NOT_LISTED;
      if (v.refusal === "ip") return ADDRESS;
      return INVALID;
    }
    case "api_key":
      return apiKeySession(headers, authorization!);
    default:
      return { status: 401, error: "unauthorized", message: "Connect this app to Cosmos to continue." };
  }
}

/** A key names no org, only a prefix unique within one, so each org holding that prefix is asked. */
async function apiKeySession(headers: Headers, authorization: string): Promise<McpSession | McpRefusal> {
  const prefix = parseKeyToken(authorization)!.prefix;
  const keys = await prisma.apiKey.findMany({ where: { prefix }, select: { id: true, name: true, orgId: true }, take: 5 });
  for (const key of keys) {
    const rest = await verifyApiKeyHeader(authorization, key.orgId, headers);
    if (!rest) continue;
    const ctx = atMcp(rest);
    if (!ctx.scopes?.includes(MCP_SCOPE)) {
      return { status: 403, error: "insufficient_scope", message: "This API key doesn't have the mcp scope." };
    }
    const access = await loadApiAccess(key.orgId);
    if (!access?.mcpServerEnabled) return OFF;
    // The allowlist names apps. A key isn't one, so where only listed apps may
    // connect, a key can't be the way round it.
    if (access.clientAllowlistOnly) return NOT_LISTED;
    return {
      ctx: access.mcpWritesEnabled ? ctx : readOnly(ctx), access,
      credential: { kind: "api_key", id: key.id, client: key.name },
    };
  }
  return INVALID;
}

/** A key's context here, where its MCP-only scopes count: still its maker's own permissions, narrowed. */
function atMcp(ctx: AuthContext): AuthContext {
  return { ...ctx, viaMcp: true, permissions: (ctx.ownerPermissions ?? ctx.permissions) & scopeMask(ctx.scopes ?? [], { viaMcp: true }) };
}

/** The same context with every scope that writes taken away, permissions included. */
export function readOnly(ctx: AuthContext): AuthContext {
  // items:write also carries plain reading, which must survive; no other reading comes unasked.
  const held = ctx.scopes ?? [];
  const scopes = [...new Set([...held, ...(effectiveScopes(held).has("read") ? ["read"] : [])])].filter(isReadScope);
  const mask = scopeMask(scopes, { viaMcp: true });
  return {
    ...ctx, scopes,
    permissions: ctx.permissions & mask, basePermissions: ctx.basePermissions & mask,
    unrestrictedBasePermissions: (ctx.unrestrictedBasePermissions ?? ctx.basePermissions) & mask,
  };
}

/**
 * The refusal as a response. A 401 points at the metadata that starts an OAuth
 * client on connecting (RFC 9728 §5.1).
 */
export function refusalResponse(r: McpRefusal, origin: string, path: string): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (r.status === 401) {
    const parts = [
      `resource_metadata="${origin}/.well-known/oauth-protected-resource${path}"`,
      `scope="${DEFAULT_SCOPES.join(" ")}"`,
      ...(r.error === "invalid_token" ? [`error="invalid_token"`] : []),
    ];
    headers.set("WWW-Authenticate", `Bearer ${parts.join(", ")}`);
  }
  return Response.json({ error: r.error, error_description: r.message }, { status: r.status, headers });
}

/** The token string itself, for the id the SDK wants: never logged or passed on. */
export const tokenLabel = (authorization: string | null) =>
  splitToken((authorization ?? "").replace(/^Bearer\s+/, ""))?.prefix ?? "key";
