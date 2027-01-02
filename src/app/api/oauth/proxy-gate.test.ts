// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ prisma: { session: { findUnique: vi.fn().mockResolvedValue(null) } } }));
vi.mock("@/lib/cutover/freeze", async (orig) => ({ ...(await orig<object>()), isPathOrgFrozen: async () => false }));
import { proxy } from "@/proxy";

const call = (method: string, path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`https://cosmos.test${path}`, { method, headers: { host: "cosmos.test", ...headers } }));
const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";

describe("what an app reaches with no session", () => {
  it("is discovery, the authorize address and the three endpoints it calls itself", async () => {
    expect(passed(await call("GET", "/.well-known/oauth-authorization-server"))).toBe(true);
    expect(passed(await call("GET", "/oauth/authorize?client_id=x"))).toBe(true);
    for (const p of ["token", "revoke", "register"]) {
      // From another site's origin, as a browser-based client would call it.
      expect(passed(await call("POST", `/api/oauth/${p}`, { origin: "https://elsewhere.test" })), p).toBe(true);
    }
  });

  it("isn't the consent page or its answer", async () => {
    const page = await call("GET", "/oauth/consent/abc");
    expect(page.status).toBe(307);
    expect(page.headers.get("location")).toContain(`/login?next=${encodeURIComponent("/oauth/consent/abc")}`);
    expect((await call("POST", "/api/oauth/requests/abc", { origin: "https://cosmos.test" })).status).toBe(401);
  });
});

it("keeps the approval page and its answer behind the person's own session and site", async () => {
  expect((await call("GET", "/approve/abc")).headers.get("location")).toContain(`/login?next=${encodeURIComponent("/approve/abc")}`);
  expect((await call("POST", "/api/approvals/abc", { origin: "https://cosmos.test" })).status).toBe(401);
  expect((await call("POST", "/api/approvals/abc", { origin: "https://elsewhere.test", cookie: "session=x" })).status).toBe(403);
  expect((await call("POST", "/api/approvals/abc", { cookie: "session=x" })).status).toBe(403);
});

it("refuses another site answering the consent page for a signed-in person", async () => {
  const res = await call("POST", "/api/oauth/requests/abc", { origin: "https://elsewhere.test", cookie: "session=x" });
  expect(res.status).toBe(403);
});

it("keeps an access token out of the REST API, with or without a cookie", async () => {
  for (const extra of [{}, { cookie: "session=x" }] as Record<string, string>[]) {
    const res = await call("GET", "/api/v1/orgs", { authorization: "Bearer cosmos_oat_0a_secret", ...extra });
    expect(res.status).toBe(401);
  }
});
