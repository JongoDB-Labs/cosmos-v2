// src/lib/ai/executors/nango.ts
//
// Nango connector EXECUTOR — the COMMERCIAL-ONLY unified-API path. It routes the
// agent's Nango tool calls through the in-boundary Nango client wrapper
// (src/lib/integrations/nango.ts), ORG-SCOPED (every call acts only as the caller's
// org connection — the connection id is derived from orgId, never the caller).
//
// ── D5 GOV-BLOCK, LAYER 3 (the executor's own hard gate) ────────────────────────
// This is the LAST in-code layer before the broker. Even though a gov tenant's model
// never sees these tools (L1) and dispatch refuses them (L2), the executor ALSO
// hard-checks `tenantClass !== "gov"` at the TOP of every entry and refuses
// otherwise — defense in depth: if any future caller reached here for a gov tenant,
// the broker is still never touched. The refusal returns a graceful (model-safe)
// error AND is audited via the registry's L2 path for any normal call; this layer is
// the backstop for a DIRECT executor call (e.g. a test/forged invocation) that
// bypassed the registry.
//
// ── Egress ─────────────────────────────────────────────────────────────────────
// Nango tool results have NO per-entity egress mapping (commercial-only; the gov case
// is blocked anyway). For a commercial tenant (below FOUO) they flow FULL; the
// marking-DLP tripwire in the chokepoint still applies. The executor returns proxied
// API data + allowlisted connection fields ONLY — never the secret key or raw creds.

import {
  nangoEnabled,
  listConnections,
  getConnection,
  nangoProxy,
  type NangoMethod,
} from "@/lib/integrations/nango";
import type { ConnectorToolContext } from "../connectors/types";

type ToolArgs = Record<string, unknown>;

/** The model-safe refusal returned if a gov tenant ever reaches this executor (L3). */
const GOV_REFUSAL = {
  error:
    "This connector (Nango unified-API breadth) is commercial-only and is not available to this tenant.",
} as const;

const NOT_CONFIGURED = {
  error:
    "The unified-connector engine (Nango) is not configured for this deployment.",
} as const;

const PROVIDER_REQUIRED = { error: "provider is required (the Nango integration id, e.g. 'hubspot')." } as const;
const PROVIDER_INVALID = {
  error: "provider must be a Nango integration id: letters, digits, '-' or '_' only.",
} as const;
const ENDPOINT_REQUIRED = {
  error: "endpoint is required (the provider-relative API path, e.g. '/v3/objects/contacts').",
} as const;
const ENDPOINT_INVALID = {
  error: "endpoint must be a plain provider path starting with '/' (no '..', encoded dots or slashes, doubled slashes, a backslash, '#', '@', a scheme or control characters).",
} as const;
const READ_METHOD_ONLY = {
  error: "nango_proxy_read only sends GET. Use nango_proxy_write to change data.",
} as const;
const WRITE_METHOD_ONLY = {
  error: "nango_proxy_write needs a method of POST, PUT, PATCH or DELETE. Use nango_proxy_read to read.",
} as const;
const READ_NOT_ALLOWED = {
  error: "Reading this provider through Nango is not enabled yet: no endpoint allowlist exists for it.",
} as const;

/** Coerce an arg to a non-empty string, or undefined. */
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * A provider id is used to build Nango API paths (`/connection/<id>`, the
 * connection id `<orgId>:<provider>`), so it must not carry path syntax.
 */
const PROVIDER_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Is `endpoint` a plain provider path? The SDK joins it onto `<host>/proxy`, and the
 * built URL must stay under `/proxy/`: dot segments, encoded dots or slashes, doubled
 * slashes and the like are refused.
 */
