// @vitest-environment node
//
// Microsoft sign-in with partner directories (Admin → Sign-in providers:
// Partner directories + Partner email domains).
//
//   - Tokens from the pinned directory follow today's rules, unchanged.
//   - A token from a listed partner directory may only CREATE a new account,
//     for an address on a partner email domain that has a current invitation.
//     It never links to an existing account by address (that account connects
//     Microsoft from Profile), never reaches a platform admin's address, and is
//     re-checked against the settings right before anything is written.
//   - Every other directory is refused before any identity lookup.
//
// Real routes, real database, real settings row (sealed with a test vault key),
// so a settings save in the middle of a sign-in is a real save. Microsoft is
// faked at the HTTP boundary; `h.duringExchange` runs while the code is being
// exchanged, i.e. after the callback's first settings read and before its
// re-checks.
import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";

import { prisma, prismaUnfiltered } from "@/lib/db/client";
import { sessionRowId } from "@/lib/auth/session-id";
import { createTestSession } from "@/lib/testing/sessions";
import { SESSION_COOKIE } from "@/lib/auth/client";
import { MS_AUTHORITY_COOKIE, MS_STATE_COOKIE } from "@/lib/auth/microsoft";
import { CONNECT_COOKIE, connectCookieValue } from "@/lib/auth/connect-sign-in";
import { getProviderConfig, getProviderStatus, setProviderConfig, StaleProviderConfigError } from "@/lib/auth/provider-config";
import { provisionEmailPasswordInvite } from "@/lib/auth/invite-credentials";

import { GET as callback } from "./route";
import { GET as startSignIn } from "../route";
import { POST as startMsConnect } from "../connect/route";

const h = vi.hoisted(() => ({
  duringExchange: null as null | (() => Promise<void>),
  tokenUrls: [] as string[],
}));

const stamp = Math.random().toString(36).slice(2, 8);
const T_HOME = "11111111-1111-4111-8111-111111111111";
const T_PARTNER = "22222222-2222-4222-8222-222222222222";
const T_UNLISTED = "33333333-3333-4333-8333-333333333333";
const PARTNER_DOMAIN = `partner-${stamp}.test`;
const HOME_DOMAIN = `home-${stamp}.test`;
const CLIENT_ID = "00000000-0000-4000-8000-0000000000aa";
let oidSeq = 0;
const newOid = () => `${String(++oidSeq).padStart(8, "0")}-bbbb-4bbb-8bbb-${stamp}000000`.slice(0, 36);
const addr = (local: string, domain = PARTNER_DOMAIN) => `${local}-${stamp}@${domain}`;

type FakeIdentity = {
  tid: string;
  oid: string;
  upn: string;
  email?: string;
  xmsEdov?: boolean;
  acct?: number;
  iss?: string;
};
/** The identity each authorization code stands for (concurrent sign-ins
 *  each get their own). */
const byCode = new Map<string, FakeIdentity>();
let codeSeq = 0;

const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function idToken(id: FakeIdentity): string {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    aud: CLIENT_ID,
    iss: id.iss ?? `https://login.microsoftonline.com/${id.tid}/v2.0`,
    exp: now + 3600,
    tid: id.tid,
    oid: id.oid,
    preferred_username: id.upn,
    name: "Partner Person",
  };
  if (id.email !== undefined) claims.email = id.email;
  if (id.xmsEdov !== undefined) claims.xms_edov = id.xmsEdov;
  if (id.acct !== undefined) claims.acct = id.acct;
  return `${b64url({ alg: "RS256" })}.${b64url(claims)}.c2ln`;
}

const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (/^https:\/\/login\.microsoftonline\.com\/[^/]+\/oauth2\/v2\.0\/token$/.test(url)) {
    h.tokenUrls.push(url);
    const code = new URLSearchParams(String(init?.body ?? "")).get("code") ?? "";
    const id = byCode.get(code);
    if (!id) throw new Error(`no identity for code ${code}`);
    if (h.duringExchange) await h.duringExchange();
    return new Response(JSON.stringify({ access_token: "at", id_token: idToken(id) }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`unexpected fetch in test: ${url}`);
});

