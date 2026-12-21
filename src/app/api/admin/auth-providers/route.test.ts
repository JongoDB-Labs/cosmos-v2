// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  admin: { id: "admin-1" } as { id: string } | null,
  set: vi.fn<(provider: string, input: Record<string, unknown>, by: string) => Promise<unknown>>(async () => undefined),
  cfg: null as Record<string, unknown> | null,
}));
vi.mock("@/lib/internal/require-system-admin", () => ({ requireSystemAdmin: async () => h.admin }));
const stale = vi.hoisted(() => ({ Err: class StaleProviderConfigError extends Error {} }));
vi.mock("@/lib/auth/provider-config", () => ({
  StaleProviderConfigError: stale.Err,
  getProviderConfig: async () => h.cfg,
  setProviderConfig: h.set,
  getProviderStatus: async (p: string) => ({
    configured: true,
    enabled: true,
    clientId: "00000000-0000-4000-8000-000000000001",
    tenant: p === "microsoft" ? "11111111-1111-4111-8111-111111111111" : null,
    trustedDomains: p === "microsoft" ? ["example.com"] : [],
    partnerTenants: p === "microsoft" ? ["22222222-2222-4222-8222-222222222222"] : [],
    partnerDomains: [],
    revision: p === "microsoft" ? "rev-1" : null,
  }),
}));

import { GET, PUT } from "./route";

const put = (body: unknown) =>
  PUT(new NextRequest("http://localhost/api/admin/auth-providers", { method: "PUT", body: JSON.stringify(body) }));
const MS = { provider: "microsoft", clientId: "00000000-0000-4000-8000-000000000001", tenant: "11111111-1111-4111-8111-111111111111" };

beforeEach(() => {
  h.admin = { id: "admin-1" };
  h.set.mockReset();
  h.set.mockResolvedValue(undefined);
  h.cfg = null;
});
afterEach(() => vi.unstubAllEnvs());

describe("Microsoft trusted domains in Admin → Sign-in providers", () => {
  it("saves the domains, normalized", async () => {
    const res = await put({ ...MS, trustedDomains: ["Example.COM", "@corp.example"] });
    expect(res.status).toBe(200);
    expect(h.set).toHaveBeenCalledTimes(1);
    expect(h.set.mock.calls[0][1]).toMatchObject({ trustedDomains: ["example.com", "corp.example"] });
  });

  it("refuses a wildcard or an address, says which, and saves nothing", async () => {
    for (const bad of ["*.example.com", "someone@example.com"]) {
      const res = await put({ ...MS, trustedDomains: ["example.com", bad] });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain(bad);
    }
    expect(h.set).not.toHaveBeenCalled();
  });

  it("never stores a domain list for Google", async () => {
    const res = await put({ provider: "google", clientId: "g-client", clientSecret: "g-secret", trustedDomains: ["example.com"] });
    expect(res.status).toBe(200);
    expect(h.set.mock.calls[0][1]).not.toHaveProperty("trustedDomains");
  });

  it("leaves the stored list alone when a save doesn't mention it", async () => {
    await put(MS);
    expect(h.set.mock.calls[0][1]).not.toHaveProperty("trustedDomains");
  });

  it("shows the configured list and, separately, the domains the server's environment adds", async () => {
    vi.stubEnv("MICROSOFT_TRUSTED_DOMAINS", "env.example");
    const body = (await (await GET()).json()) as {
      providers: Record<string, { trustedDomains: string[]; envTrustedDomains?: string[] }>;
    };
    expect(body.providers.microsoft.trustedDomains).toEqual(["example.com"]);
    expect(body.providers.microsoft.envTrustedDomains).toEqual(["env.example"]);
  });

  it("is for system admins only", async () => {
    h.admin = null;
    expect((await put({ ...MS, trustedDomains: ["example.com"] })).status).toBe(403);
    expect(h.set).not.toHaveBeenCalled();
  });
});

describe("Partner directories in Admin → Sign-in providers", () => {
  const PARTNER = "22222222-2222-4222-8222-222222222222";

  it("returns both lists, the revision and the current warnings", async () => {
    h.cfg = { enabled: true, tenant: MS.tenant, trustedDomains: [], partnerTenants: [PARTNER], partnerDomains: [] };
    const body = (await (await GET()).json()) as {
      providers: Record<string, { partnerTenants: string[]; partnerDomains: string[]; revision: string; warnings: string[] }>;
    };
    expect(body.providers.microsoft.partnerTenants).toEqual([PARTNER]);
    expect(body.providers.microsoft.revision).toBe("rev-1");
    expect(body.providers.microsoft.warnings.some((w) => /no partner email domains/.test(w))).toBe(true);
  });

  it("passes the lists and the revision to the save, and only for Microsoft", async () => {
    await put({ ...MS, partnerTenants: [PARTNER], partnerDomains: ["partner.example"], revision: "rev-1" });
    expect(h.set.mock.calls[0][1]).toMatchObject({ partnerTenants: [PARTNER], partnerDomains: ["partner.example"], revision: "rev-1" });
    await put({ provider: "google", clientId: "g", clientSecret: "s", partnerTenants: [PARTNER] });
    expect(h.set.mock.calls[1][1]).not.toHaveProperty("partnerTenants");
    expect(h.set.mock.calls[1][1]).not.toHaveProperty("revision");
  });

  it("answers a stale save with 409 and the reload message", async () => {
    h.set.mockRejectedValueOnce(new stale.Err("The sign-in settings changed since this page loaded them. Reload the page and try again."));
    const res = await put({ ...MS, revision: "old" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/Reload/);
  });

  it("surfaces a refused save's reason", async () => {
    h.set.mockRejectedValueOnce(new Error("A partner directory can't be this site's own Tenant."));
    const res = await put({ ...MS, partnerTenants: [MS.tenant], revision: "rev-1" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/own Tenant/);
  });

  it("logs one audit line with the boundary before and after, and no secret", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    h.set.mockResolvedValueOnce({
      before: { tenant: MS.tenant, partnerTenants: [], partnerDomains: [] },
      after: { tenant: MS.tenant, partnerTenants: [PARTNER], partnerDomains: ["partner.example"] },
    });
    const res = await put({ ...MS, clientSecret: "top-secret", partnerTenants: [PARTNER], revision: "rev-1" });
    expect(res.status).toBe(200);
    const lines = info.mock.calls.filter((c) => c[0] === "[audit:auth-provider]");
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(String(lines[0][1])) as Record<string, unknown>;
    expect(entry).toMatchObject({ provider: "microsoft", actorUserId: "admin-1" });
    expect(String(lines[0][1])).toContain(PARTNER);
    expect(String(lines[0][1])).not.toContain("top-secret");
    info.mockRestore();
  });
});
