// @vitest-environment node
//
// PUT /orgs/{orgId}/api-keys/policy: who may change who holds API keys.
// Against a real database, through the real route and the real
// `getAuthContext`: only `next/headers` is stood in for, so a cookie request
// runs the session path and a bearer request runs the key path.
//
// Own users and org throughout: this file changes the org's key policy.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db/client";
import { createTestSession } from "@/lib/testing/sessions";
import { Permission, maskToDb } from "@/lib/rbac/permissions";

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

import { PUT as putPolicy } from "./route";
import { GET as listProjects } from "../../projects/route";
import { POST as mintKey } from "../route";

const stamp = Math.random().toString(36).slice(2, 8);
const DAY = 24 * 60 * 60 * 1000;
type Person = { userId: string; memberId: string; session: string };
let orgId = "";
const people: Record<string, Person> = {};
const userIds: string[] = [];

async function person(key: string, role: "OWNER" | "ADMIN" | "MEMBER" | "GUEST", grants = 0n) {
  const userId = (await prisma.user.create({ data: { email: `${key}-${stamp}@keypolicy.test`, displayName: `${key} ${stamp}` } })).id;
  userIds.push(userId);
  const memberId = (await prisma.orgMember.create({ data: { orgId, userId, role } })).id;
  if (grants !== 0n) {
    // A work role, as an admin gives one on Settings, Roles.
    const wr = await prisma.workRole.create({ data: { orgId, key: `wr-${key}-${stamp}`, name: key, grants: maskToDb(grants) } });
    await prisma.orgMemberWorkRole.create({ data: { orgMemberId: memberId, workRoleId: wr.id } });
  }
  const session = await createTestSession({ userId, expiresAt: new Date(Date.now() + DAY) });
  people[key] = { userId, memberId, session };
  return people[key];
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `kp ${stamp}`, slug: `kp-${stamp}` } })).id;
  await person("owner", "OWNER");
  await person("admin", "ADMIN");
  await person("member", "MEMBER");
  // A security admin by work role, holding no API key bit at all.
  await person("secguest", "GUEST", Permission.SECURITY_MANAGE);
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

const asSession = (p: Person) => { h.headers = new Headers({ cookie: `session=${p.session}` }); };
const asKey = (token: string) => { h.headers = new Headers({ authorization: `Bearer ${token}` }); };
const req = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/x", { method, headers: h.headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
const orgParams = () => ({ params: Promise.resolve({ orgId }) });
const stored = async () =>
  prisma.orgSecuritySettings.findUnique({ where: { orgId }, select: { memberApiKeysEnabled: true, apiKeyBlockedRoles: true } });
/** The stored policy as a form built on it would send it as `expected`. */
const expectedNow = async () => {
  const row = await stored();
  return { memberApiKeysEnabled: row?.memberApiKeysEnabled ?? true, blockedRoles: row?.apiKeyBlockedRoles ?? [] };
};
/** A save from an up-to-date form, unless the body names its own `expected`. */
const put = async (body: Record<string, unknown>) =>
  putPolicy(req("PUT", "expected" in body ? body : { ...body, expected: await expectedNow() }), orgParams());

/** A key written straight to the table, with every scope it can carry. */
async function keyOf(p: Person) {
  const prefix = randomBytes(6).toString("hex");
  const secret = randomBytes(24).toString("base64url");
  await prisma.apiKey.create({
    data: {
      orgId, name: "k", prefix, keyHash: createHash("sha256").update(secret).digest("hex"), createdById: p.userId, projectIds: [],
      scopes: ["read", "items:write", "items:delete", "planning:write", "documents:write", "time:read", "time:write", "members:read", "webhooks:manage", "audit:read", "rules:run"],
    },
  });
  return `cosmos_${prefix}_${secret}`;
}

describe("with no settings row", () => {
  it("everything behaves as today: a member mints a key and it works; the first save records the defaults as `before`", async () => {
    expect(await stored()).toBeNull();
    asSession(people.member);
    const minted = await mintKey(req("POST", { name: "k", scopes: ["read"], expiresAt: new Date(Date.now() + 30 * DAY).toISOString() }), orgParams());
    expect(minted.status).toBe(201);
    asKey(((await minted.json()) as { token: string }).token);
    expect((await listProjects(req("GET"), orgParams())).status).toBe(200);

    asSession(people.admin);
    const res = await put({ memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { orgId, action: "api_key.policy_updated" }, orderBy: { createdAt: "desc" } });
    expect(audit.userId).toBe(people.admin.userId);
    expect(audit.entity).toBe("org_security_settings");
    expect(audit.metadata).toMatchObject({
      before: { memberApiKeysEnabled: true, blockedRoles: [] },
      after: { memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] },
    });
  });
});