let ipCounter = 0;
const nextIp = () => `10.88.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

const createdUserIds: string[] = [];
const orgIds: string[] = [];

type Result = { userId: string | null; error: string | null; location: URL; res: NextResponse };

/** The callback, for `identity`, with the given cookies (state st4te). */
async function callbackFor(identity: FakeIdentity, cookie: string, query?: string): Promise<Result> {
  const code = `c0de-${++codeSeq}`;
  byCode.set(code, identity);
  query = (query ?? "code=CODE&state=st4te").replace("CODE", code);
  const req = new NextRequest(`http://localhost/api/auth/microsoft/callback?${query}`, {
    headers: { cookie, "x-forwarded-for": nextIp() },
  });
  const res = await callback(req);
  const location = new URL(res.headers.get("location") ?? "/", "http://localhost");
  const error = location.searchParams.get("error") ?? location.searchParams.get("connect_error");
  const sessionId = res.cookies.get(SESSION_COOKIE)?.value;
  if (!sessionId) return { userId: null, error, location, res };
  const session = await prisma.session.findUnique({ where: { id: sessionRowId(sessionId) }, select: { userId: true } });
  if (session && !createdUserIds.includes(session.userId)) createdUserIds.push(session.userId);
  return { userId: session?.userId ?? null, error, location, res };
}

/** A sign-in round trip as the start route records it (sign-in mode). */
const signIn = (identity: FakeIdentity, authority = "organizations") =>
  callbackFor(identity, `${MS_STATE_COOKIE}=st4te; ${MS_AUTHORITY_COOKIE}=st4te:${authority}:signin`);

/** A Connect round trip for `sessionId`. */
async function connect(identity: FakeIdentity, sessionId: string) {
  const intent = connectCookieValue({ provider: "microsoft", state: "st4te", sessionId, returnTo: "/acme/settings/profile" });
  return callbackFor(
    identity,
    `${MS_STATE_COOKIE}=st4te; ${MS_AUTHORITY_COOKIE}=st4te:organizations:connect; ${CONNECT_COOKIE}=${intent}; ${SESSION_COOKIE}=${sessionId}`,
  );
}

/** Save the Microsoft settings for real, as the admin form does. */
async function configure(input: {
  tenant?: string;
  partnerTenants?: string[];
  partnerDomains?: string[];
  trustedDomains?: string[];
  enabled?: boolean;
  clientId?: string;
}) {
  const { revision } = await getProviderStatus("microsoft");
  await setProviderConfig("microsoft", {
    clientId: input.clientId ?? CLIENT_ID,
    clientSecret: "ms-secret",
    tenant: input.tenant ?? T_HOME,
    enabled: input.enabled ?? true,
    trustedDomains: input.trustedDomains ?? [HOME_DOMAIN],
    partnerTenants: input.partnerTenants ?? [T_PARTNER],
    partnerDomains: input.partnerDomains ?? [PARTNER_DOMAIN],
    revision,
  });
}

async function mkUser(email: string, extra: Record<string, unknown> = {}) {
  const u = await prisma.user.create({ data: { email, displayName: email.split("@")[0], ...extra } });
  createdUserIds.push(u.id);
  return u.id;
}
const allow = (email: string) => prisma.allowedEmail.upsert({ where: { email }, update: {}, create: { email } });
async function mkOrg(allowedDomains: string[] = []) {
  const slug = `pd-${stamp}-${orgIds.length}`;
  const id = (await prisma.organization.create({ data: { name: slug, slug } })).id;
  orgIds.push(id);
  if (allowedDomains.length) await prisma.orgSecuritySettings.create({ data: { orgId: id, allowedDomains } });
  return id;
}
async function invite(email: string, orgId: string, opts: { expired?: boolean } = {}) {
  await allow(email);
  return prisma.invitation.create({
    data: { orgId, email, expiresAt: new Date(Date.now() + (opts.expired ? -1 : 1) * 86_400_000) },
  });
}
const accountsAt = (email: string) => prisma.user.count({ where: { email: { equals: email, mode: "insensitive" } } });
const bindingsOf = (oid: string) => prisma.microsoftIdentity.count({ where: { objectId: oid } });
const isMember = async (orgId: string, userId: string) =>
  (await prisma.orgMember.count({ where: { orgId, userId } })) > 0;
async function sessionFor(userId: string) {
  const token = `pd-${stamp}-${Math.random().toString(36).slice(2)}`;
  return createTestSession({ token, userId, expiresAt: new Date(Date.now() + 3_600_000), authMethod: "password" });
}

const ORIGINAL_VAULT = process.env.SSO_VAULT_KEY;
let homeOrg = "";

beforeAll(async () => {
  process.env.SSO_VAULT_KEY = crypto.randomBytes(32).toString("base64");
  delete process.env.SSO_VAULT_KEYS;
  delete process.env.SSO_VAULT_ACTIVE_KID;
  vi.stubGlobal("fetch", fakeFetch);
  await prisma.authProviderConfig.deleteMany({ where: { provider: "microsoft" } });
  homeOrg = await mkOrg();
});

