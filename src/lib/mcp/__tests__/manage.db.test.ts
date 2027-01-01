// @vitest-environment node
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

import { GET as list } from "@/app/api/v1/orgs/[orgId]/connected-apps/route";
import { DELETE as disconnect } from "@/app/api/v1/orgs/[orgId]/connected-apps/[grantId]/route";
import { PUT as save } from "@/app/api/v1/orgs/[orgId]/connected-apps/settings/route";
import { world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
const who: Record<string, { id: string; session: string }> = {};
const on = { mcpServerEnabled: true, mcpWritesEnabled: true, mcpContentMode: "FULL", oauthGrantMaxDays: 30, clientAllowlistOnly: true, allowedClients: ["claude.ai"] };
const as = (name: string) => { h.headers = new Headers({ cookie: `session=${who[name].session}` }); };
const req = (method: string, body?: unknown) => new NextRequest("http://localhost/x", { method, headers: h.headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
const org = () => ({ params: Promise.resolve({ orgId: w.org.id }) });
const end = (grantId: string) => disconnect(req("DELETE"), { params: Promise.resolve({ orgId: w.org.id, grantId }) });

beforeAll(async () => {
  w = await world();
  for (const [name, role] of [["admin", "ADMIN"], ["ann", "MEMBER"], ["ben", "MEMBER"]] as const) {
    const { id } = await w.person(role);
    who[name] = { id, session: await createTestSession({ userId: id }) };
  }
});
afterAll(() => w.cleanup());

describe("the org's settings", () => {
  it("are saved by a security admin, answered back, and audited", async () => {
    as("admin");
    const res = await save(req("PUT", on), org());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(on);
    expect(await prisma.orgApiAccessSettings.findUnique({ where: { orgId: w.org.id } })).toMatchObject(on);
    expect(await prisma.auditLog.count({ where: { orgId: w.org.id, action: "mcp.settings.updated" } })).toBe(1);
  });

  it("aren't a member's, or an admin's API key's, to change", async () => {
    as("ann");
    expect((await save(req("PUT", on), org())).status).toBe(403);
    h.headers = new Headers({ authorization: `Bearer ${await w.key(who.admin.id, ["mcp", "read", "items:write"])}` });
    expect((await save(req("PUT", on), org())).status).toBe(403);
  });

  it("can't be turned on for a GOV-class org", async () => {
    as("admin");
    await prisma.organization.update({ where: { id: w.org.id }, data: { tenantClass: "GOV" } });
    try {
      expect((await save(req("PUT", on), org())).status).toBe(403);
    } finally {
      await prisma.organization.update({ where: { id: w.org.id }, data: { tenantClass: "COMMERCIAL" } });
    }
  });
});

describe("connected apps", () => {
  it("are each person's own to see and end; a security admin's are everyone's", async () => {
    const ann = await w.token(who.ann.id), ben = await w.token(who.ben.id);
    const seen = async () => (await (await list(req("GET"), org())).json()).map((g: { id: string }) => g.id).sort();
    as("ann");
    expect(await seen()).toEqual([ann.grantId]);
    expect((await end(ben.grantId)).status).toBe(404);
    expect((await end(ann.grantId)).status).toBe(204);
    expect(await seen()).toEqual([]);
    as("admin");
    expect(await seen()).toEqual([ben.grantId]);
    expect((await end(ben.grantId)).status).toBe(204);
    expect(await prisma.oAuthToken.count({ where: { grantId: { in: [ann.grantId, ben.grantId] } } })).toBe(0);
  });
});
