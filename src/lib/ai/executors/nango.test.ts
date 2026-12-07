// @vitest-environment node
//
// Nango EXECUTOR — D5 gov-block LAYER 3 (the executor's own hard gate) + the
// commercial happy path. The in-boundary wrapper (@/lib/integrations/nango) is fully
// mocked — no network, no broker. Proves:
//   - L3: a gov (or class-absent) ctx is REFUSED at the TOP, BEFORE any wrapper call;
//   - commercial: each tool forwards ORG-SCOPED to the right wrapper helper;
//   - graceful "not configured" when nangoEnabled() is false;
//   - required-arg validation; unknown name → null.
import { describe, it, expect, vi, beforeEach } from "vitest";

const wrapper = vi.hoisted(() => ({
  nangoEnabled: vi.fn(),
  listConnections: vi.fn(),
  getConnection: vi.fn(),
  nangoProxy: vi.fn(),
  resolveOrgConnection: vi.fn(),
}));
vi.mock("@/lib/integrations/nango", () => wrapper);

import { executeNangoRead, executeNangoTool, isSafeProxyEndpoint, NANGO_TOOL_NAMES } from "./nango";
import type { ReadAllowlist } from "./nango-read-allowlist";

const ORG = "org-1";
const USER = "user-1";

beforeEach(() => {
  vi.clearAllMocks();
  wrapper.nangoEnabled.mockReturnValue(true);
  process.env.NANGO_HOST = "http://nango.internal:3003";
});

describe("L3 — executor hard-refuses a gov (or class-absent) tenant BEFORE any wrapper call", () => {
  it("refuses every nango tool for a gov ctx, never touching the wrapper", async () => {
    for (const name of NANGO_TOOL_NAMES) {
      const res = (await executeNangoTool(name, { provider: "hubspot", endpoint: "/x" }, { orgId: ORG, userId: USER, tenantClass: "gov" })) as { error?: string };
      expect(res.error).toMatch(/commercial-only|not available/i);
    }
    expect(wrapper.listConnections).not.toHaveBeenCalled();
    expect(wrapper.getConnection).not.toHaveBeenCalled();
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
    expect(wrapper.resolveOrgConnection).not.toHaveBeenCalled();
    expect(wrapper.nangoEnabled).not.toHaveBeenCalled(); // refused before the enabled check too
  });

  it("FAIL-CLOSED: refuses when tenantClass is ABSENT", async () => {
    const res = (await executeNangoTool("nango_list_connections", {}, { orgId: ORG, userId: USER })) as { error?: string };
    expect(res.error).toMatch(/commercial-only|not available/i);
    expect(wrapper.listConnections).not.toHaveBeenCalled();
  });
});