beforeEach(async () => {
  h.duringExchange = null;
  h.tokenUrls = [];
  vi.stubEnv("MICROSOFT_TRUSTED_DOMAINS", "");
  vi.stubEnv("INTERNAL_ADMINS", "");
  vi.stubEnv("ALLOWED_EMAILS", "");
  await configure({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.stubGlobal("fetch", fakeFetch);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.authProviderConfig.deleteMany({ where: { provider: "microsoft" } });
  if (ORIGINAL_VAULT === undefined) delete process.env.SSO_VAULT_KEY;
  else process.env.SSO_VAULT_KEY = ORIGINAL_VAULT;
  const strays = await prisma.user.findMany({ where: { email: { contains: stamp } }, select: { id: true } });
  const ids = [...new Set([...createdUserIds, ...strays.map((u) => u.id)])];
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.microsoftIdentity.deleteMany({ where: { userId: { in: ids } } });
  await prismaUnfiltered.orgMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.invitation.deleteMany({ where: { email: { contains: stamp } } });
  await prisma.allowedEmail.deleteMany({ where: { email: { contains: stamp } } });
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
});

describe("start routes record the authority", () => {
  it("sign-in starts at /organizations/ with a list, and sets the authority cookie", async () => {
    const res = await startSignIn(new NextRequest("http://localhost/api/auth/microsoft", { headers: { "x-forwarded-for": nextIp() } }));
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain("https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
    const state = new URL(loc).searchParams.get("state");
    expect(res.cookies.get(MS_AUTHORITY_COOKIE)?.value).toBe(`${state}:organizations:signin`);
  });

  it("without a list, starts at the pinned tenant, as before", async () => {
    await configure({ partnerTenants: [], partnerDomains: [] });
    const res = await startSignIn(new NextRequest("http://localhost/api/auth/microsoft", { headers: { "x-forwarded-for": nextIp() } }));
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain(`https://login.microsoftonline.com/${T_HOME}/oauth2/v2.0/authorize`);
    expect(res.cookies.get(MS_AUTHORITY_COOKIE)?.value).toMatch(new RegExp(`:${T_HOME}:signin$`));
  });

  it("Microsoft Connect starts at /organizations/ and records a connect", async () => {
    const userId = await mkUser(addr("conn-start", HOME_DOMAIN));
    const sid = await sessionFor(userId);
    const req = new NextRequest("http://localhost/api/auth/microsoft/connect", {
      method: "POST",
      body: new URLSearchParams({ returnTo: "/acme/settings/profile" }),
      headers: { cookie: `${SESSION_COOKIE}=${sid}`, "x-forwarded-for": nextIp(), "content-type": "application/x-www-form-urlencoded" },
    });
    const res = await startMsConnect(req);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain("/organizations/oauth2/v2.0/authorize");
    expect(res.cookies.get(MS_AUTHORITY_COOKIE)?.value).toMatch(/:organizations:connect$/);
  });

  it("the callback exchanges the code at the recorded authority, from a real start response", async () => {
    const start = await startSignIn(new NextRequest("http://localhost/api/auth/microsoft", { headers: { "x-forwarded-for": nextIp() } }));
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state")!;
    const authCookie = start.cookies.get(MS_AUTHORITY_COOKIE)!.value;
    const userId = await mkUser(addr("authority", HOME_DOMAIN));
    await allow(addr("authority", HOME_DOMAIN));
    const r = await callbackFor(
      { tid: T_HOME, oid: newOid(), upn: addr("authority", HOME_DOMAIN), acct: 0 },
      `${MS_STATE_COOKIE}=${state}; ${MS_AUTHORITY_COOKIE}=${authCookie}`,
      `code=CODE&state=${state}`,
    );
    expect(r.error).toBeNull();
    expect(r.userId).toBe(userId);
    expect(h.tokenUrls.at(-1)).toBe("https://login.microsoftonline.com/organizations/oauth2/v2.0/token");
  });

  it("falls back to the stored tenant: no cookie, another state's cookie, or an authority that isn't allowed", async () => {
    const id = () => ({ tid: T_HOME, oid: newOid(), upn: addr("nobody", HOME_DOMAIN), acct: 0 });
    for (const cookie of [
      `${MS_STATE_COOKIE}=st4te`,
      `${MS_STATE_COOKIE}=st4te; ${MS_AUTHORITY_COOKIE}=other:organizations:signin`,
      `${MS_STATE_COOKIE}=st4te; ${MS_AUTHORITY_COOKIE}=st4te:${T_UNLISTED}:signin`,
      `${MS_STATE_COOKIE}=st4te; ${MS_AUTHORITY_COOKIE}=st4te:common:signin`,
    ]) {
      h.tokenUrls = [];
      await callbackFor(id(), cookie);
      expect(h.tokenUrls).toEqual([`https://login.microsoftonline.com/${T_HOME}/oauth2/v2.0/token`]);
    }
  });

  it("clears the authority cookie on every exit, including the catch-all", async () => {
    const ok = await signIn({ tid: T_UNLISTED, oid: newOid(), upn: addr("x") });
    expect(ok.res.cookies.get(MS_AUTHORITY_COOKIE)?.value).toBe("");
    const badState = await callbackFor({ tid: T_HOME, oid: newOid(), upn: "x@y.z" }, `${MS_STATE_COOKIE}=nope`);
    expect(badState.res.cookies.get(MS_AUTHORITY_COOKIE)?.value).toBe("");
    // The catch-all: writing the session fails unexpectedly.
    const email = addr("crash", HOME_DOMAIN);
    await mkUser(email);
    await allow(email);
    const spy = vi.spyOn(prisma.session, "create").mockRejectedValueOnce(new Error("db down"));
    try {
      const crashed = await signIn({ tid: T_HOME, oid: newOid(), upn: email, acct: 0 });
      expect(spy).toHaveBeenCalled();
      expect(crashed.error).toBe("auth_failed");
      expect(crashed.res.cookies.get(MS_AUTHORITY_COOKIE)?.value).toBe("");
      expect(crashed.res.cookies.get(MS_STATE_COOKIE)?.value).toBe("");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("which directories are admitted", () => {
  it("admits the pinned directory and a partner; refuses an unlisted one with no session or binding, sign-in and Connect", async () => {
    const oid = newOid();
    const refused = await signIn({ tid: T_UNLISTED, oid, upn: addr("unlisted"), email: addr("unlisted"), xmsEdov: true });
    expect(refused.error).toBe("ms_wrong_tenant");
    expect(refused.userId).toBeNull();
    expect(await bindingsOf(oid)).toBe(0);

    const userId = await mkUser(addr("unlisted-conn", HOME_DOMAIN));
    const sid = await sessionFor(userId);
    const c = await connect({ tid: T_UNLISTED, oid, upn: addr("unlisted") }, sid);
    expect(c.error).toBe("ms_wrong_tenant");
    expect(await bindingsOf(oid)).toBe(0);
  });

  it("refuses an unlisted directory even when its (tid, oid) is already bound", async () => {
    const oid = newOid();
    const userId = await mkUser(addr("old-binding", HOME_DOMAIN));
    await allow(addr("old-binding", HOME_DOMAIN));
    await prisma.microsoftIdentity.create({ data: { userId, tenantId: T_UNLISTED, objectId: oid } });
    const r = await signIn({ tid: T_UNLISTED, oid, upn: addr("old-binding", HOME_DOMAIN) });
    expect(r.error).toBe("ms_wrong_tenant");
    expect(r.userId).toBeNull();
  });

  it("refuses a token whose issuer names another tenant", async () => {
    const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: addr("iss"), iss: `https://login.microsoftonline.com/${T_HOME}/v2.0` });
    expect(r.error).toBe("auth_failed");
    expect(r.userId).toBeNull();
  });
});

describe("partner sign-in: create only, with a current invitation", () => {
  it("creates the account for an invited address, binds it, and accepts the invite", async () => {
    const email = addr("new");
    const org = await mkOrg();
    await invite(email, org);
    const oid = newOid();
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBeNull();
    expect(r.userId).toBeTruthy();
    expect(await bindingsOf(oid)).toBe(1);
    expect(await isMember(org, r.userId!)).toBe(true);
    expect(await prisma.invitation.count({ where: { email } })).toBe(0);
    // Next sign-in: same account, through the binding.
    const again = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(again.userId).toBe(r.userId);
  });

  it("never links to an existing account by address: link_from_profile, no binding", async () => {
    const email = addr("existing");
    const userId = await mkUser(email, { passwordHash: "x", passwordSetAt: new Date() });
    await allow(email);
    const oid = newOid();
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, email, xmsEdov: true, acct: 0 });
    expect(r.error).toBe("link_from_profile");
    expect(await bindingsOf(oid)).toBe(0);
    expect(await prisma.microsoftIdentity.count({ where: { userId } })).toBe(0);
  });

  it("an existing account with a current invite is still not taken over", async () => {
    const email = addr("existing-invited");
    await mkUser(email);
    await invite(email, await mkOrg());
    const oid = newOid();
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBe("link_from_profile");
    expect(await bindingsOf(oid)).toBe(0);
  });

  it("refuses with partner_no_invite: only an allowlist entry, an expired invite, or an org that no longer admits the domain", async () => {
    const only = addr("allowlist-only");
    await allow(only);
    const expired = addr("expired");
    await invite(expired, await mkOrg(), { expired: true });
    const stale = addr("stale-domain");
    await invite(stale, await mkOrg(["elsewhere.example"]));
    for (const email of [only, expired, stale]) {
      const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 });
      expect(r.error).toBe("partner_no_invite");
      expect(await accountsAt(email)).toBe(0);
    }
  });

  it("an invite whose address was removed from the allowlist → not_allowed", async () => {
    const email = addr("unallowed");
    await invite(email, await mkOrg());
    await prisma.allowedEmail.deleteMany({ where: { email } });
    const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 });
    expect(r.error).toBe("not_allowed");
    expect(await accountsAt(email)).toBe(0);
  });

  it("two invited addresses on one token → partner_ambiguous", async () => {
    const a = addr("amb-a");
    const b = addr("amb-b");
    const org = await mkOrg();
    await invite(a, org);
    await invite(b, org);
    const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: a, email: b, xmsEdov: true, acct: 0 });
    expect(r.error).toBe("partner_ambiguous");
    expect(await accountsAt(a)).toBe(0);
    expect(await accountsAt(b)).toBe(0);
  });

  it("ignores an xms_edov email off the partner domains, and a guest's sign-in name on another domain", async () => {
    const off = addr("off", "elsewhere.example");
    await invite(off, await mkOrg());
    const offR = await signIn({ tid: T_PARTNER, oid: newOid(), upn: `nobody-${stamp}@elsewhere.example`, email: off, xmsEdov: true });
    expect(offR.error).toBe("email_unverified");
    expect(await accountsAt(off)).toBe(0);
    // A guest in the partner's directory from a third company (acct absent).
    const guest = await signIn({ tid: T_PARTNER, oid: newOid(), upn: `guest-${stamp}@third.example` });
    expect(guest.error).toBe("email_unverified");
  });

  it("never creates a platform admin's address, even with an invite", async () => {
    const email = addr("admin");
    vi.stubEnv("INTERNAL_ADMINS", email);
    await invite(email, await mkOrg());
    const oid = newOid();
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBe("link_from_profile");
    expect(r.userId).toBeNull();
    expect(await accountsAt(email)).toBe(0);
    expect(await bindingsOf(oid)).toBe(0);
  });

  it("an invite with two orgs, one no longer admitting the domain: account made, the valid one accepted, the stale one deleted", async () => {
    const email = addr("two-orgs");
    const good = await mkOrg();
    const bad = await mkOrg(["elsewhere.example"]);
    await invite(email, good);
    await invite(email, bad);
    const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 });
    expect(r.error).toBeNull();
    expect(await isMember(good, r.userId!)).toBe(true);
    expect(await isMember(bad, r.userId!)).toBe(false);
    expect(await prisma.invitation.count({ where: { email } })).toBe(0);
  });

  it("a bound partner whose account's address is now a platform admin's → ms_partner_admin, no session", async () => {
    const email = addr("bound-admin");
    await invite(email, await mkOrg());
    const oid = newOid();
    const first = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(first.error).toBeNull();
    vi.stubEnv("INTERNAL_ADMINS", email);
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBe("ms_partner_admin");
    expect(r.userId).toBeNull();
    expect(r.res.cookies.get(SESSION_COOKIE)?.value).toBeUndefined();
  });

  it("a bound partner whose invite was used and whose sign-in name changed still signs in", async () => {
    const email = addr("renamed");
    await invite(email, await mkOrg());
    const oid = newOid();
    const first = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(first.error).toBeNull();
    const later = await signIn({ tid: T_PARTNER, oid, upn: addr("renamed-new"), acct: 0 });
    expect(later.error).toBeNull();
    expect(later.userId).toBe(first.userId);
  });

  it("a pinned-directory token whose sign-in name is on a partner domain never links (acct absent)", async () => {
    const email = addr("home-guest");
    const userId = await mkUser(email, { passwordHash: "x", passwordSetAt: new Date() });
    await allow(email);
    const r = await signIn({ tid: T_HOME, oid: newOid(), upn: email });
    expect(r.error).toBe("email_unverified");
    expect(await prisma.microsoftIdentity.count({ where: { userId } })).toBe(0);
  });
});

