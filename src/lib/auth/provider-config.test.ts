// @vitest-environment node
import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

// One stored row per provider, kept in memory; the vault seals and opens for real.
const rows = vi.hoisted(() => new Map<string, { enabled: boolean; secretEnc: string }>());
vi.mock("@/lib/db/client", () => ({
  prisma: {
    authProviderConfig: {
      findUnique: async ({ where }: { where: { provider: string } }) => rows.get(where.provider) ?? null,
      upsert: async (a: { where: { provider: string }; create: { enabled: boolean; secretEnc: string } }) => {
        rows.set(a.where.provider, { enabled: a.create.enabled, secretEnc: a.create.secretEnc });
      },
      create: async ({ data }: { data: { provider: string; enabled: boolean; secretEnc: string } }) => {
        if (rows.has(data.provider)) {
          throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
        }
        rows.set(data.provider, { enabled: data.enabled, secretEnc: data.secretEnc });
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { provider: string; secretEnc: string };
        data: { enabled: boolean; secretEnc: string };
      }) => {
        const row = rows.get(where.provider);
        if (!row || row.secretEnc !== where.secretEnc) return { count: 0 };
        rows.set(where.provider, { enabled: data.enabled, secretEnc: data.secretEnc });
        return { count: 1 };
      },
    },
  },
}));

import {
  getProviderConfig,
  getProviderStatus,
  setProviderConfig,
  StaleProviderConfigError,
} from "./provider-config";
import { clearMicrosoftTenantCache, microsoftTrustedDomains, resolveMicrosoftTenantPolicy, MSA_TENANT_ID } from "./microsoft";
import { sealSecret } from "@/lib/crypto/vault";

