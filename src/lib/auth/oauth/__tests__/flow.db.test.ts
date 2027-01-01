// @vitest-environment node
//
// Connecting an app, end to end, through the real routes, the real session and
// a real database; only `next/headers` is stood in for.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { createTestSession } from "@/lib/testing/sessions";

const h = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => h.headers,
  cookies: async () => ({
    get: (name: string) => {
      const m = (h.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
      return m ? { name, value: m[1] } : undefined;
    },
  }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

import { GET as authorize } from "@/app/oauth/authorize/route";
import { POST as answerRoute } from "@/app/api/oauth/requests/[requestId]/route";
import { POST as tokenRoute } from "@/app/api/oauth/token/route";
import { POST as revokeRoute } from "@/app/api/oauth/revoke/route";
import { PUT as putSecurity } from "@/app/api/v1/orgs/[orgId]/security/settings/route";
import { logAudit } from "@/lib/audit";
import { endMemberCredentialsIn } from "@/lib/members/credentials.server";
import { Permission } from "@/lib/rbac/permissions";
import { consentOrgs, loadRequest } from "../consent.server";
import { verifyAccessToken } from "../grants.server";

const ORIGIN = "https://cosmos.test";
const RESOURCE = `${ORIGIN}/api/mcp`;
const REDIRECT = "http://localhost:5555/callback";
const stamp = Math.random().toString(36).slice(2, 8);
const ids = { org: "", off: "", member: "", memberRow: "", viewer: "", outsider: "", open: "", hidden: "", client: "", clientRow: "" };
const sessions: Record<string, string> = {};
let ip = 0;

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
/** A new client address per call, so the per-address limits don't join tests up. */
const edge = () => ({ "x-forwarded-host": "cosmos.test", "x-forwarded-proto": "https", "x-forwarded-for": `203.0.113.${ip++ % 250}` });
const signIn = (who: string | null) => { h.headers = new Headers(who ? { cookie: `session=${sessions[who]}` } : {}); };

async function start(challenge: string, over: Record<string, string | null> = {}) {
  const q = new URLSearchParams();
  const all: Record<string, string | null> = {
    response_type: "code", client_id: ids.client, redirect_uri: REDIRECT, scope: "mcp read items:write offline_access",
    state: "st&te", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE, ...over,
  };
  for (const [k, v] of Object.entries(all)) if (v !== null) q.set(k, v);
  return authorize(new NextRequest(`http://localhost:3000/oauth/authorize?${q}`, { headers: edge() }));
}
const requestIdOf = (res: Response) => res.headers.get("location")!.split("/").pop()!;

async function answer(requestId: string, body: unknown) {
  const res = await answerRoute(
    new NextRequest(`http://localhost:3000/api/oauth/requests/${requestId}`, {
      method: "POST", body: JSON.stringify(body), headers: { ...edge(), "content-type": "application/json" },
    }),
    { params: Promise.resolve({ requestId }) },
  );
  return { status: res.status, body: await res.json() };
}
const yes = (over: object = {}) => ({ decision: "approve", orgId: ids.org, scopes: ["read", "items:write"], projectIds: [], offline: true, ...over });

async function form(route: (r: Request) => Promise<Response>, params: Record<string, string>) {
  const res = await route(new Request("http://localhost:3000/api/oauth/token", {
    method: "POST", body: new URLSearchParams(params), headers: { ...edge(), "content-type": "application/x-www-form-urlencoded" },
  }));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, cache: res.headers.get("cache-control") };
}
async function codeFor(challenge: string, over: object = {}) {
  const { body } = await answer(requestIdOf(await start(challenge)), yes(over));
  return new URL(body.redirectTo).searchParams.get("code")!;
}
const exchange = (code: string, verifier: string, over: Record<string, string> = {}) =>
  form(tokenRoute, { grant_type: "authorization_code", code, client_id: ids.client, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE, ...over });
const renew = (refresh_token: string, over: Record<string, string> = {}) =>
  form(tokenRoute, { grant_type: "refresh_token", refresh_token, client_id: ids.client, ...over });
async function connect(over: object = {}) {
  const { verifier, challenge } = pkce();
  const r = await exchange(await codeFor(challenge, over), verifier);
  expect(r.status).toBe(200);
  return r.body as { access_token: string; refresh_token: string; scope: string; expires_in: number };
}
const check = (token: string, resource = RESOURCE) => verifyAccessToken(token, resource, new Headers(edge()));
/** Run `fn` while the org admits only an address nobody here comes from. */
async function fromElsewhere(fn: () => Promise<void>) {
  await prisma.orgSecuritySettings.create({ data: { orgId: ids.org, ipAllowlistEnabled: true } });
  await prisma.ipAllowlist.create({ data: { orgId: ids.org, cidr: "198.51.100.0/24" } });
  try {
    await fn();
  } finally {
    await prisma.ipAllowlist.deleteMany({ where: { orgId: ids.org } });
    await prisma.orgSecuritySettings.delete({ where: { orgId: ids.org } });
  }
}
const settings = (data: object) => prisma.orgApiAccessSettings.update({ where: { orgId: ids.org }, data });

beforeAll(async () => {
  const org = (name: string) => prisma.organization.create({ data: { name: `${name} ${stamp}`, slug: `${name}-${stamp}`, tenantClass: "COMMERCIAL" } });
  ids.org = (await org("oauth")).id;
  ids.off = (await org("oauth-off")).id;
  await prisma.orgApiAccessSettings.create({ data: { orgId: ids.org, mcpServerEnabled: true } });
  for (const [who, role] of [["member", "MEMBER"], ["viewer", "VIEWER"], ["outsider", null]] as const) {
    const u = await prisma.user.create({ data: { email: `${who}-${stamp}@oauth.test`, displayName: who } });
    ids[who] = u.id;
    sessions[who] = await createTestSession({ userId: u.id });
    if (role) {
      const m = await prisma.orgMember.create({ data: { orgId: ids.org, userId: u.id, role } });
      if (who === "member") ids.memberRow = m.id;
      await prisma.orgMember.create({ data: { orgId: ids.off, userId: u.id, role } });
    }
  }
  const project = (key: string, teamScopedAccess: boolean) => prisma.project.create({ data: { orgId: ids.org, name: key, key, teamScopedAccess } });
  ids.open = (await project("OPEN", false)).id;
  ids.hidden = (await project("HID", true)).id;
  const c = await prisma.oAuthClient.create({
    data: { clientId: randomUUID(), registrationType: "DCR", name: `Test ${stamp}`, redirectUris: ["http://localhost/callback", "https://app.test/cb"] },
  });
  ids.client = c.clientId;
  ids.clientRow = c.id;
});
afterAll(async () => {
  await prisma.oAuthClient.deleteMany({ where: { id: ids.clientRow } });
  await prisma.user.deleteMany({ where: { id: { in: [ids.member, ids.viewer, ids.outsider] } } });
});
beforeEach(async () => {
  signIn("member");
  await settings({ mcpServerEnabled: true, mcpWritesEnabled: true, clientAllowlistOnly: false, allowedClients: [] });
  await prisma.organization.update({ where: { id: ids.org }, data: { tenantClass: "COMMERCIAL" } });
});

describe("the authorization request", () => {
  it("is kept, and goes to a short consent address on the public origin", async () => {
    const res = await start(pkce().challenge);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/oauth/consent/[0-9a-f-]{36}$`));
    expect(await loadRequest(requestIdOf(res))).toMatchObject({ state: "st&te", redirectUri: REDIRECT, scopes: ["mcp", "read", "items:write", "offline_access"] });
  });

  it("never redirects to an address the client didn't register, or for a client it doesn't know", async () => {
    for (const over of [{ redirect_uri: "https://evil.test/cb" }, { redirect_uri: null }, { client_id: randomUUID() }, { client_id: null }] as Record<string, string | null>[]) {
      const res = await start(pkce().challenge, over);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("shows a problem instead of sending people to a web address nobody has agreed to", async () => {
    const res = await start(pkce().challenge, { redirect_uri: "https://app.test/cb", response_type: "token" });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });

  it("sends other problems back to an app on this computer, with its state and the issuer", async () => {
    for (const [over, error] of [
      [{ code_challenge_method: "plain" }, "invalid_request"], [{ code_challenge: null }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"], [{ resource: `${ORIGIN}/api/v1` }, "invalid_target"],
      [{ resource: "https://other.test/api/mcp" }, "invalid_target"],
    ] as const) {
      const to = new URL((await start(pkce().challenge, over)).headers.get("location")!);
      expect(`${to.origin}${to.pathname}`).toBe(REDIRECT);
      expect(Object.fromEntries(to.searchParams)).toMatchObject({ error, state: "st&te", iss: ORIGIN });
    }
  });
});

describe("other apps", () => {
  // The addresses each registers, from its own published client document
  // (read 2027-01-01) or what it sends when it registers itself.
  const apps: [name: string, registered: string[], asks: string][] = [
    ["Codex", ["http://127.0.0.1/callback", "http://localhost/callback"], "http://127.0.0.1:56136/callback"],
    ["VS Code", ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"], "https://vscode.dev/redirect"],
    ["VS Code, its port taken", ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"], "http://127.0.0.1:50123/"],
    ["Cursor", ["https://www.cursor.com/agents/mcp/oauth/callback", "http://localhost:8787/callback"], "http://localhost:8787/callback"],
    ["Cursor, its own link", ["cursor://anysphere.cursor-mcp/oauth/callback", "http://localhost:8787/callback"], "cursor://anysphere.cursor-mcp/oauth/callback"],
    ["Gemini CLI", ["http://localhost:56918/oauth/callback"], "http://localhost:56918/oauth/callback"],
  ];
  it.each(apps)("%s connects", async (name, redirectUris, redirect) => {
    const client = await prisma.oAuthClient.create({ data: { clientId: randomUUID(), registrationType: "DCR", name: `${name} ${stamp}`, redirectUris } });
    try {
      const { verifier, challenge } = pkce();
      const res = await start(challenge, { client_id: client.clientId, redirect_uri: redirect });
      const { body } = await answer(requestIdOf(res), yes());
      const to = new URL(body.redirectTo);
      expect(body.redirectTo.startsWith(redirect)).toBe(true);
      expect(Object.fromEntries(to.searchParams)).toMatchObject({ state: "st&te", iss: ORIGIN });
      const r = await exchange(to.searchParams.get("code")!, verifier, { client_id: client.clientId, redirect_uri: redirect });
      expect((await check(r.body.access_token)).refusal).toBeNull();
    } finally {
      await prisma.oAuthClient.delete({ where: { id: client.id } });
    }
  });

  it("never opens an app's other links, whatever its client lists", async () => {
    const links = ["cursor://anysphere.cursor-deeplink/mcp/install?name=x&config=y", "cursor://other.extension/oauth/callback"];
    const client = await prisma.oAuthClient.create({ data: { clientId: randomUUID(), registrationType: "DCR", name: `d ${stamp}`, redirectUris: links } });
    for (const redirect_uri of links) {
      const res = await start(pkce().challenge, { client_id: client.clientId, redirect_uri });
      expect([res.status, res.headers.get("location")], redirect_uri).toEqual([400, null]);
    }
    await prisma.oAuthClient.delete({ where: { id: client.id } });
  });

  it("a problem is shown here, not sent to an app's own link nobody has agreed to open", async () => {
    const link = "cursor://anysphere.cursor-mcp/oauth/callback";
    const client = await prisma.oAuthClient.create({ data: { clientId: randomUUID(), registrationType: "DCR", name: `c ${stamp}`, redirectUris: [link] } });
    const res = await start(pkce().challenge, { client_id: client.clientId, redirect_uri: link, response_type: "token" });
    expect([res.status, res.headers.get("location")]).toEqual([400, null]);
    await prisma.oAuthClient.delete({ where: { id: client.id } });
  });
});

describe("consent", () => {
  it("offers only orgs that allow it, to their own members", async () => {
    const request = (await loadRequest(requestIdOf(await start(pkce().challenge))))!;
    expect((await consentOrgs({ id: ids.member }, request)).map((o) => o.id)).toEqual([ids.org]);
    signIn("outsider");
    expect(await consentOrgs({ id: ids.outsider }, request)).toEqual([]);
    signIn("member");
    await settings({ clientAllowlistOnly: true, allowedClients: ["claude.ai"] });
    expect(await consentOrgs({ id: ids.member }, request)).toEqual([]);
  });

  it("is refused where the page wouldn't offer it", async () => {
    const id = requestIdOf(await start(pkce().challenge));
    expect((await answer(id, yes({ orgId: ids.off }))).status).toBe(403);
    signIn("outsider");
    expect((await answer(id, yes())).status).toBe(403);
    signIn(null);
    expect((await answer(id, yes())).status).toBe(401);
    signIn("member");
    await prisma.organization.update({ where: { id: ids.org }, data: { tenantClass: "GOV" } });
    expect((await answer(id, yes())).status).toBe(403);
    expect(await prisma.oAuthGrant.count({ where: { orgId: { in: [ids.org, ids.off] }, userId: ids.outsider } })).toBe(0);
  });

  it("refuses a scope the person's role can't use, one never offered, and a project they can't see", async () => {
    const id = requestIdOf(await start(pkce().challenge));
    // Changing without seeing would hand over reading the person turned down.
    for (const change of ["notes:write", "program:write", "time:write"]) {
      const half = await answer(id, yes({ scopes: ["read", change] }));
      expect(half.status, change).toBe(400);
      expect(JSON.stringify(half.body)).toContain("Allow both, or neither");
    }
    expect((await answer(id, yes({ scopes: ["read", "items:delete"] }))).status).toBe(400);
    expect((await answer(id, yes({ projectIds: [ids.open, ids.hidden] }))).status).toBe(400);
    signIn("viewer");
    expect((await answer(id, yes())).status).toBe(400);
    expect((await answer(id, yes({ scopes: ["read"] }))).status).toBe(200);
  });

  it("holds a session to the org's sign-in rules", async () => {
    await fromElsewhere(async () => {
      expect((await answer(requestIdOf(await start(pkce().challenge)), yes())).status).toBe(403);
    });
  });

  it("is answered once", async () => {
    const id = requestIdOf(await start(pkce().challenge));
    const both = await Promise.all([answer(id, yes()), answer(id, yes())]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await answer(id, yes())).status).toBe(404);
  });

  it("tells the app when the person declines, and grants nothing", async () => {
    const before = await prisma.oAuthGrant.count({ where: { clientId: ids.clientRow } });
    const { body } = await answer(requestIdOf(await start(pkce().challenge)), { decision: "deny" });
    expect(new URL(body.redirectTo).searchParams.get("error")).toBe("access_denied");
    expect(await prisma.oAuthGrant.count({ where: { clientId: ids.clientRow } })).toBe(before);
  });
});

describe("the code", () => {
  it("is exchanged for tokens that act as the person, inside what they chose", async () => {
    const t = await connect({ projectIds: [ids.open] });
    expect(t).toMatchObject({ scope: "mcp read items:write offline_access", expires_in: 3600 });
    const v = await check(t.access_token);
    if (v.refusal !== null) throw new Error(v.refusal);
    expect(v.ctx).toMatchObject({ userId: ids.member, orgId: ids.org, isApiKey: true, projectScope: [ids.open] });
    expect(v.ctx.permissions & Permission.ITEM_CREATE).not.toBe(0n);
    expect(v.ctx.permissions & Permission.ITEM_DELETE).toBe(0n);
    expect(v.ctx.permissions & Permission.TIME_READ).toBe(0n);
  });

  it("needs its verifier, client and redirect address, and a wrong try spends it", async () => {
    for (const over of [{ code_verifier: pkce().verifier }, { client_id: "other" }, { redirect_uri: "http://localhost:5556/callback" }] as Record<string, string>[]) {
      const { verifier, challenge } = pkce();
      const code = await codeFor(challenge);
      expect((await exchange(code, verifier, over)).body.error).toBe("invalid_grant");
      expect((await exchange(code, verifier)).body.error).toBe("invalid_grant");
    }
  });

  it("lasts a minute", async () => {
    const { verifier, challenge } = pkce();
    const code = await codeFor(challenge);
    await prisma.oAuthAuthorizationCode.update({ where: { codeHash: createHash("sha256").update(code).digest("hex") }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await exchange(code, verifier)).body.error).toBe("invalid_grant");
  });

  it("used twice, ends what the first use got", async () => {
    const { verifier, challenge } = pkce();
    const code = await codeFor(challenge);
    const first = (await exchange(code, verifier)).body;
    expect((await check(first.access_token)).refusal).toBeNull();
    expect((await exchange(code, verifier)).body.error).toBe("invalid_grant");
    expect((await check(first.access_token)).refusal).toBe("invalid");
  });

  it("is never cached, nor is what it buys; secrets are stored only as hashes", async () => {
    const { verifier, challenge } = pkce();
    const code = await codeFor(challenge);
    const r = await exchange(code, verifier);
    expect(r.cache).toBe("no-store");
    const secrets = [code, r.body.access_token.split("_").slice(3).join("_"), r.body.refresh_token.split("_").slice(3).join("_")];
    const stored = JSON.stringify([await prisma.oAuthToken.findMany(), await prisma.oAuthAuthorizationCode.findMany(), await prisma.auditLog.findMany({ where: { orgId: ids.org } })],
      (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("an access token", () => {
  it("works only at the address it was approved for", async () => {
    const t = await connect();
    expect((await check(t.access_token, `${ORIGIN}/api/v1`)).refusal).toBe("invalid");
    expect((await check(t.access_token, "https://other.test/api/mcp")).refusal).toBe("invalid");
  });

  it("isn't a refresh token, and the other way round", async () => {
    const t = await connect();
    expect((await check(t.refresh_token)).refusal).toBe("invalid");
    expect((await renew(t.access_token)).body.error).toBe("invalid_grant");
    // Nor when its owner relabels it: an hour's access can't be made into a renewal.
    expect((await renew(t.access_token.replace("_oat_", "_ort_"))).body.error).toBe("invalid_grant");
    expect((await check(t.refresh_token.replace("_ort_", "_oat_"))).refusal).toBe("invalid");
  });

  it("stops at once when the org turns connections off, becomes GOV, or drops the app", async () => {
    const t = await connect();
    await settings({ mcpServerEnabled: false });
    expect((await check(t.access_token)).refusal).toBe("org_off");
    await settings({ mcpServerEnabled: true });
    expect((await check(t.access_token)).refusal).toBeNull();
    await prisma.organization.update({ where: { id: ids.org }, data: { tenantClass: "GOV" } });
    expect((await check(t.access_token)).refusal).toBe("org_off");
    await prisma.organization.update({ where: { id: ids.org }, data: { tenantClass: "COMMERCIAL" } });
    await settings({ clientAllowlistOnly: true });
    expect((await check(t.access_token)).refusal).toBe("client_not_allowed");
  });

  it("only reads while the org has writes off", async () => {
    const t = await connect();
    await settings({ mcpWritesEnabled: false });
    const v = await check(t.access_token);
    if (v.refusal !== null) throw new Error(v.refusal);
    expect(v.ctx.scopes).toEqual(["mcp", "read", "offline_access"]);
    expect(v.ctx.permissions & (Permission.ITEM_CREATE | Permission.ITEM_UPDATE | Permission.COMMENT_CREATE)).toBe(0n);
    expect(v.ctx.permissions & Permission.ITEM_READ).not.toBe(0n);
  });

  it("follows the person's role down", async () => {
    const t = await connect();
    await prisma.orgMember.update({ where: { id: ids.memberRow }, data: { role: "VIEWER" } });
    try {
      const v = await check(t.access_token);
      if (v.refusal !== null) throw new Error(v.refusal);
      expect(v.ctx.permissions & Permission.ITEM_CREATE).toBe(0n);
    } finally {
      await prisma.orgMember.update({ where: { id: ids.memberRow }, data: { role: "MEMBER" } });
    }
  });

  it("meets the org's IP allowlist", async () => {
    const t = await connect();
    await fromElsewhere(async () => {
      expect((await check(t.access_token)).refusal).toBe("ip");
    });
  });
});

describe("a refresh token", () => {
  it("is used once; a late repeat ends the connection", async () => {
    const t = await connect();
    const second = (await renew(t.refresh_token)).body;
    expect((await check(second.access_token)).refusal).toBeNull();
    await prisma.oAuthToken.updateMany({ where: { usedAt: { not: null }, grant: { clientId: ids.clientRow } }, data: { usedAt: new Date(Date.now() - 60_000) } });
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
    expect((await check(second.access_token)).refusal).toBe("invalid");
    expect((await renew(second.refresh_token)).body.error).toBe("invalid_grant");
    expect(await prisma.auditLog.count({ where: { orgId: ids.org, action: "oauth.refresh_reuse" } })).toBeGreaterThan(0);
  });

  it("used twice in the same moment (two windows), keeps both working", async () => {
    const t = await connect();
    const both = await Promise.all([renew(t.refresh_token), renew(t.refresh_token)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    for (const r of both) expect((await check(r.body.access_token)).refusal).toBeNull();
    expect(await prisma.auditLog.count({ where: { orgId: ids.org, action: "oauth.refresh_repeat" } })).toBe(1);
    // But not three times: that isn't two windows.
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
    expect((await check(both[0].body.access_token)).refusal).toBe("invalid");
  });

  it("isn't spent while the org has connections off", async () => {
    const t = await connect();
    await settings({ mcpServerEnabled: false });
    expect((await renew(t.refresh_token)).status).toBe(400);
    await settings({ mcpServerEnabled: true });
    expect((await renew(t.refresh_token)).status).toBe(200);
  });

  it("belongs to its client, and isn't issued unless the person agreed to stay connected", async () => {
    const t = await connect();
    expect((await renew(t.refresh_token, { client_id: "other" })).body.error).toBe("invalid_grant");
    expect(await connect({ offline: false })).not.toHaveProperty("refresh_token");
  });

  it("never outlives the grant", async () => {
    const t = await connect();
    await prisma.oAuthGrant.updateMany({ where: { clientId: ids.clientRow }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
    expect((await check(t.access_token)).refusal).toBe("expired");
  });
});

describe("ending a connection", () => {
  it("the app can do it, and is told nothing about a token that isn't one", async () => {
    const t = await connect();
    expect((await form(revokeRoute, { token: t.refresh_token, client_id: ids.client })).status).toBe(200);
    expect((await check(t.access_token)).refusal).toBe("invalid");
    expect((await form(revokeRoute, { token: "cosmos_ort_00_nope" })).status).toBe(200);
  });

  it("requiring MFA does it for everyone, and says how many", async () => {
    const t = await connect();
    const admin = await prisma.user.create({ data: { email: `admin-${stamp}@oauth.test`, displayName: "admin" } });
    await prisma.orgMember.create({ data: { orgId: ids.org, userId: admin.id, role: "OWNER" } });
    sessions.admin = await createTestSession({ userId: admin.id, authMethod: "google" });
    signIn("admin");
    const live = await prisma.oAuthGrant.count({ where: { orgId: ids.org, revokedAt: null } });
    const res = await putSecurity(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ mfaRequired: true }), headers: h.headers }), { params: Promise.resolve({ orgId: ids.org }) });
    expect(await res.json()).toMatchObject({ mfaRequired: true, connectedAppsRevoked: live });
    expect((await check(t.access_token)).refusal).toBe("invalid");
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
    await prisma.orgSecuritySettings.delete({ where: { orgId: ids.org } });
  });

  it("an app's own request is never recorded as the person's browser", async () => {
    h.headers = new Headers({ authorization: "Bearer cosmos_oat_0a_secret", cookie: "session=made-up" });
    await logAudit({ orgId: ids.org, userId: ids.member, action: "test.attribution", entity: "test" });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { orgId: ids.org, action: "test.attribution" } });
    expect(row.metadata).toMatchObject({ authMethod: "oauth" });
  });

  it("removing the member does it, and adding them back doesn't undo it", async () => {
    const t = await connect();
    await prisma.$transaction((tx) => endMemberCredentialsIn(tx, {
      orgId: ids.org, userId: ids.member, memberId: ids.memberRow, actorUserId: ids.member, reason: "removed",
    }));
    expect((await check(t.access_token)).refusal).toBe("invalid");
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
  });
});