describe("partner re-checks against the settings saved mid-sign-in", () => {
  it("partner removed during the exchange → refused, no account, no binding, no membership", async () => {
    const email = addr("removed");
    const org = await mkOrg();
    await invite(email, org);
    const oid = newOid();
    h.duringExchange = async () => configure({ partnerTenants: [], partnerDomains: [] });
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBe("ms_wrong_tenant");
    expect(await accountsAt(email)).toBe(0);
    expect(await bindingsOf(oid)).toBe(0);
  });

  it("same for an already-bound partner user: no session, no membership", async () => {
    const email = addr("bound-removed");
    await invite(email, await mkOrg());
    const oid = newOid();
    const first = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(first.error).toBeNull();
    const org2 = await mkOrg();
    await invite(email, org2);
    h.duringExchange = async () => configure({ partnerTenants: [], partnerDomains: [] });
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBe("ms_wrong_tenant");
    expect(r.userId).toBeNull();
    expect(await isMember(org2, first.userId!)).toBe(false);
  });

  it("partner email domain removed during the exchange → no account made; a bound partner still signs in", async () => {
    const boundEmail = addr("domain-bound");
    await invite(boundEmail, await mkOrg());
    const boundOid = newOid();
    expect((await signIn({ tid: T_PARTNER, oid: boundOid, upn: boundEmail, acct: 0 })).error).toBeNull();

    const email = addr("domain-removed");
    await invite(email, await mkOrg());
    const oid = newOid();
    h.duringExchange = async () => configure({ partnerDomains: [`other-${stamp}.test`] });
    const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
    expect(r.error).toBe("ms_wrong_tenant");
    expect(await accountsAt(email)).toBe(0);
    expect(await bindingsOf(oid)).toBe(0);

    h.duringExchange = null;
    const again = await signIn({ tid: T_PARTNER, oid: boundOid, upn: boundEmail, acct: 0 });
    expect(again.error).toBeNull();
  });

  it("partner removed during a Connect → refused, no binding", async () => {
    const userId = await mkUser(addr("conn-removed"));
    const sid = await sessionFor(userId);
    const oid = newOid();
    h.duringExchange = async () => configure({ partnerTenants: [], partnerDomains: [] });
    const c = await connect({ tid: T_PARTNER, oid, upn: addr("conn-removed") }, sid);
    expect(c.error).toBe("ms_wrong_tenant");
    expect(await bindingsOf(oid)).toBe(0);
  });

  it("the token's kind changed (its directory became the pinned tenant) → ms_wrong_tenant", async () => {
    const email = addr("kind");
    await invite(email, await mkOrg());
    h.duringExchange = async () => configure({ tenant: T_PARTNER, partnerTenants: [T_HOME] });
    const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 });
    expect(r.error).toBe("ms_wrong_tenant");
    expect(await accountsAt(email)).toBe(0);
  });

  it("Microsoft disabled, or the client id changed, during the exchange → refused, nothing written", async () => {
    for (const change of [{ enabled: false }, { clientId: "00000000-0000-4000-8000-0000000000bb" }]) {
      await configure({});
      const email = addr(`toggle-${Object.keys(change)[0]}`);
      await invite(email, await mkOrg());
      h.duringExchange = async () => configure(change);
      const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 });
      expect(r.error).toBe("ms_wrong_tenant");
      expect(await accountsAt(email)).toBe(0);
      h.duringExchange = null;
    }
  });

  it("invite revoked during the exchange → partner_no_invite, nothing written", async () => {
    const email = addr("revoked");
    await invite(email, await mkOrg());
    h.duringExchange = async () => {
      await prisma.invitation.deleteMany({ where: { email } });
    };
    const r = await signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 });
    expect(r.error).toBe("partner_no_invite");
    expect(await accountsAt(email)).toBe(0);
  });

  it("a settings save during the create waits for the sign-in's commit", async () => {
    const email = addr("save-waits");
    await invite(email, await mkOrg());
    // The create reads the settings row FOR SHARE and the save writes it
    // conditionally, so they serialize: whichever commits first decides. Never
    // an account made under settings that no longer admit the partner.
    const [r] = await Promise.all([
      signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 }),
      configure({ partnerTenants: [], partnerDomains: [] }).catch(() => undefined),
    ]);
    const accounts = await accountsAt(email);
    if (r.error === null) expect(accounts).toBe(1);
    else {
      expect(r.error).toBe("ms_wrong_tenant");
      expect(accounts).toBe(0);
    }
  });
});

