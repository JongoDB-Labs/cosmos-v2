// @vitest-environment node
//
// Email notifications through the real routes against a real database: who
// may turn the org's switch, what a member may turn on (and at which
// address), and the unsubscribe link (GET changes nothing, POST does, an old
// link after a new opt-in does nothing, every page is escaped and no-store).
import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { scopeMask } from "@/lib/auth/api-key";
import { sealSecret } from "@/lib/crypto/vault";

process.env.SSO_VAULT_KEY = Buffer.alloc(32, 3).toString("base64");
delete process.env.SSO_VAULT_KEYS;
delete process.env.SSO_VAULT_ACTIVE_KID;
delete process.env.COSMOS_PUBLIC_URL;

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

const admin = await import("./route");
const me = await import("./me/route");
const unsub = await import("@/app/api/v1/unsubscribe/notifications/[token]/route");
const { notifyUnsubscribeToken } = await import("@/lib/integrations/email-notify/token");

const orgIds: string[] = [];
const userIds: string[] = [];
afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

async function org(opts: { sender?: boolean; name?: string } = {}) {
  const s = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const o = await prisma.organization.create({ data: { name: opts.name ?? `en ${s}`, slug: `en-${s}` } });
  orgIds.push(o.id);
  const people: Record<string, { id: string; email: string }> = {};
  for (const [name, role] of [["owner", "OWNER"], ["ada", "ADMIN"], ["dana", "MEMBER"]] as const) {
    const u = await prisma.user.create({ data: { email: `${name}-${s}@example.com`, displayName: name } });
    userIds.push(u.id);
    await prisma.orgMember.create({ data: { orgId: o.id, userId: u.id, role, permissions: "0" } });
    people[name] = { id: u.id, email: u.email };
  }
  if (opts.sender !== false) {
    await prisma.orgEmailSettings.create({ data: { orgId: o.id, enabled: true, fromAddress: "n@acme.example", apiKey: { sealed: sealSecret("re_x") } } });
  }
  return { org: o, people };
}

async function as(orgId: string, userId: string) {
  h.ctx = await loadMemberAuthContext(orgId, userId);
}
const asKey = (orgId: string, userId: string) => {
  const scopes = ["integrations:manage", "members:read", "org:read", "notifications:read"];
  h.ctx = { userId, orgId, orgRole: "OWNER", permissions: scopeMask(scopes), basePermissions: scopeMask(scopes), abacRules: [], isApiKey: true, scopes } satisfies AuthContext;
};
const p = (orgId: string) => ({ params: Promise.resolve({ orgId }) });
const tp = (token: string) => ({ params: Promise.resolve({ token }) });
const req = (method: string, body?: unknown) =>
  new NextRequest("https://cosmos.example.com/x", { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });

describe("the org switch", () => {
  it("admins only; API keys refused; on needs the org's own sender (409); off always works", async () => {
    const { org: o, people } = await org({ sender: false });
    await as(o.id, people.dana.id);
    expect((await admin.GET(req("GET"), p(o.id))).status).toBe(403);
    expect((await admin.PUT(req("PUT", { enabled: true }), p(o.id))).status).toBe(403);
    asKey(o.id, people.owner.id);
    expect((await admin.GET(req("GET"), p(o.id))).status).toBe(403);

    await as(o.id, people.ada.id);
    const off = await (await admin.GET(req("GET"), p(o.id))).json();
    expect(off).toMatchObject({ enabled: false, senderConfigured: false, from: null });
    expect((await admin.PUT(req("PUT", { enabled: true }), p(o.id))).status).toBe(409);
    expect((await admin.PUT(req("PUT", { enabled: false }), p(o.id))).status).toBe(200);

    // The instance's env sender never counts.
    process.env.RESEND_API_KEY = "re_env";
    process.env.EMAIL_FROM = "env@example.com";
    try {
      expect((await admin.PUT(req("PUT", { enabled: true }), p(o.id))).status).toBe(409);
    } finally {
      delete process.env.RESEND_API_KEY;
      delete process.env.EMAIL_FROM;
    }

    await prisma.orgEmailSettings.create({ data: { orgId: o.id, enabled: true, fromAddress: "n@acme.example", apiKey: { sealed: sealSecret("re_x") } } });
    const on = await admin.PUT(req("PUT", { enabled: true }), p(o.id));
    expect(on.status).toBe(200);
    const body = await on.json();
    expect(body).toMatchObject({ enabled: true, senderConfigured: true, from: "n@acme.example", linkOrigin: "https://cosmos.example.com" });
    expect(JSON.stringify(body)).not.toContain("re_x");
    expect(await prisma.auditLog.count({ where: { orgId: o.id, action: "email_notifications.enabled" } })).toBe(1);
  });
});