export function isSafeProxyEndpoint(endpoint: string, host: string | undefined): boolean {
  if (!endpoint.startsWith("/") || endpoint.startsWith("//")) return false;

  if (/[\u0000-\u001f\u007f\\#@]/.test(endpoint)) return false;
  if (endpoint.includes("..") || endpoint.includes("//")) return false;
  if (/%(2e|2f|5c|00)/i.test(endpoint)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(endpoint.slice(1))) return false;
  // Backstop: build the URL as the SDK does and require it to stay under /proxy/.
  if (!host) return false;
  try {
    const base = new URL(host);
    const basePath = base.pathname.replace(/\/+$/, "");
    const built = new URL(`${host.replace(/\/+$/, "")}/proxy${endpoint}`);
    return built.origin === base.origin && built.pathname.startsWith(`${basePath}/proxy/`);
  } catch {
    return false;
  }
}

/**
 * Per-provider endpoint allowlist for nango_proxy_read. Empty on purpose: some
 * provider APIs change data on a GET, so reads stay refused until a provider's
 * read-only endpoints are listed here.
 */
export const NANGO_READ_ALLOWLIST: Readonly<Record<string, readonly RegExp[]>> = {};

function readAllowed(provider: string, endpoint: string): boolean {
  const rules = Object.hasOwn(NANGO_READ_ALLOWLIST, provider) ? NANGO_READ_ALLOWLIST[provider] : undefined;
  return Boolean(rules?.some((re) => re.test(endpoint)));
}

/** Fields of a Nango connection that are safe to hand to the model. Never credentials. */
const CONNECTION_FIELDS = ["provider_config_key", "provider", "connection_id", "created_at", "created", "errors"] as const;

function pickConnection(c: unknown): Record<string, unknown> | unknown {
  if (!c || typeof c !== "object" || Array.isArray(c)) return c;
  const rec = c as Record<string, unknown>;
  if (typeof rec.error === "string") return { error: rec.error };
  const out: Record<string, unknown> = {};
  for (const k of CONNECTION_FIELDS) if (k in rec) out[k] = rec[k];
  return out;
}

function pickConnections(res: unknown): unknown {
  if (!res || typeof res !== "object" || Array.isArray(res)) return res;
  const rec = res as Record<string, unknown>;
  if (typeof rec.error === "string") return { error: rec.error };
  const list = Array.isArray(rec.connections) ? rec.connections : [];
  return { connections: list.map(pickConnection) };
}

type ProxyCheck = { provider: string; endpoint: string } | { error: string };

function checkProxyArgs(args: ToolArgs): ProxyCheck {
  const provider = str(args.provider);
  const endpoint = str(args.endpoint);
  if (!provider) return PROVIDER_REQUIRED;
  if (!PROVIDER_RE.test(provider)) return PROVIDER_INVALID;
  if (!endpoint) return ENDPOINT_REQUIRED;
  if (!isSafeProxyEndpoint(endpoint, process.env.NANGO_HOST)) return ENDPOINT_INVALID;
  return { provider, endpoint };
}

function params(v: unknown): Record<string, string | number | string[] | number[]> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, string | number | string[] | number[]>)
    : undefined;
}

/**
 * Dispatch a Nango tool call. Returns `null` if `name` is not a Nango tool (so a
 * parent dispatcher could fall through — though the registry only ever calls this for
 * names this connector owns). EVERY branch enforces the L3 gov hard-check FIRST.
 */
export async function executeNangoTool(
  name: string,
  args: ToolArgs,
  ctx: ConnectorToolContext,
): Promise<unknown | null> {
  if (!NANGO_TOOL_NAMES.has(name)) return null;

  // ── L3: gov hard-refusal, BEFORE any wrapper call ──────────────────────────────
  // Fail closed: refuse for gov OR an absent class (the registry threads commercial
  // through for a legit commercial call; absence here means a non-tenant-scoped
  // direct call, which must not reach the broker).
  if (ctx.tenantClass !== "commercial") {
    return GOV_REFUSAL;
  }

  if (!nangoEnabled()) return NOT_CONFIGURED;

  switch (name) {
    case "nango_list_connections":
      // The org's connected providers: allowlisted fields only, never credentials.
      return pickConnections(await listConnections(ctx.orgId));

    case "nango_get_connection": {
      const provider = str(args.provider);
      if (!provider) return PROVIDER_REQUIRED;
      if (!PROVIDER_RE.test(provider)) return PROVIDER_INVALID;
      return pickConnection(await getConnection(ctx.orgId, provider));
    }

    case "nango_proxy_read": {
      const m = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
      if (m !== "GET") return READ_METHOD_ONLY;
      const checked = checkProxyArgs(args);
      if ("error" in checked) return checked;
      if (!readAllowed(checked.provider, checked.endpoint)) return READ_NOT_ALLOWED;
      return nangoProxy(ctx.orgId, checked.provider, {
        method: "GET",
        endpoint: checked.endpoint,
        params: params(args.params),
      });
    }

    case "nango_proxy_write": {
      const m = typeof args.method === "string" ? args.method.toUpperCase() : "";
      if (m !== "POST" && m !== "PUT" && m !== "PATCH" && m !== "DELETE") return WRITE_METHOD_ONLY;
      const checked = checkProxyArgs(args);
      if ("error" in checked) return checked;
      return nangoProxy(ctx.orgId, checked.provider, {
        method: m as NangoMethod,
        endpoint: checked.endpoint,
        params: params(args.params),
        data: args.data,
      });
    }

    default:
      return null;
  }
}

/** Names of all Nango tools — for O(1) membership + the registry's tool-name set. */
export const NANGO_TOOL_NAMES: ReadonlySet<string> = new Set([
  "nango_list_connections",
  "nango_get_connection",
  "nango_proxy_read",
  "nango_proxy_write",
]);