describe("races", () => {
  it("two tabs, same first partner sign-in → one account, both signed in to it", async () => {
    const email = addr("tabs");
    await invite(email, await mkOrg());
    const id = { tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 };
    const [a, b] = await Promise.all([signIn(id), signIn(id)]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    expect(a.userId).toBe(b.userId);
    expect(await accountsAt(email)).toBe(1);
  });

  it("two tabs, same first pinned-directory sign-in → one account", async () => {
    const email = addr("home-tabs", HOME_DOMAIN);
    await allow(email);
    const id = { tid: T_HOME, oid: newOid(), upn: email, acct: 0 };
    const [a, b] = await Promise.all([signIn(id, T_HOME), signIn(id, T_HOME)]);
    expect(a.userId).toBeTruthy();
    expect(a.userId).toBe(b.userId);
    expect(await accountsAt(email)).toBe(1);
  });

  it("two different partner accounts, same invited address, at once → one account, the other refused", async () => {
    const email = addr("two-oids");
    await invite(email, await mkOrg());
    const [a, b] = await Promise.all([
      signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 }),
      signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 }),
    ]);
    expect([a.error, b.error].filter((e) => e === null)).toHaveLength(1);
    expect(await accountsAt(email)).toBe(1);
  });

  it("a Connect binds the identity to a non-allowlisted account while the partner create starts → refused, no session", async () => {
    const email = addr("race-conn");
    await invite(email, await mkOrg());
    const other = await mkUser(addr("race-conn-other")); // not allowlisted
    const oid = newOid();
    // The Connect lands after the sign-in's first binding lookup and before
    // the create transaction looks again: the race path, not the bound path.
    const realTx = prisma.$transaction.bind(prisma);
    const spy = vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (...args: Parameters<typeof prisma.$transaction>) => {
      await prisma.microsoftIdentity.create({ data: { userId: other, tenantId: T_PARTNER, objectId: oid } });
      return (realTx as (...a: unknown[]) => unknown)(...args);
    }) as typeof prisma.$transaction);
    try {
      const r = await signIn({ tid: T_PARTNER, oid, upn: email, acct: 0 });
      expect(spy).toHaveBeenCalled();
      expect(r.error).toBe("not_allowed");
      expect(r.userId).toBeNull();
      expect(await accountsAt(email)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("a partner create racing a password invite for the same address → one account", async () => {
    const email = addr("vs-password");
    await invite(email, await mkOrg());
    const [r, p] = await Promise.allSettled([
      signIn({ tid: T_PARTNER, oid: newOid(), upn: email, acct: 0 }),
      provisionEmailPasswordInvite({ email, mfaRequired: false }),
    ]);
    expect(await accountsAt(email)).toBe(1);
    // Exactly one side made it.
    const signedIn = r.status === "fulfilled" && r.value.error === null;
    expect(signedIn !== (p.status === "fulfilled")).toBe(true);
  });
});