describe("who may save it", () => {
  it("a security admin saves it; the audit row records before and after", async () => {
    asSession(people.admin);
    expect((await put({ memberApiKeysEnabled: true, blockedRoles: [] })).status).toBe(200);
    asSession(people.admin);
    expect((await put({ memberApiKeysEnabled: false, blockedRoles: ["MEMBER", "GUEST"] })).status).toBe(200);
    expect(await stored()).toEqual({ memberApiKeysEnabled: false, apiKeyBlockedRoles: ["GUEST", "MEMBER"] });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { orgId, action: "api_key.policy_updated" }, orderBy: { createdAt: "desc" } });
    expect(audit.metadata).toMatchObject({
      before: { memberApiKeysEnabled: true, blockedRoles: [] },
      after: { memberApiKeysEnabled: false, blockedRoles: ["GUEST", "MEMBER"] },
    });
    asSession(people.admin);
    expect((await put({ memberApiKeysEnabled: true, blockedRoles: [] })).status).toBe(200);
  });

  it("someone with SECURITY_MANAGE but no API key bit (a work role) can save it", async () => {
    asSession(people.secguest);
    const res = await put({ memberApiKeysEnabled: true, blockedRoles: ["BILLING_ADMIN"] });
    expect(res.status).toBe(200);
    expect((await stored())?.apiKeyBlockedRoles).toEqual(["BILLING_ADMIN"]);
    asSession(people.secguest);
    expect((await put({ memberApiKeysEnabled: true, blockedRoles: [] })).status).toBe(200);
  });

  it("a member without SECURITY_MANAGE is refused, and nothing changes", async () => {
    const before = await stored();
    asSession(people.member);
    expect((await put({ memberApiKeysEnabled: false, blockedRoles: ["VIEWER"] })).status).toBe(403);
    expect(await stored()).toEqual(before);
  });

  it("no session: 401", async () => {
    h.headers = new Headers();
    expect((await put({ memberApiKeysEnabled: false, blockedRoles: [] })).status).toBe(401);
  });

  it("an API key is refused, even an owner's or an admin's with every scope, and nothing changes", async () => {
    const before = await stored();
    for (const who of ["owner", "admin"] as const) {
      const token = await keyOf(people[who]);
      asKey(token);
      // Positive control: the key itself authenticates.
      expect((await listProjects(req("GET"), orgParams())).status, who).toBe(200);
      asKey(token);
      const res = await put({ memberApiKeysEnabled: false, blockedRoles: ["MEMBER"] });
      expect(res.status, who).toBe(403);
      const body = (await res.json()) as { code?: string; detail?: string };
      // The contract gate (no scope) or refuseApiKey, whichever runs first.
      expect(body.code === "insufficient_scope" || /API key/.test(body.detail ?? ""), JSON.stringify(body)).toBe(true);
    }
    expect(await stored()).toEqual(before);
  });
});

describe("a save built on an older policy", () => {
  it("is refused with 409 and the stored policy; nothing changes and nothing is audited", async () => {
    asSession(people.admin);
    expect((await put({ memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] })).status).toBe(200);
    const audits = await prisma.auditLog.count({ where: { orgId, action: "api_key.policy_updated" } });

    // A form loaded before VIEWER was blocked (e.g. a page Back restored) re-allows it.
    asSession(people.admin);
    const res = await put({
      memberApiKeysEnabled: true,
      blockedRoles: [],
      expected: { memberApiKeysEnabled: true, blockedRoles: [] },
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string; current?: unknown };
    expect(body.code).toBe("conflict");
    expect(body.current).toEqual({ memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] });
    expect(await stored()).toEqual({ memberApiKeysEnabled: true, apiKeyBlockedRoles: ["VIEWER"] });
    expect(await prisma.auditLog.count({ where: { orgId, action: "api_key.policy_updated" } })).toBe(audits);

    // The same change, built on the stored policy, goes through; role order doesn't matter.
    asSession(people.admin);
    expect((await put({
      memberApiKeysEnabled: true,
      blockedRoles: [],
      expected: { memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] },
    })).status).toBe(200);
    expect((await stored())?.apiKeyBlockedRoles).toEqual([]);
  });

  it("two saves built on the same policy: the first wins, the second gets 409", async () => {
    const base = await expectedNow();
    asSession(people.admin);
    const [a, b] = await Promise.all([
      putPolicy(req("PUT", { memberApiKeysEnabled: true, blockedRoles: ["GUEST"], expected: base }), orgParams()),
      putPolicy(req("PUT", { memberApiKeysEnabled: false, blockedRoles: [], expected: base }), orgParams()),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? { memberApiKeysEnabled: true, apiKeyBlockedRoles: ["GUEST"] } : { memberApiKeysEnabled: false, apiKeyBlockedRoles: [] };
    expect(await stored()).toEqual(winner);
    asSession(people.admin);
    expect((await put({ memberApiKeysEnabled: true, blockedRoles: [] })).status).toBe(200);
  });

  it("a save with no `expected` is refused with 400", async () => {
    asSession(people.admin);
    const res = await putPolicy(req("PUT", { memberApiKeysEnabled: true, blockedRoles: [] }), orgParams());
    expect(res.status).toBe(400);
  });
});

describe("what it accepts", () => {
  it("refuses OWNER, ADMIN, unknown roles and duplicates with a 400, and nothing changes", async () => {
    const before = await stored();
    for (const blockedRoles of [["OWNER"], ["ADMIN"], ["MEMBER", "ADMIN"], ["NOBODY"], ["VIEWER", "VIEWER"]]) {
      asSession(people.owner);
      expect((await put({ memberApiKeysEnabled: true, blockedRoles })).status, blockedRoles.join()).toBe(400);
    }
    asSession(people.owner);
    expect((await put({ memberApiKeysEnabled: true })).status).toBe(400);
    expect(await stored()).toEqual(before);
  });
});