describe("a member's own choices", () => {
  it("off by default; on needs the address they were shown; one type per call; API keys refused", async () => {
    const { org: o, people } = await org();
    await as(o.id, people.ada.id);
    await admin.PUT(req("PUT", { enabled: true }), p(o.id));
    await as(o.id, people.dana.id);
    const first = await (await me.GET(req("GET"), p(o.id))).json();
    expect(first).toEqual({ available: true, email: people.dana.email, eligible: true, notifyTypes: [], addressChanged: false });

    expect((await me.PUT(req("PUT", { type: "assigned", on: true, email: "someone-else@example.com" }), p(o.id))).status).toBe(409);
    const r = await me.PUT(req("PUT", { type: "assigned", on: true, email: people.dana.email }), p(o.id));
    expect(r.status).toBe(200);
    expect((await r.json()).notifyTypes).toEqual(["assigned"]);
    const prefs = await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } } });
    expect(prefs.optedInEmail).toBe(people.dana.email.toLowerCase());

    asKey(o.id, people.dana.id);
    expect((await me.GET(req("GET"), p(o.id))).status).toBe(403);
  });

  it("a placeholder address can't opt in; turning off works while unavailable", async () => {
    const { org: o, people } = await org();
    await as(o.id, people.ada.id);
    await admin.PUT(req("PUT", { enabled: true }), p(o.id));
    await as(o.id, people.dana.id);
    await me.PUT(req("PUT", { type: "mentioned", on: true, email: people.dana.email }), p(o.id));
    await as(o.id, people.ada.id);
    await admin.PUT(req("PUT", { enabled: false }), p(o.id));
    await as(o.id, people.dana.id);
    const paused = await (await me.GET(req("GET"), p(o.id))).json();
    expect(paused).toMatchObject({ available: false, notifyTypes: ["mentioned"] });
    expect((await me.PUT(req("PUT", { type: "assigned", on: true, email: people.dana.email }), p(o.id))).status).toBe(409);
    expect((await me.PUT(req("PUT", { type: "mentioned", on: false, email: "" }), p(o.id))).status).toBe(200);

    const bot = `bot-${Date.now()}@org.cosmos.local`;
    await prisma.user.update({ where: { id: people.dana.id }, data: { email: bot } });
    await as(o.id, people.ada.id);
    await admin.PUT(req("PUT", { enabled: true }), p(o.id));
    await as(o.id, people.dana.id);
    expect(await (await me.GET(req("GET"), p(o.id))).json()).toMatchObject({ eligible: false });
    expect((await me.PUT(req("PUT", { type: "assigned", on: true, email: bot }), p(o.id))).status).toBe(409);
  });

  it("a stale toggle turning one type off never turns the other back on", async () => {
    const { org: o, people } = await org();
    await as(o.id, people.ada.id);
    await admin.PUT(req("PUT", { enabled: true }), p(o.id));
    await as(o.id, people.dana.id);
    await me.PUT(req("PUT", { type: "assigned", on: true, email: people.dana.email }), p(o.id));
    await me.PUT(req("PUT", { type: "mentioned", on: true, email: people.dana.email }), p(o.id));
    await prisma.emailNotifyPrefs.update({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } }, data: { notifyTypes: [] } });
    await me.PUT(req("PUT", { type: "assigned", on: false, email: people.dana.email }), p(o.id));
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } } })).notifyTypes).toEqual([]);
  });
});

describe("the unsubscribe link", () => {
  it("GET asks and changes nothing; POST clears; an old link after a new opt-in is 404; pages are escaped and no-store", async () => {
    const { org: o, people } = await org({ name: `<script>alert(1)</script> & co ${Date.now()}` });
    await as(o.id, people.ada.id);
    await admin.PUT(req("PUT", { enabled: true }), p(o.id));
    await as(o.id, people.dana.id);
    await me.PUT(req("PUT", { type: "assigned", on: true, email: people.dana.email }), p(o.id));
    const key = (await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } } })).unsubscribeKey;
    const token = notifyUnsubscribeToken(key, o.id, people.dana.id);

    const g = await unsub.GET(req("GET"), tp(token));
    expect(g.status).toBe(200);
    expect(g.headers.get("cache-control")).toBe("no-store");
    const html = await g.text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
    expect(html).toContain('<form method="post">');
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } } })).notifyTypes).toEqual(["assigned"]);

    // Flip one character of the MAC in the middle, so the result always differs.
    const i = token.length - 10;
    const bad = await unsub.POST(req("POST"), tp(token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1)));
    expect(bad.status).toBe(404);
    expect(bad.headers.get("cache-control")).toBe("no-store");
    expect((await unsub.GET(req("GET"), tp("nonsense"))).status).toBe(404);

    const post = await unsub.POST(req("POST"), tp(token));
    expect(post.status).toBe(200);
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } } })).notifyTypes).toEqual([]);
    expect(await prisma.auditLog.count({ where: { orgId: o.id, action: "email_notifications.unsubscribed_by_link" } })).toBe(1);

    // Opting in again makes a new key: the old link no longer works.
    await me.PUT(req("PUT", { type: "assigned", on: true, email: people.dana.email }), p(o.id));
    expect((await unsub.POST(req("POST"), tp(token))).status).toBe(404);
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: o.id, userId: people.dana.id } } })).notifyTypes).toEqual(["assigned"]);
  });
});