describe("partner Connect", () => {
  it("binds a partner identity to the signed-in account (no address needed), then signs in to it", async () => {
    const email = addr("connector");
    const userId = await mkUser(email, { passwordHash: "x", passwordSetAt: new Date() });
    await allow(email);
    const sid = await sessionFor(userId);
    const oid = newOid();
    const c = await connect({ tid: T_PARTNER, oid, upn: `other-name-${stamp}@${PARTNER_DOMAIN}` }, sid);
    expect(c.error).toBeNull();
    expect(c.location.searchParams.get("connected")).toBe("microsoft");
    const r = await signIn({ tid: T_PARTNER, oid, upn: `other-name-${stamp}@${PARTNER_DOMAIN}` });
    expect(r.userId).toBe(userId);
  });

  it("refuses onto a platform admin's account", async () => {
    const email = addr("admin-conn", HOME_DOMAIN);
    vi.stubEnv("INTERNAL_ADMINS", email);
    const userId = await mkUser(email);
    const sid = await sessionFor(userId);
    const oid = newOid();
    const c = await connect({ tid: T_PARTNER, oid, upn: addr("x") }, sid);
    expect(c.error).toBe("ms_partner_admin");
    expect(await bindingsOf(oid)).toBe(0);
  });

  it("a Microsoft Connect whose Connect request was replaced (Google Connect in another tab) is refused, never a sign-in", async () => {
    const email = addr("replaced");
    const userId = await mkUser(email);
    const sid = await sessionFor(userId);
    const googleIntent = connectCookieValue({ provider: "google", state: "g-state", sessionId: sid, returnTo: "/acme/settings/profile" });
    await invite(email, await mkOrg());
    const oid = newOid();
    const r = await callbackFor(
      { tid: T_PARTNER, oid, upn: email, acct: 0 },
      `${MS_STATE_COOKIE}=st4te; ${MS_AUTHORITY_COOKIE}=st4te:organizations:connect; ${CONNECT_COOKIE}=${googleIntent}; ${SESSION_COOKIE}=${sid}`,
    );
    expect(r.error).toBe("session_changed");
    expect(r.res.cookies.get(SESSION_COOKIE)?.value).toBeUndefined();
    expect(await bindingsOf(oid)).toBe(0);
    expect(await accountsAt(email)).toBe(1);
  });
});

