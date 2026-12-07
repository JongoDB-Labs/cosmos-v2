// @vitest-environment node
//
// Nango wrapper contract — locks the in-boundary client door:
//   - DISABLED when unconfigured (no NANGO_SECRET_KEY / NANGO_HOST) → every helper
//     returns a graceful shape and NEVER constructs the SDK (no accidental egress);
//   - org-scoped connection ids are DERIVED from the org id (never the caller) so one
//     org can never address another org's connection;
//   - proxy/getConnection/listConnections pass the org-scoped id through to the SDK;
//   - the secret key is read from env and passed to the SDK, never logged.
// The @nangohq/node SDK is fully mocked — no network, no server.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// One shared mock Nango instance the constructor returns, so tests can assert on
// the exact args the wrapper forwards to the SDK.
const nangoInstance = vi.hoisted(() => ({
  createConnectSession: vi.fn(),
  listConnections: vi.fn(),
  getConnection: vi.fn(),
  getToken: vi.fn(),
  proxy: vi.fn(),
}));
const NangoCtor = vi.hoisted(() => vi.fn());

vi.mock("@nangohq/node", () => ({
  Nango: class {
    constructor(...args: unknown[]) {
      NangoCtor(...args);
      return nangoInstance as unknown as object;
    }
  },
}));

import {
  nangoEnabled,
  nangoConnectionId,
  createConnectSession,
  listConnections,
  getConnection,
  getNangoToken,
  nangoProxy,
  resolveOrgConnection,
  RESOLVE_PAGE_LIMIT,
} from "./nango";

const ORG = "11111111-1111-1111-1111-111111111111";
const OTHER_ORG = "22222222-2222-2222-2222-222222222222";

const SAVED = { key: process.env.NANGO_SECRET_KEY, host: process.env.NANGO_HOST };

function enable() {
  process.env.NANGO_SECRET_KEY = "nango-test-secret";
  process.env.NANGO_HOST = "http://nango-server:3003";
}
function disable() {
  delete process.env.NANGO_SECRET_KEY;
  delete process.env.NANGO_HOST;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  // Restore the original env so other tests aren't affected.
  if (SAVED.key === undefined) delete process.env.NANGO_SECRET_KEY;
  else process.env.NANGO_SECRET_KEY = SAVED.key;
  if (SAVED.host === undefined) delete process.env.NANGO_HOST;
  else process.env.NANGO_HOST = SAVED.host;
});

describe("nangoEnabled", () => {
  it("is false when the secret key OR host is missing", () => {
    disable();
    expect(nangoEnabled()).toBe(false);
    process.env.NANGO_SECRET_KEY = "x";
    expect(nangoEnabled()).toBe(false); // host still missing
    delete process.env.NANGO_SECRET_KEY;
    process.env.NANGO_HOST = "http://nango-server:3003";
    expect(nangoEnabled()).toBe(false); // key still missing
  });
  it("is true only when both are set", () => {
    enable();
    expect(nangoEnabled()).toBe(true);
  });
});

describe("nangoConnectionId (org-scoping)", () => {
  it("derives a per-org id, with optional per-provider namespace", () => {
    expect(nangoConnectionId(ORG)).toBe(ORG);
    expect(nangoConnectionId(ORG, "hubspot")).toBe(`${ORG}:hubspot`);
  });
  it("never collides across orgs for the same provider", () => {
    expect(nangoConnectionId(ORG, "hubspot")).not.toBe(nangoConnectionId(OTHER_ORG, "hubspot"));
  });
  it("requires an org id", () => {
    expect(() => nangoConnectionId("")).toThrow(/orgId is required/);
  });
});

describe("disabled when unconfigured (no SDK constructed, graceful shape)", () => {
  beforeEach(() => disable());

  it("createConnectSession returns a not-configured error and never builds the SDK", async () => {
    const res = (await createConnectSession(ORG, "hubspot")) as { error?: string };
    expect(res.error).toMatch(/not configured/i);
    expect(NangoCtor).not.toHaveBeenCalled();
  });
  it("listConnections / getConnection / nangoProxy return graceful, SDK untouched", async () => {
    expect((await listConnections(ORG) as { error?: string }).error).toMatch(/not configured/i);
    expect((await getConnection(ORG, "hubspot") as { error?: string }).error).toMatch(/not configured/i);
    expect((await nangoProxy(ORG, "hubspot", { endpoint: "/x" }) as { error?: string }).error).toMatch(/not configured/i);
    expect(NangoCtor).not.toHaveBeenCalled();
  });
  it("getNangoToken returns null when disabled", async () => {
    expect(await getNangoToken(ORG, "hubspot")).toBeNull();
    expect(NangoCtor).not.toHaveBeenCalled();
  });
});

