import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { classifyBearer } from "@/lib/auth/bearer";
import { clientAllowed, isMetadataClientId } from "../clients.server";
import { limitKey } from "../http";
import { isAllowedRedirectUri, redirectUriRegistered, withResponseParams } from "../redirect-uri";
import { GRANTABLE_SCOPES, OAUTH_SCOPES, parseScope } from "../scopes";
import { isS256Challenge, splitToken, verifierMatches } from "../tokens";

describe("redirect addresses", () => {
  it("allows https and this computer, and nothing else", () => {
    for (const ok of ["https://claude.ai/cb", "http://localhost/cb", "http://127.0.0.1:9/cb", "http://[::1]:9/cb"]) {
      expect(isAllowedRedirectUri(ok), ok).toBe(true);
    }
    for (const bad of [
      "http://example.com/cb", "http://localhost.evil.test/cb", "http://127.0.0.1.evil.test/cb", "javascript:alert(1)",
      "data:text/html,x", "https://user:pw@claude.ai/cb", "https://claude.ai/cb#frag", "https://claude.ai\\@evil.test/", "", "/cb",
    ]) expect(isAllowedRedirectUri(bad), bad).toBe(false);
  });

  it("matches https exactly", () => {
    const reg = ["https://claude.ai/cb"];
    expect(redirectUriRegistered(reg, "https://claude.ai/cb")).toBe(true);
    for (const bad of ["https://claude.ai/cb/", "https://claude.ai/cb?x=1", "https://claude.ai:444/cb", "https://evil.test/cb"]) {
      expect(redirectUriRegistered(reg, bad), bad).toBe(false);
    }
  });

  it("matches this computer on any port, but not another path or host name", () => {
    const reg = ["http://localhost/callback"];
    expect(redirectUriRegistered(reg, "http://localhost:54321/callback")).toBe(true);
    for (const bad of ["http://localhost:54321/other", "http://127.0.0.1:54321/callback", "https://localhost/callback", "http://localhost:1/callback?x=1"]) {
      expect(redirectUriRegistered(reg, bad), bad).toBe(false);
    }
    expect(redirectUriRegistered(["https://claude.ai/callback"], "http://localhost:1/callback")).toBe(false);
  });

  it("adds the answer to the address, keeping its query", () => {
    expect(withResponseParams("https://a.test/cb?k=v", { code: "a&b", state: null })).toBe("https://a.test/cb?k=v&code=a%26b");
  });
});

describe("PKCE", () => {
  it("accepts the verifier behind an S256 challenge only", () => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(isS256Challenge(challenge)).toBe(true);
    expect(verifierMatches(verifier, challenge)).toBe(true);
    expect(verifierMatches(randomBytes(32).toString("base64url"), challenge)).toBe(false);
    // "plain": the challenge itself is not a verifier.
    expect(verifierMatches(challenge, challenge)).toBe(false);
    expect(verifierMatches("short", challenge)).toBe(false);
  });
});

describe("token shapes", () => {
  it("are the ones classifyBearer tells apart", () => {
    expect(classifyBearer("Bearer cosmos_oat_0a_s_e")).toBe("oauth_access");
    expect(splitToken("cosmos_oat_0a_s_e")).toEqual({ kind: "ACCESS", prefix: "0a", secret: "s_e" });
    expect(splitToken("cosmos_ort_0a_s")?.kind).toBe("REFRESH");
    expect(splitToken("cosmos_0a_oat_s")).toBeNull();
  });
});

describe("scopes", () => {
  it("drops what Cosmos doesn't offer", () => {
    expect(parseScope("items:write bogus  read mcp read")).toEqual(["mcp", "read", "items:write"]);
  });
  it("never offers deleting", () => {
    expect(OAUTH_SCOPES).not.toContain("items:delete");
    expect(GRANTABLE_SCOPES).not.toContain("items:delete");
  });
});

describe("clients", () => {
  it("knows a metadata document's address", () => {
    expect(isMetadataClientId("https://claude.ai/oauth/claude-code-client-metadata")).toBe(true);
    for (const bad of ["http://a.test/x", "https://a.test/", "https://a.test", "https://u:p@a.test/x", "https://a.test/x#y", "https://a.test/x/../y", "1234"]) {
      expect(isMetadataClientId(bad), bad).toBe(false);
    }
  });
  it("lists a self-registered client only by its id, never by a host it claims", () => {
    const only = { clientAllowlistOnly: true, allowedClients: ["claude.ai"] };
    expect(clientAllowed({ clientId: "https://claude.ai/x", registrationType: "CIMD" }, only)).toBe(true);
    expect(clientAllowed({ clientId: "https://claude.ai.evil.test/x", registrationType: "CIMD" }, only)).toBe(false);
    expect(clientAllowed({ clientId: "abc", registrationType: "DCR" }, only)).toBe(false);
    expect(clientAllowed({ clientId: "abc", registrationType: "DCR" }, { ...only, allowedClients: ["abc"] })).toBe(true);
    expect(clientAllowed({ clientId: "abc", registrationType: "DCR" }, { ...only, clientAllowlistOnly: false })).toBe(true);
  });
});

it("counts one IPv6 network as one caller", () => {
  expect(limitKey("203.0.113.9")).toBe("203.0.113.9");
  expect(limitKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
  expect(limitKey("2001:db8:1:2::9")).toBe(limitKey("2001:0db8:1:2:ffff::1"));
  expect(limitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(limitKey(null)).toBe("anon");
});