describe("Microsoft's own error answers", () => {
  it("with a bad state → invalid_state; with the right state → cancel or IT-approval message", async () => {
    const bad = await callbackFor({ tid: T_HOME, oid: newOid(), upn: "x@y.z" }, `${MS_STATE_COOKIE}=st4te`, "state=nope&error=access_denied");
    expect(bad.error).toBe("invalid_state");
    const cancel = await callbackFor({ tid: T_HOME, oid: newOid(), upn: "x@y.z" }, `${MS_STATE_COOKIE}=st4te`, "state=st4te&error=access_denied");
    expect(cancel.error).toBe("ms_cancelled");
    const approval = await callbackFor(
      { tid: T_HOME, oid: newOid(), upn: "x@y.z" },
      `${MS_STATE_COOKIE}=st4te`,
      `state=st4te&error=access_denied&error_description=${encodeURIComponent("AADSTS65001: The user or administrator has not consented")}`,
    );
    expect(approval.error).toBe("ms_admin_approval");
    const other = await callbackFor({ tid: T_HOME, oid: newOid(), upn: "x@y.z" }, `${MS_STATE_COOKIE}=st4te`, "state=st4te&error=server_error");
    expect(other.error).toBe("ms_refused");
    expect(h.tokenUrls).toEqual([]);
  });

  it("logs only our code and the AADSTS number, never the raw query values", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const forged = encodeURIComponent("x\n[auth:microsoft] forged line");
      const desc = encodeURIComponent("AADSTS50194: Application is not configured as a multi-tenant application.\nforged");
      const r = await callbackFor(
        { tid: T_HOME, oid: newOid(), upn: "x@y.z" },
        `${MS_STATE_COOKIE}=st4te`,
        `state=st4te&error=${forged}&error_description=${desc}`,
      );
      expect(r.error).toBe("ms_refused");
      const lines = warn.mock.calls.map((c) => c.map(String).join(" "));
      expect(lines).toContain("[auth:microsoft] Microsoft returned an error: ms_refused (AADSTS50194)");
      expect(lines.join("\n")).not.toContain("forged");
    } finally {
      warn.mockRestore();
    }
  });

  it("a Connect error returns to Profile", async () => {
    const userId = await mkUser(addr("conn-err", HOME_DOMAIN));
    const sid = await sessionFor(userId);
    const intent = connectCookieValue({ provider: "microsoft", state: "st4te", sessionId: sid, returnTo: "/acme/settings/profile" });
    const r = await callbackFor(
      { tid: T_HOME, oid: newOid(), upn: "x@y.z" },
      `${MS_STATE_COOKIE}=st4te; ${CONNECT_COOKIE}=${intent}; ${SESSION_COOKIE}=${sid}`,
      "state=st4te&error=access_denied",
    );
    expect(r.location.pathname).toBe("/acme/settings/profile");
    expect(r.location.searchParams.get("connect_error")).toBe("ms_cancelled");
  });
});