describe("enabled: forwards org-scoped ids to the SDK; never logs the key", () => {
  beforeEach(() => enable());

  it("constructs the SDK with the env secret key + internal host", async () => {
    nangoInstance.listConnections.mockResolvedValue({ connections: [] });
    await listConnections(ORG);
    expect(NangoCtor).toHaveBeenCalledWith({ secretKey: "nango-test-secret", host: "http://nango-server:3003" });
  });

  it("createConnectSession binds the org-scoped end_user id + org tag + the provider", async () => {
    nangoInstance.createConnectSession.mockResolvedValue({ data: { token: "sess-tok" } });
    await createConnectSession(ORG, "hubspot");
    expect(nangoInstance.createConnectSession).toHaveBeenCalledWith({
      end_user: { id: `${ORG}:hubspot`, tags: { organization_id: ORG } },
      allowed_integrations: ["hubspot"],
    });
  });

  it("listConnections searches by the org id (this org's connections only)", async () => {
    nangoInstance.listConnections.mockResolvedValue({ connections: [] });
    await listConnections(ORG);
    expect(nangoInstance.listConnections).toHaveBeenCalledWith(undefined, ORG);
  });

  it("getConnection uses the org-scoped connection id", async () => {
    nangoInstance.getConnection.mockResolvedValue({ connection_id: `${ORG}:hubspot` });
    await getConnection(ORG, "hubspot");
    expect(nangoInstance.getConnection).toHaveBeenCalledWith("hubspot", `${ORG}:hubspot`);
  });

  it("getConnection returns a graceful 'not connected' on SDK error (no raw error leak)", async () => {
    nangoInstance.getConnection.mockRejectedValue(new Error("404 with host detail"));
    const res = (await getConnection(ORG, "hubspot")) as { error?: string };
    expect(res.error).toMatch(/not connected/i);
    expect(res.error).not.toMatch(/host detail/);
  });

  it("nangoProxy passes through method/endpoint/params under the org-scoped connection id; returns body only", async () => {
    nangoInstance.proxy.mockResolvedValue({ status: 200, data: { items: [{ id: "1" }] }, config: { headers: { secret: "X" } } });
    const res = (await nangoProxy(ORG, "hubspot", { method: "GET", endpoint: "/v3/objects/contacts", params: { limit: 5 } })) as {
      success?: boolean; status?: number; data?: unknown;
    };
    expect(nangoInstance.proxy).toHaveBeenCalledWith({
      method: "GET",
      endpoint: "/v3/objects/contacts",
      providerConfigKey: "hubspot",
      connectionId: `${ORG}:hubspot`,
      params: { limit: 5 },
      data: undefined,
      headers: undefined,
    });
    // Body only — the axios `config` (which can echo headers) is NOT returned.
    expect(res).toEqual({ success: true, status: 200, data: { items: [{ id: "1" }] } });
  });

  it("nangoProxy defaults to GET and returns a secret-free error on failure", async () => {
    nangoInstance.proxy.mockRejectedValue({ response: { status: 500 }, config: { headers: { Authorization: "Bearer SECRET" } } });
    const res = (await nangoProxy(ORG, "hubspot", { endpoint: "/v3/objects/contacts" })) as { error?: string };
    expect(nangoInstance.proxy).toHaveBeenCalledWith(expect.objectContaining({ method: "GET" }));
    expect(res.error).toMatch(/failed \(HTTP 500\)/);
    expect(JSON.stringify(res)).not.toMatch(/SECRET/);
  });

  it("getNangoToken returns the string token, null on non-string / error", async () => {
    nangoInstance.getToken.mockResolvedValue("tok-123");
    expect(await getNangoToken(ORG, "hubspot")).toBe("tok-123");
    nangoInstance.getToken.mockResolvedValue({ type: "OAUTH2" });
    expect(await getNangoToken(ORG, "hubspot")).toBeNull();
    nangoInstance.getToken.mockRejectedValue(new Error("boom"));
    expect(await getNangoToken(ORG, "hubspot")).toBeNull();
  });
});