describe("commercial path — forwards org-scoped to the wrapper", () => {
  const commCtx = { orgId: ORG, userId: USER, tenantClass: "commercial" as const };

  it("nango_list_connections → listConnections(orgId)", async () => {
    wrapper.listConnections.mockResolvedValue({ connections: [] });
    await executeNangoTool("nango_list_connections", {}, commCtx);
    expect(wrapper.listConnections).toHaveBeenCalledWith(ORG);
  });

  it("nango_get_connection → getConnection(orgId, provider); requires provider", async () => {
    wrapper.getConnection.mockResolvedValue({ connection_id: "x" });
    await executeNangoTool("nango_get_connection", { provider: "hubspot" }, commCtx);
    expect(wrapper.getConnection).toHaveBeenCalledWith(ORG, "hubspot");

    const missing = (await executeNangoTool("nango_get_connection", {}, commCtx)) as { error?: string };
    expect(missing.error).toMatch(/provider is required/i);
  });

  it("nango_proxy_write → nangoProxy(orgId, provider, {method, endpoint, params, data})", async () => {
    wrapper.nangoProxy.mockResolvedValue({ success: true, status: 201, data: { id: 1 } });
    await executeNangoTool(
      "nango_proxy_write",
      { provider: "hubspot", endpoint: "/v3/objects/contacts", method: "post", params: { limit: 5 }, data: { a: 1 } },
      commCtx,
    );
    expect(wrapper.nangoProxy).toHaveBeenCalledWith(ORG, "hubspot", {
      method: "POST",
      endpoint: "/v3/objects/contacts",
      params: { limit: 5 },
      data: { a: 1 },
    });
  });

  it("both proxy tools validate provider + endpoint", async () => {
    for (const name of ["nango_proxy_read", "nango_proxy_write"]) {
      const m = name === "nango_proxy_write" ? "POST" : "GET";
      expect(((await executeNangoTool(name, { endpoint: "/x", method: m }, commCtx)) as { error?: string }).error).toMatch(/provider is required/i);
      expect(((await executeNangoTool(name, { provider: "hubspot", method: m }, commCtx)) as { error?: string }).error).toMatch(/endpoint is required/i);
    }
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("graceful 'not configured' when Nango is disabled (commercial)", async () => {
    wrapper.nangoEnabled.mockReturnValue(false);
    const res = (await executeNangoTool("nango_list_connections", {}, commCtx)) as { error?: string };
    expect(res.error).toMatch(/not configured/i);
    expect(wrapper.listConnections).not.toHaveBeenCalled();
    const read = (await executeNangoTool("nango_proxy_read", { provider: "hubspot", endpoint: "/crm/v3/owners" }, commCtx)) as { error?: string };
    expect(read.error).toMatch(/not configured/i);
    expect(wrapper.resolveOrgConnection).not.toHaveBeenCalled();
  });

  it("unknown tool name → null (not a nango tool)", async () => {
    expect(await executeNangoTool("totally_unknown", {}, commCtx)).toBeNull();
  });
});

describe("connection fields: credentials never reach the result", () => {
  const commCtx = { orgId: ORG, userId: USER, tenantClass: "commercial" as const };
  const secretConn = {
    id: 7,
    connection_id: `${ORG}:hubspot`,
    provider_config_key: "hubspot",
    provider: "hubspot",
    created_at: "2026-01-01T00:00:00Z",
    errors: [],
    credentials: { type: "OAUTH2", access_token: "tok-SECRET", refresh_token: "ref-SECRET", raw: { access_token: "tok-SECRET" } },
    connection_config: { client_secret: "cs-SECRET" },
    metadata: { api_key: "key-SECRET" },
  };

  it("nango_get_connection returns only the allowlisted fields", async () => {
    wrapper.getConnection.mockResolvedValue(secretConn);
    const res = await executeNangoTool("nango_get_connection", { provider: "hubspot" }, commCtx);
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/SECRET|credentials|access_token|refresh_token|client_secret|api_key/);
    expect(res).toEqual({ provider_config_key: "hubspot", provider: "hubspot", connection_id: `${ORG}:hubspot`, created_at: "2026-01-01T00:00:00Z", errors: [] });
  });

  it("nango_list_connections returns only the allowlisted fields of each connection", async () => {
    wrapper.listConnections.mockResolvedValue({ connections: [secretConn, secretConn] });
    const res = await executeNangoTool("nango_list_connections", {}, commCtx);
    expect(JSON.stringify(res)).not.toMatch(/SECRET|credentials|access_token/);
    expect((res as { connections: unknown[] }).connections).toHaveLength(2);
  });

  it("a wrapper error passes through as a plain error", async () => {
    wrapper.getConnection.mockResolvedValue({ error: "Not connected: x" });
    expect(await executeNangoTool("nango_get_connection", { provider: "hubspot" }, commCtx)).toEqual({ error: "Not connected: x" });
  });
});

describe("proxy split: read is GET-only and fails closed; write needs a write method", () => {
  const commCtx = { orgId: ORG, userId: USER, tenantClass: "commercial" as const };
  beforeEach(() => {
    process.env.NANGO_HOST = "http://nango.internal:3003";
  });

  it("nango_proxy_read refuses POST/PUT/PATCH/DELETE/HEAD before the SDK is called", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "post"]) {
      const res = (await executeNangoTool("nango_proxy_read", { provider: "hubspot", endpoint: "/v3/x", method }, commCtx)) as { error?: string };
      expect(res.error, method).toMatch(/only sends GET/);
    }
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("nango_proxy_read refuses a connected provider type that has no allowlist entry", async () => {
    wrapper.resolveOrgConnection.mockResolvedValue({ connectionId: "c1", provider: "salesforce" });
    const res = (await executeNangoTool("nango_proxy_read", { provider: "hubspot", endpoint: "/crm/v3/owners" }, commCtx)) as { error?: string };
    expect(res.error).toBe("This endpoint is not on the approved read list for this provider.");
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("nango_proxy_write refuses a missing, GET or HEAD method", async () => {
    for (const method of [undefined, "GET", "HEAD", "get"]) {
      const res = (await executeNangoTool("nango_proxy_write", { provider: "hubspot", endpoint: "/v3/x", method }, commCtx)) as { error?: string };
      expect(res.error, String(method)).toMatch(/POST, PUT, PATCH or DELETE/);
    }
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });
});

describe("endpoint and provider stay inside /proxy/", () => {
  const commCtx = { orgId: ORG, userId: USER, tenantClass: "commercial" as const };
  beforeEach(() => {
    process.env.NANGO_HOST = "http://nango.internal:3003";
  });

  const BAD_ENDPOINTS = [
    "../connection/x",
    "/../connection/x",
    "/%2e%2e/connection/x",
    "/%2E%2E/connection/x",
    "/a/%2fconnection",
    "/a/%5C..",
    "//evil.example/x",
    "/a//b",
    "/a\\..\\connection",
    "/a#frag",
    "/a@evil",
    "/a\u0000b",
    "/http://evil/x",
    "v3/no-leading-slash",
  ];

  it("a traversal or odd endpoint is refused in the write tool before the SDK call", async () => {
    for (const endpoint of BAD_ENDPOINTS) {
      const res = (await executeNangoTool("nango_proxy_write", { provider: "hubspot", endpoint, method: "POST" }, commCtx)) as { error?: string };
      expect(res.error, endpoint).toMatch(/plain provider path/);
    }
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("a traversal endpoint is refused in the read tool too", async () => {
    const res = (await executeNangoTool("nango_proxy_read", { provider: "hubspot", endpoint: "/%2e%2e/connection/x" }, commCtx)) as { error?: string };
    expect(res.error).toMatch(/plain provider path/);
  });

  it("a provider with path syntax is refused in every tool that takes one", async () => {
    const bad = `x/../${"11111111-2222-3333-4444-555555555555"}:hubspot`;
    for (const [name, extra] of [
      ["nango_get_connection", {}],
      ["nango_proxy_read", { endpoint: "/v3/x" }],
      ["nango_proxy_write", { endpoint: "/v3/x", method: "POST" }],
    ] as const) {
      const res = (await executeNangoTool(name, { provider: bad, ...extra }, commCtx)) as { error?: string };
      expect(res.error, name).toMatch(/provider must be/);
    }
    expect(wrapper.getConnection).not.toHaveBeenCalled();
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("isSafeProxyEndpoint keeps a host base path (built URL must stay under <base>/proxy/)", () => {
    expect(isSafeProxyEndpoint("/v3/objects", "https://h.example/nango")).toBe(true);
    expect(isSafeProxyEndpoint("/v3/objects", "https://h.example")).toBe(true);
    expect(isSafeProxyEndpoint("/v3/objects", undefined)).toBe(false);
  });
});

describe("nango_proxy_read: approved endpoints only, through the org's own connection", () => {
  const commCtx = { orgId: ORG, userId: USER, tenantClass: "commercial" as const };
  const OK_ARGS = { provider: "hubspot", endpoint: "/crm/v3/objects/contacts", params: { limit: 10, properties: ["email", "firstname"] } };
  const read = async (over: Record<string, unknown> = {}) =>
    (await executeNangoTool("nango_proxy_read", { ...OK_ARGS, ...over }, commCtx)) as { error?: string };

  beforeEach(() => {
    wrapper.resolveOrgConnection.mockResolvedValue({ connectionId: "nango-conn-1", provider: "hubspot" });
    wrapper.nangoProxy.mockResolvedValue({ success: true, status: 200, data: { results: [] } });
  });

  it("a listed read goes out as a GET with rebuilt params and the resolved connection id only", async () => {
    const res = await read({
      headers: { "X-HTTP-Method-Override": "DELETE" },
      data: { a: 1 },
      orgId: "other-org",
      connectionId: "evil",
    });
    expect(res).toEqual({ success: true, status: 200, data: { results: [] } });
    expect(wrapper.resolveOrgConnection).toHaveBeenCalledWith(ORG, "hubspot");
    expect(wrapper.nangoProxy).toHaveBeenCalledWith(ORG, "hubspot", {
      method: "GET",
      endpoint: "/crm/v3/objects/contacts",
      params: { limit: "10", properties: "email,firstname" },
      connectionId: "nango-conn-1",
    });
  });

  it("the allowlist is keyed by the connection's provider type, not the integration id", async () => {
    await read({ provider: "hubspot-prod" });
    expect(wrapper.resolveOrgConnection).toHaveBeenCalledWith(ORG, "hubspot-prod");
    expect(wrapper.nangoProxy).toHaveBeenCalledWith(ORG, "hubspot-prod", expect.objectContaining({ connectionId: "nango-conn-1" }));
  });

  it("no connection for the org → refused, no proxy call", async () => {
    wrapper.resolveOrgConnection.mockResolvedValue(null);
    expect((await read()).error).toBe("This organization has no connection for that provider.");
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("an endpoint that is not plain path segments is refused before any Nango call", async () => {
    for (const endpoint of ["/crm/v3/owners?email=x", "/crm/v3/owners;x", "/crm/v3/%6fwners", "/crm/v3/owners/", "/crm/v3/./owners", "/crm/v3/owners+1"]) {
      expect((await read({ endpoint, params: undefined })).error, endpoint).toBe(
        "nango_proxy_read needs a plain path of letters, digits, '.', '_', '~' or '-' segments, with no query string or trailing '/'. Put query values in params.",
      );
    }
    expect(wrapper.resolveOrgConnection).not.toHaveBeenCalled();
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("an endpoint no provider lists is refused before any Nango call", async () => {
    for (const endpoint of ["/crm/v3/objects/contacts/batch/read", "/CRM/v3/owners", "/crm/v3/objects/notes", "/crm/v3/owners/1.json", "/crm/v3/objects/contacts/abc"]) {
      expect((await read({ endpoint, params: undefined })).error, endpoint).toBe("This endpoint is not on the approved read list.");
    }
    expect(wrapper.resolveOrgConnection).not.toHaveBeenCalled();
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("an endpoint listed only for another provider type is refused after the lookup", async () => {
    const list: ReadAllowlist = { a: [{ path: ["only-a"] }], b: [{ path: ["only-b"] }] };
    wrapper.resolveOrgConnection.mockResolvedValue({ connectionId: "c", provider: "b" });
    const res = (await executeNangoRead({ provider: "key", endpoint: "/only-a" }, commCtx, list)) as { error?: string };
    expect(res.error).toBe("This endpoint is not on the approved read list for this provider.");
    expect(wrapper.resolveOrgConnection).toHaveBeenCalledTimes(1);
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("params outside the endpoint's list or type are refused", async () => {
    const UNKNOWN = "A query parameter is not allowed for this endpoint.";
    const VALUE = "A query parameter value is not valid for this endpoint.";
    const cases: [unknown, string][] = [
      [{ email: "a@b.c" }, UNKNOWN],
      [{ constructor: 1 }, UNKNOWN],
      [{ toString: 1 }, UNKNOWN],
      [JSON.parse('{"__proto__": 1}'), UNKNOWN],
      [{ limit: 0 }, VALUE],
      [{ limit: 101 }, VALUE],
      [{ limit: 1.5 }, VALUE],
      [{ limit: "1a" }, VALUE],
      [{ limit: [1] }, VALUE],
      [{ archived: "yes" }, VALUE],
      [{ properties: Array.from({ length: 51 }, (_, i) => `p${i}`) }, VALUE],
      [{ properties: ["a,b"] }, VALUE],
      [{ properties: ["a%2Cb"] }, VALUE],
      [{ properties: ["x".repeat(65)] }, VALUE],
      [{ properties: "email,firstname" }, VALUE],
      [{ properties: [] }, VALUE],
      [{ after: "a".repeat(129) }, VALUE],
      [{ after: "abc%2F" }, VALUE],
      [{ after: "a,b" }, VALUE],
      [{ after: "a+b" }, VALUE],
      [{ after: { x: 1 } }, VALUE],
      [["limit"], "params must be an object of query values."],
      ["limit=10", "params must be an object of query values."],
    ];
    for (const [params, msg] of cases) {
      expect((await read({ params })).error, JSON.stringify(params)).toBe(msg);
    }
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("accepted param forms are rebuilt as strings", async () => {
    await read({ params: { limit: "10", archived: "false", after: "NTI1Cg%3D%3D" } });
    expect(wrapper.nangoProxy).toHaveBeenLastCalledWith(ORG, "hubspot", expect.objectContaining({ params: { limit: "10", archived: "false", after: "NTI1Cg==" } }));
    await read({ params: { after: "a".repeat(128) } });
    expect(wrapper.nangoProxy).toHaveBeenLastCalledWith(ORG, "hubspot", expect.objectContaining({ params: { after: "a".repeat(128) } }));
    await read({ params: { archived: true, after: "NTI1Cg==" } });
    expect(wrapper.nangoProxy).toHaveBeenLastCalledWith(ORG, "hubspot", expect.objectContaining({ params: { archived: "true", after: "NTI1Cg==" } }));
  });

  it("a param naming the HTTP method is refused even when a rule lists it", async () => {
    const list: ReadAllowlist = { hubspot: [{ path: ["x"], params: { _method: { kind: "token", max: 10 }, "X-Http-Method-Override": { kind: "token", max: 10 } } }] };
    for (const key of ["_method", "X-Http-Method-Override"]) {
      const res = (await executeNangoRead({ provider: "hubspot", endpoint: "/x", params: { [key]: "DELETE" } }, commCtx, list)) as { error?: string };
      expect(res.error, key).toBe("params may not set the HTTP method.");
    }
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });
});

describe("executeNangoRead called directly keeps the executor's own gates", () => {
  it("refuses a gov or class-absent ctx and a disabled Nango before any wrapper call", async () => {
    const args = { provider: "hubspot", endpoint: "/crm/v3/owners" };
    expect(((await executeNangoRead(args, { orgId: ORG, userId: USER, tenantClass: "gov" })) as { error?: string }).error).toMatch(/commercial-only/);
    expect(((await executeNangoRead(args, { orgId: ORG, userId: USER })) as { error?: string }).error).toMatch(/commercial-only/);
    wrapper.nangoEnabled.mockReturnValue(false);
    expect(((await executeNangoRead(args, { orgId: ORG, userId: USER, tenantClass: "commercial" })) as { error?: string }).error).toMatch(/not configured/);
    expect(wrapper.resolveOrgConnection).not.toHaveBeenCalled();
    expect(wrapper.nangoProxy).not.toHaveBeenCalled();
  });

  it("always sends GET, whatever method the args carry", async () => {
    wrapper.resolveOrgConnection.mockResolvedValue({ connectionId: "c1", provider: "hubspot" });
    wrapper.nangoProxy.mockResolvedValue({ success: true, status: 200, data: {} });
    await executeNangoRead({ provider: "hubspot", endpoint: "/crm/v3/owners", method: "DELETE" }, { orgId: ORG, userId: USER, tenantClass: "commercial" });
    expect(wrapper.nangoProxy).toHaveBeenCalledWith(ORG, "hubspot", expect.objectContaining({ method: "GET" }));
  });
});