describe("pinned-directory users are unchanged with partners listed", () => {
  it("a pinned-directory member links by trusted domain, as before", async () => {
    const email = addr("staff", HOME_DOMAIN);
    const userId = await mkUser(email);
    await allow(email);
    const r = await signIn({ tid: T_HOME, oid: newOid(), upn: email, acct: 0 });
    expect(r.error).toBeNull();
    expect(r.userId).toBe(userId);
  });

  it("removed from an org and re-invited, a pinned-directory user gets the membership back", async () => {
    const email = addr("reinstated", HOME_DOMAIN);
    const userId = await mkUser(email);
    await allow(email);
    const oid = newOid();
    await prisma.microsoftIdentity.create({ data: { userId, tenantId: T_HOME, objectId: oid } });
    const org = await mkOrg();
    await prisma.orgMember.create({ data: { orgId: org, userId, role: "MEMBER", permissions: "0" } });
    await prismaUnfiltered.orgMember.updateMany({ where: { orgId: org, userId }, data: { removedAt: new Date(Date.now() - 60_000) } });
    await invite(email, org);
    const r = await signIn({ tid: T_HOME, oid, upn: email, acct: 0 });
    expect(r.userId).toBe(userId);
    expect(await isMember(org, userId)).toBe(true);
  });
});

describe("settings saves from one snapshot (real database)", () => {
  // Kept in this file: it is the only one that writes the real settings row.
  it("lets one through and refuses the other as stale", async () => {
    const { revision } = await getProviderStatus("microsoft");
    const base = { clientId: CLIENT_ID, tenant: T_HOME, revision };
    const results = await Promise.allSettled([
      setProviderConfig("microsoft", { ...base, partnerTenants: [T_PARTNER, T_UNLISTED] }),
      setProviderConfig("microsoft", { ...base, trustedDomains: [HOME_DOMAIN, `b-${stamp}.example`] }),
    ]);
    const refused = results.filter((r) => r.status === "rejected");
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(StaleProviderConfigError);
    const cfg = await getProviderConfig("microsoft");
    // Exactly one of the two edits landed.
    expect(Number(cfg?.partnerTenants.length === 2) + Number(cfg?.trustedDomains.length === 2)).toBe(1);
  });
});