const ORIGINAL = process.env.SSO_VAULT_KEY;
beforeAll(() => {
  process.env.SSO_VAULT_KEY = crypto.randomBytes(32).toString("base64");
  delete process.env.SSO_VAULT_KEYS;
  delete process.env.SSO_VAULT_ACTIVE_KID;
});
afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.SSO_VAULT_KEY;
  else process.env.SSO_VAULT_KEY = ORIGINAL;
});
beforeEach(() => {
  rows.clear();
  clearMicrosoftTenantCache();
  vi.stubEnv("MICROSOFT_TRUSTED_DOMAINS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PINNED = "11111111-1111-4111-8111-111111111111";
const PARTNER = "22222222-2222-4222-8222-222222222222";
const PARTNER2 = "33333333-3333-4333-8333-333333333333";
const MS = { clientId: "00000000-0000-4000-8000-000000000001", clientSecret: "s3cret", tenant: PINNED };

/** A Microsoft save the way the admin form makes it: with the revision it loaded. */
async function save(input: Parameters<typeof setProviderConfig>[1]) {
  const { revision } = await getProviderStatus("microsoft");
  return setProviderConfig("microsoft", { revision, ...input });
}

/** Store a bundle as-is (older code, or a hand-edited / damaged value). */
const store = (bundle: Record<string, unknown>) =>
  rows.set("microsoft", { enabled: true, secretEnc: sealSecret(JSON.stringify(bundle)) });

describe("Microsoft trusted domains in the provider settings", () => {
  it("stores the list and reads it back, with the status the admin form shows", async () => {
    await save({ ...MS, trustedDomains: ["example.com"] });
    expect((await getProviderConfig("microsoft"))?.trustedDomains).toEqual(["example.com"]);
    expect((await getProviderStatus("microsoft")).trustedDomains).toEqual(["example.com"]);
  });

  it("keeps the list when a save leaves it out, the way a blank secret keeps the secret", async () => {
    await save({ ...MS, trustedDomains: ["example.com"] });
    await save({ clientId: MS.clientId, tenant: MS.tenant });
    expect((await getProviderConfig("microsoft"))?.trustedDomains).toEqual(["example.com"]);
  });

  it("clears the list when a save sends an empty one", async () => {
    await save({ ...MS, trustedDomains: ["example.com"] });
    await save({ clientId: MS.clientId, tenant: MS.tenant, trustedDomains: [] });
    expect((await getProviderConfig("microsoft"))?.trustedDomains).toEqual([]);
  });

  it("reads a row saved before the list existed as an empty list", async () => {
    // Sealed the way older versions wrote it: no trustedDomains key at all.
    store(MS);
    expect((await getProviderConfig("microsoft"))?.trustedDomains).toEqual([]);
    expect((await getProviderStatus("microsoft")).trustedDomains).toEqual([]);
  });
});

describe("Partner directories and partner email domains", () => {
  it("stores both lists normalized, reads them back, and keeps them out of the trusted domains", async () => {
    await save({ ...MS, partnerTenants: [PARTNER.toUpperCase(), PARTNER], partnerDomains: ["@Partner.Example"] });
    const cfg = await getProviderConfig("microsoft");
    expect(cfg?.partnerTenants).toEqual([PARTNER]);
    expect(cfg?.partnerDomains).toEqual(["partner.example"]);
    expect(microsoftTrustedDomains(cfg?.trustedDomains)).not.toContain("partner.example");
    const status = await getProviderStatus("microsoft");
    expect(status.partnerTenants).toEqual([PARTNER]);
    expect(status.partnerDomains).toEqual(["partner.example"]);
  });

  it("omitted keeps each list; [] clears it; removing one of two partners keeps the other", async () => {
    await save({ ...MS, partnerTenants: [PARTNER, PARTNER2], partnerDomains: ["partner.example"] });
    await save({ clientId: MS.clientId, tenant: MS.tenant });
    expect((await getProviderConfig("microsoft"))?.partnerTenants).toEqual([PARTNER, PARTNER2]);
    await save({ clientId: MS.clientId, tenant: MS.tenant, partnerTenants: [PARTNER2] });
    expect((await getProviderConfig("microsoft"))?.partnerTenants).toEqual([PARTNER2]);
    expect((await getProviderConfig("microsoft"))?.partnerDomains).toEqual(["partner.example"]);
    await save({ clientId: MS.clientId, tenant: MS.tenant, partnerTenants: [], partnerDomains: [] });
    expect((await getProviderConfig("microsoft"))?.partnerTenants).toEqual([]);
    expect((await getProviderConfig("microsoft"))?.partnerDomains).toEqual([]);
  });

  it("refuses bad entries on save: not a GUID, the personal-account tenant, more than 20", async () => {
    for (const bad of [["contoso.com"], [MSA_TENANT_ID], Array.from({ length: 21 }, (_, i) => `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`)]) {
      await expect(save({ ...MS, partnerTenants: bad })).rejects.toThrow(/Partner directories/);
    }
    await expect(save({ ...MS, partnerDomains: ["*.partner.example"] })).rejects.toThrow(/Partner email domains/);
    expect(rows.has("microsoft")).toBe(false);
  });

  it("reads a bad stored list as [], with Microsoft still enabled and pinned", async () => {
    for (const bad of ["not-an-array", ["contoso.com"], [MSA_TENANT_ID], Array.from({ length: 21 }, (_, i) => `${String(i).padStart(8, "0")}-2222-4222-8222-222222222222`), [PARTNER, 7]]) {
      store({ ...MS, partnerTenants: bad, partnerDomains: "x" });
      const cfg = await getProviderConfig("microsoft");
      expect(cfg?.enabled).toBe(true);
      expect(cfg?.partnerTenants).toEqual([]);
      expect(cfg?.partnerDomains).toEqual([]);
      expect(await resolveMicrosoftTenantPolicy(cfg?.tenant, cfg?.partnerTenants)).toEqual({ kind: "pinned", tenantId: PINNED });
    }
  });

  it("refuses a list unless Tenant pins one directory (omitted tenant = common)", async () => {
    for (const tenant of [null, "common", "organizations", "consumers", MSA_TENANT_ID]) {
      await expect(save({ ...MS, tenant, partnerTenants: [PARTNER] })).rejects.toThrow(/need Tenant set to one directory/);
    }
    await expect(save({ ...MS, tenant: null, partnerDomains: ["partner.example"] })).rejects.toThrow(/need Tenant/);
  });

  it("refuses the pinned tenant's own id in the list: GUID tenant, and a domain tenant through its lookup", async () => {
    await expect(save({ ...MS, partnerTenants: [PINNED] })).rejects.toThrow(/own Tenant/);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ issuer: `https://login.microsoftonline.com/${PINNED}/v2.0` }), { status: 200 })),
    );
    await expect(save({ ...MS, tenant: "home.example", partnerTenants: [PINNED] })).rejects.toThrow(/own Tenant/);
    await save({ ...MS, tenant: "home.example", partnerTenants: [PARTNER] });
    expect((await getProviderConfig("microsoft"))?.partnerTenants).toEqual([PARTNER]);
  });

  it("refuses the save when a domain tenant can't be looked up", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    await expect(save({ ...MS, tenant: "home.example", partnerTenants: [PARTNER] })).rejects.toThrow(/Couldn't look up/);
    expect(rows.has("microsoft")).toBe(false);
  });

  it("a stored list holding the pinned id (a domain tenant) is dropped by the policy, not an error", async () => {
    store({ ...MS, partnerTenants: [PINNED, PARTNER] });
    const cfg = await getProviderConfig("microsoft");
    expect(await resolveMicrosoftTenantPolicy(cfg?.tenant, cfg?.partnerTenants)).toEqual({
      kind: "listed",
      pinnedId: PINNED,
      partnerIds: [PARTNER],
    });
  });

  it("refuses a partner domain that is also a trusted domain, saved or from the environment", async () => {
    await expect(
      save({ ...MS, trustedDomains: ["home-staff.example"], partnerDomains: ["home-staff.example"] }),
    ).rejects.toThrow(/trusted email domain/);
    vi.stubEnv("MICROSOFT_TRUSTED_DOMAINS", "env.example");
    await expect(save({ ...MS, partnerDomains: ["env.example"] })).rejects.toThrow(/trusted email domain/);
  });

  it("returns the boundary before and after, for the audit line, with no secret", async () => {
    const first = await save({ ...MS, partnerTenants: [PARTNER], partnerDomains: ["partner.example"] });
    expect(first).toEqual({ before: null, after: { tenant: PINNED, partnerTenants: [PARTNER], partnerDomains: ["partner.example"] } });
    const second = await save({ clientId: MS.clientId, tenant: MS.tenant, partnerTenants: [] });
    expect(second).toEqual({
      before: { tenant: PINNED, partnerTenants: [PARTNER], partnerDomains: ["partner.example"] },
      after: { tenant: PINNED, partnerTenants: [], partnerDomains: ["partner.example"] },
    });
    expect(JSON.stringify(second)).not.toContain(MS.clientSecret);
  });
});

