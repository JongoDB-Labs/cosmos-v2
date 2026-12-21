// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MSA_TENANT_ID,
  clearMicrosoftTenantCache,
  microsoftAuthority,
  resolveMicrosoftTenantPolicy,
  tenantAdmission,
  verifiedMicrosoftEmails,
  type MicrosoftIdClaims,
} from "./microsoft";

const PINNED = "11111111-1111-4111-8111-111111111111";
const PARTNER = "22222222-2222-4222-8222-222222222222";

const fetchSpy = vi.fn(async (url: string) =>
  url.includes("/home.example/")
    ? new Response(JSON.stringify({ issuer: `https://login.microsoftonline.com/${PINNED}/v2.0` }), { status: 200 })
    : new Response("no", { status: 400 }),
);
beforeEach(() => {
  clearMicrosoftTenantCache();
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => vi.unstubAllGlobals());

describe("resolveMicrosoftTenantPolicy with partner directories", () => {
  it("pinned + a list → listed, with the pinned id dropped from the partners", async () => {
    expect(await resolveMicrosoftTenantPolicy(PINNED, [PARTNER, PINNED])).toEqual({
      kind: "listed",
      pinnedId: PINNED,
      partnerIds: [PARTNER],
    });
    expect(await resolveMicrosoftTenantPolicy("home.example", [PARTNER])).toEqual({
      kind: "listed",
      pinnedId: PINNED,
      partnerIds: [PARTNER],
    });
  });

  it("pinned + [] → pinned, as today", async () => {
    expect(await resolveMicrosoftTenantPolicy(PINNED, [])).toEqual({ kind: "pinned", tenantId: PINNED });
    expect(await resolveMicrosoftTenantPolicy(PINNED)).toEqual({ kind: "pinned", tenantId: PINNED });
  });

  it("ignores the list for common, organizations, consumers and the personal-account tenant", async () => {
    expect(await resolveMicrosoftTenantPolicy("common", [PARTNER])).toEqual({ kind: "multi" });
    expect(await resolveMicrosoftTenantPolicy("organizations", [PARTNER])).toEqual({ kind: "multi" });
    expect(await resolveMicrosoftTenantPolicy(null, [PARTNER])).toEqual({ kind: "multi" });
    expect(await resolveMicrosoftTenantPolicy("consumers", [PARTNER])).toEqual({ kind: "pinned", tenantId: MSA_TENANT_ID });
    expect(await resolveMicrosoftTenantPolicy(MSA_TENANT_ID, [PARTNER])).toEqual({ kind: "pinned", tenantId: MSA_TENANT_ID });
  });

  it("a domain tenant whose lookup fails admits nothing (throws)", async () => {
    await expect(resolveMicrosoftTenantPolicy("nowhere.example", [PARTNER])).rejects.toThrow();
  });
});

describe("tenantAdmission", () => {
  it("admits the pinned id as home, a partner as partner, and refuses the rest", () => {
    const listed = { kind: "listed" as const, pinnedId: PINNED, partnerIds: [PARTNER] };
    expect(tenantAdmission(listed, PINNED)).toBe("home");
    expect(tenantAdmission(listed, PARTNER)).toBe("partner");
    expect(tenantAdmission(listed, "33333333-3333-4333-8333-333333333333")).toBeNull();
    expect(tenantAdmission({ kind: "pinned", tenantId: PINNED }, PARTNER)).toBeNull();
    expect(tenantAdmission({ kind: "multi" }, PARTNER)).toBe("home");
  });
});

describe("microsoftAuthority (no network)", () => {
  it("organizations only for a pinned directory with other directories listed", () => {
    expect(microsoftAuthority({ tenant: PINNED, partnerTenants: [PARTNER] })).toBe("organizations");
    expect(microsoftAuthority({ tenant: "home.example", partnerTenants: [PARTNER] })).toBe("organizations");
    expect(microsoftAuthority({ tenant: PINNED, partnerTenants: [PINNED] })).toBe(PINNED);
    expect(microsoftAuthority({ tenant: PINNED, partnerTenants: [] })).toBe(PINNED);
    expect(microsoftAuthority({ tenant: "home.example" })).toBe("home.example");
    for (const tenant of ["common", "organizations", "consumers", MSA_TENANT_ID]) {
      expect(microsoftAuthority({ tenant, partnerTenants: [PARTNER] })).toBe(tenant);
    }
    expect(microsoftAuthority({ tenant: null, partnerTenants: [PARTNER] })).toBe("common");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("verifiedMicrosoftEmails for a partner token", () => {
  const claims = (c: Partial<MicrosoftIdClaims>): MicrosoftIdClaims => ({
    tenantId: PARTNER,
    objectId: "o",
    email: null,
    preferredUsername: null,
    emailDomainVerified: null,
    acct: null,
    name: null,
    ...c,
  });

  it("ignores an xms_edov email off the partner domains, keeps one on them", () => {
    const opts = { emailOnTrustedDomainsOnly: true };
    expect(verifiedMicrosoftEmails(claims({ email: "a@other.example", emailDomainVerified: true }), ["partner.example"], opts).emails).toEqual([]);
    expect(verifiedMicrosoftEmails(claims({ email: "a@partner.example", emailDomainVerified: true }), ["partner.example"], opts).emails).toEqual([
      "a@partner.example",
    ]);
  });

  it("counts a member's sign-in name on a partner domain, never a guest's or one off-domain", () => {
    const opts = { emailOnTrustedDomainsOnly: true };
    expect(verifiedMicrosoftEmails(claims({ preferredUsername: "b@partner.example" }), ["partner.example"], opts).emails).toEqual([
      "b@partner.example",
    ]);
    expect(verifiedMicrosoftEmails(claims({ preferredUsername: "b@partner.example", acct: 1 }), ["partner.example"], opts).emails).toEqual([]);
    expect(verifiedMicrosoftEmails(claims({ preferredUsername: "b@guest-home.example" }), ["partner.example"], opts).emails).toEqual([]);
  });
});