describe("reads: an explicit connection id and the org's own connection", () => {
  beforeEach(() => enable());

  it("nangoProxy uses an explicit connectionId as is (no fallback to the derived id) and forwards no body or headers", async () => {
    nangoInstance.proxy.mockResolvedValue({ status: 200, data: {} });
    await nangoProxy(ORG, "hubspot-prod", {
      method: "GET",
      endpoint: "/crm/v3/objects/contacts",
      params: { limit: "10" },
      connectionId: "nango-generated-id",
    });
    expect(nangoInstance.proxy).toHaveBeenCalledWith({
      method: "GET",
      endpoint: "/crm/v3/objects/contacts",
      providerConfigKey: "hubspot-prod",
      connectionId: "nango-generated-id",
      params: { limit: "10" },
      data: undefined,
      headers: undefined,
    });
  });

  const row = (over: Record<string, unknown> = {}) => ({
    id: 1,
    connection_id: "conn-a",
    provider_config_key: "hubspot",
    provider: "hubspot",
    created: "2026-12-01T00:00:00.000Z",
    end_user: { id: `${ORG}:hubspot` },
    tags: {},
    metadata: null,
    errors: [],
    ...over,
  });

  it("asks Nango for this org's end user and integration, metadata only", async () => {
    nangoInstance.listConnections.mockResolvedValue({ connections: [row()] });
    expect(await resolveOrgConnection(ORG, "hubspot")).toEqual({ connectionId: "conn-a", provider: "hubspot" });
    expect(nangoInstance.listConnections).toHaveBeenCalledWith({ userId: `${ORG}:hubspot`, integrationId: "hubspot", limit: RESOLVE_PAGE_LIMIT });
    expect(nangoInstance.getConnection).not.toHaveBeenCalled();
    expect(nangoInstance.getToken).not.toHaveBeenCalled();
  });

  it("ignores rows that are not exactly this org's end user and integration, or are malformed", async () => {
    nangoInstance.listConnections.mockResolvedValue({
      connections: [
        row({ connection_id: "other-org", end_user: { id: `${OTHER_ORG}:hubspot` } }),
        row({ connection_id: "prefix", end_user: { id: `${ORG}:hubspot-x` } }),
        row({ connection_id: "no-user", end_user: null }),
        row({ connection_id: "other-key", provider_config_key: "salesforce" }),
        row({ connection_id: "" }),
        row({ connection_id: 5 }),
        row({ provider: "" }),
        row({ provider: undefined }),
        null,
        "x",
      ],
    });
    expect(await resolveOrgConnection(ORG, "hubspot")).toBeNull();
  });

  it("picks the newest of several matching rows", async () => {
    nangoInstance.listConnections.mockResolvedValue({
      connections: [
        row({ connection_id: "old", created: "2026-11-01T00:00:00.000Z" }),
        row({ connection_id: "new", created: "2026-12-05T00:00:00.000Z" }),
        row({ connection_id: "mid", created: "2026-11-20T00:00:00.000Z" }),
      ],
    });
    expect(await resolveOrgConnection(ORG, "hubspot")).toEqual({ connectionId: "new", provider: "hubspot" });
  });

  it("returns null on a full page, an unparseable date, an SDK error, a bad shape, or when disabled", async () => {
    nangoInstance.listConnections.mockResolvedValue({ connections: Array.from({ length: RESOLVE_PAGE_LIMIT }, () => row()) });
    expect(await resolveOrgConnection(ORG, "hubspot")).toBeNull();

    nangoInstance.listConnections.mockResolvedValue({ connections: [row(), row({ created: "not a date" })] });
    expect(await resolveOrgConnection(ORG, "hubspot")).toBeNull();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    nangoInstance.listConnections.mockRejectedValue({ response: { status: 400 }, config: { headers: { Authorization: "Bearer SECRET" } } });
    expect(await resolveOrgConnection(ORG, "hubspot")).toBeNull();
    // Logged by status only; nothing from the error object.
    expect(warn).toHaveBeenLastCalledWith("[nango] connection lookup failed (HTTP 400)");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET/);
    warn.mockRestore();

    nangoInstance.listConnections.mockResolvedValue({ error: "x" });
    expect(await resolveOrgConnection(ORG, "hubspot")).toBeNull();

    disable();
    nangoInstance.listConnections.mockClear();
    expect(await resolveOrgConnection(ORG, "hubspot")).toBeNull();
    expect(nangoInstance.listConnections).not.toHaveBeenCalled();
  });
});