describe("Stale-save guard (Microsoft)", () => {
  it("creates the first row with no revision", async () => {
    await setProviderConfig("microsoft", MS);
    expect((await getProviderStatus("microsoft")).revision).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a save with a missing or stale revision once a row exists", async () => {
    await setProviderConfig("microsoft", MS);
    await expect(setProviderConfig("microsoft", { ...MS, partnerTenants: [PARTNER] })).rejects.toBeInstanceOf(StaleProviderConfigError);
    const { revision } = await getProviderStatus("microsoft");
    await setProviderConfig("microsoft", { ...MS, revision, trustedDomains: ["a.example"] });
    // The same (now old) revision again: someone else saved since.
    await expect(setProviderConfig("microsoft", { ...MS, revision, partnerTenants: [PARTNER] })).rejects.toBeInstanceOf(
      StaleProviderConfigError,
    );
    expect((await getProviderConfig("microsoft"))?.partnerTenants).toEqual([]);
  });

  it("an unreadable stored bundle still has a revision; the save must be complete (nothing merged)", async () => {
    rows.set("microsoft", { enabled: true, secretEnc: "garbage" });
    const status = await getProviderStatus("microsoft");
    expect(status.configured).toBe(false);
    expect(status.revision).toMatch(/^[0-9a-f]{64}$/);
    await expect(setProviderConfig("microsoft", { clientId: MS.clientId, tenant: PINNED, revision: status.revision })).rejects.toThrow(
      /client secret is required/,
    );
    await setProviderConfig("microsoft", { ...MS, revision: status.revision });
    expect((await getProviderConfig("microsoft"))?.clientSecret).toBe(MS.clientSecret);
  });

  it("leaves Google saves as they were: no revision needed", async () => {
    await setProviderConfig("google", { clientId: "g", clientSecret: "gs" });
    await setProviderConfig("google", { clientId: "g2" });
    expect((await getProviderConfig("google"))?.clientId).toBe("g2");
  });
});
