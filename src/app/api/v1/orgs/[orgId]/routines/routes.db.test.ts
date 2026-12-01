// @vitest-environment node
//
// The Cosmo routine routes, through the real handlers and real sessions:
// browser sessions only (every API key refused), a routine is its owner's
// alone (anyone else gets a 404), and an admin can list, pause, resume what
// an admin paused, and delete, but never read someone's findings or edit them.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { createTestSession } from "@/lib/testing/sessions";
import { mintApiKey } from "@/lib/auth/api-key";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { scopeMask } from "@/lib/auth/api-key-scopes";

const h = vi.hoisted(() => ({ headers: new Headers(), allBits: false }));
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
vi.mock("next/cache", async (orig) => ({ ...(await orig<typeof import("next/cache")>()), revalidateTag: () => undefined }));
// A key whose scopes grant every permission bit, so the only thing left to
// refuse it is the contract's empty `scopes` (no later bit check can hide a
// contract that started admitting keys).
vi.mock("@/lib/auth/api-key-scopes", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/api-key-scopes")>();
  return { ...real, scopeMask: (scopes: string[]) => (h.allBits ? (1n << 256n) - 1n : real.scopeMask(scopes)) };
});

import { GET as list, POST as create } from "./route";
import { PATCH as patch, DELETE as remove } from "./[routineId]/route";
import { POST as run } from "./[routineId]/run/route";
import { GET as findings } from "./[routineId]/findings/route";
import { POST as dismiss } from "./[routineId]/dismissals/route";
import { GET as orgList, PATCH as orgPatch } from "./org/route";
import * as listC from "./route.contract";
import * as oneC from "./[routineId]/route.contract";
import * as runC from "./[routineId]/run/route.contract";
import * as findingsC from "./[routineId]/findings/route.contract";
import * as dismissC from "./[routineId]/dismissals/route.contract";
import * as orgC from "./org/route.contract";

const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DAY = 86_400_000;
let orgId: string;
let projectId: string;
const userIds: string[] = [];
type Person = { id: string; session: string };
let owner: Person;
let other: Person;
let admin: Person;
let viewer: Person;

async function person(role: "ADMIN" | "MEMBER" | "VIEWER", label: string): Promise<Person> {
  const u = await prisma.user.create({ data: { email: `rtr-${label}-${stamp}@routines.test`, displayName: `Routes ${label}` } });
  userIds.push(u.id);
  await prisma.orgMember.create({ data: { orgId, userId: u.id, role } });
  return { id: u.id, session: await createTestSession({ userId: u.id, expiresAt: new Date(Date.now() + DAY) }) };
}

const as = (p: Person) => (h.headers = new Headers({ cookie: `session=${p.session}` }));
const asKey = (token: string) => (h.headers = new Headers({ authorization: `Bearer ${token}` }));
const req = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/x", { method, headers: h.headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
const p = () => ({ params: Promise.resolve({ orgId }) });
const pr = (x: { routineId: string }) => ({ params: Promise.resolve({ orgId, ...x }) });
const body = {
  name: "Dupes nightly",
  check: "DUPLICATES",
  cron: "0 8 * * *",
  timezone: "UTC",
};

beforeAll(async () => {
  const o = await prisma.organization.create({ data: { name: `routes ${stamp}`, slug: `rtr-${stamp}` } });
  orgId = o.id;
  owner = await person("MEMBER", "owner");
  other = await person("MEMBER", "other");
  admin = await person("ADMIN", "admin");
  viewer = await person("VIEWER", "viewer");
  projectId = (await prisma.project.create({ data: { orgId, name: `Routes ${stamp}`, key: `RR${stamp.slice(-3).toUpperCase().replace(/[^A-Z]/g, "Q")}` } })).id;
  await ensureFixtureStatuses(projectId);
}, 60_000);

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

describe("Cosmo routine routes", () => {
  it("refuse every API key: every routine contract names no scope", () => {
    // Empty scopes is what refuses a key before any handler code (assertScopes).
    // Checked directly, because a key may also fail later on a missing bit and
    // hide a contract that started admitting keys.
    const contracts = [listC, oneC, runC, findingsC, dismissC, orgC].flatMap((m) => Object.values(m));
    expect(contracts.length).toBe(9);
    for (const c of contracts) expect((c as { scopes: string[] }).scopes).toEqual([]);
  });

  describe("refuse every API key, even one holding every permission bit", () => {
    let token: string;
    let id: { routineId: string };
    const ids = { a: "00000000-0000-4000-8000-000000000001", b: "00000000-0000-4000-8000-000000000002" };
    beforeAll(async () => {
      token = (await mintApiKey({ orgId, name: "all", scopes: ["read", "items:write"], createdById: admin.id })).token;
      as(owner);
      id = { routineId: (await (await create(req("POST", body), p())).json()).routine.id };
      h.allBits = true;
    });
    afterAll(async () => {
      h.allBits = false;
      await prisma.cosmoRoutine.deleteMany({ where: { orgId } });
    });

    it("the mock really grants every bit", () => expect(scopeMask(["read"])).toBe((1n << 256n) - 1n));

    it.each([
      ["list", () => list(req("GET"), p())],
      ["create", () => create(req("POST", body), p())],
      ["edit", () => patch(req("PATCH", { name: "by a key" }), pr(id))],
      ["delete", () => remove(req("DELETE"), pr(id))],
      ["run now", () => run(req("POST"), pr(id))],
      ["findings", () => findings(req("GET"), pr(id))],
      ["dismiss", () => dismiss(req("POST", ids), pr(id))],
      ["admin list", () => orgList(req("GET"), p())],
      ["org switch", () => orgPatch(req("PATCH", { enabled: false }), p())],
    ] as const)("%s: 403, nothing changed", async (_label, call) => {
      asKey(token);
      expect((await call()).status).toBe(403);
      expect(await prisma.cosmoRoutine.findUniqueOrThrow({ where: { id: id.routineId } })).toMatchObject({ name: body.name });
      expect(await prisma.cosmoRoutine.count({ where: { orgId } })).toBe(1);
      expect(await prisma.cosmoRoutineRun.count({ where: { routineId: id.routineId } })).toBe(0);
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).settings).not.toMatchObject({ routines: { enabled: false } });
    });
  });

  it("need Cosmo (CHAT_USE): a viewer can't create one", async () => {
    as(viewer);
    expect((await create(req("POST", body), p())).status).toBe(403);
  });

  it("a routine is its owner's alone; an admin may pause, resume and delete it but never read or edit it", async () => {
    as(owner);
    const made = await create(req("POST", { ...body, projectIds: [projectId] }), p());
    expect(made.status).toBe(201);
    const { routine } = await made.json();
    const id = { routineId: routine.id };
    const mine = await (await list(req("GET"), p())).json();
    expect(mine.routines.map((r: { id: string }) => r.id)).toEqual([routine.id]);
    expect(mine.projects.map((x: { id: string }) => x.id)).toContain(projectId);

    const a = await createFixtureWorkItem({ orgId, projectId, workItemTypeId: (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id, createdById: owner.id, title: `Payroll export misses overtime ${stamp}`, columnKey: "todo" });
    const b = await createFixtureWorkItem({ orgId, projectId, workItemTypeId: a.workItemTypeId, createdById: owner.id, title: `Payroll export misses overtime ${stamp}`, columnKey: "todo" });
    const ran = await run(req("POST"), pr(id));
    expect(ran.status).toBe(200);
    expect((await ran.json()).run.status).toBe("SUCCESS");
    expect((await run(req("POST"), pr(id))).status).toBe(429);
    const seen = await (await findings(req("GET"), pr(id))).json();
    expect(seen.duplicates).toHaveLength(1);

    // Another member: as if it didn't exist.
    as(other);
    expect((await findings(req("GET"), pr(id))).status).toBe(404);
    expect((await patch(req("PATCH", { name: "mine now" }), pr(id))).status).toBe(404);
    expect((await run(req("POST"), pr(id))).status).toBe(404);
    expect((await dismiss(req("POST", { a: a.id, b: b.id }), pr(id))).status).toBe(404);
    expect((await remove(req("DELETE"), pr(id))).status).toBe(404);
    expect((await orgList(req("GET"), p())).status).toBe(403);
    expect((await (await list(req("GET"), p())).json()).routines).toEqual([]);

    // An admin: sees it in the org list, with nothing of its findings.
    as(admin);
    const orgView = await orgList(req("GET"), p());
    expect(orgView.status).toBe(200);
    const text = JSON.stringify(await orgView.json());
    expect(text).toContain(routine.id);
    expect(text).not.toContain(a.id);
    expect(text).not.toMatch(/findings|totalCount|Payroll/);
    expect((await findings(req("GET"), pr(id))).status).toBe(404);
    expect((await patch(req("PATCH", { name: "renamed by admin" }), pr(id))).status).toBe(403);
    expect((await patch(req("PATCH", { paused: true }), pr(id))).status).toBe(200);
    expect(await prisma.cosmoRoutine.findUniqueOrThrow({ where: { id: routine.id } })).toMatchObject({ pausedBy: "ADMIN" });

    // The owner can't lift an admin's pause, and can't Run now while paused.
    as(owner);
    expect((await patch(req("PATCH", { paused: false }), pr(id))).status).toBe(403);
    expect((await run(req("POST"), pr(id))).status).toBe(409);
    // ...but can still mark a pair.
    expect((await dismiss(req("POST", { a: b.id, b: a.id }), pr(id))).status).toBe(204);
    expect((await (await findings(req("GET"), pr(id))).json()).duplicates).toEqual([]);

    as(admin);
    expect((await patch(req("PATCH", { paused: false }), pr(id))).status).toBe(200);
    expect((await prisma.cosmoRoutine.findUniqueOrThrow({ where: { id: routine.id } })).pausedAt).toBeNull();
    expect((await remove(req("DELETE"), pr(id))).status).toBe(204);
    expect(await prisma.cosmoRoutine.count({ where: { id: routine.id } })).toBe(0);
    const audit = await prisma.auditLog.findMany({ where: { orgId, entityId: routine.id }, select: { action: true } });
    expect(audit.map((x) => x.action)).toEqual(expect.arrayContaining(["cosmo_routine.created", "cosmo_routine.paused", "cosmo_routine.resumed", "cosmo_routine.deleted"]));
  });

  it("the org switch: admins only; off refuses new routines", async () => {
    as(other);
    expect((await orgPatch(req("PATCH", { enabled: false }), p())).status).toBe(403);
    as(admin);
    expect((await orgPatch(req("PATCH", { enabled: false }), p())).status).toBe(200);
    as(owner);
    expect((await (await list(req("GET"), p())).json()).enabled).toBe(false);
    expect((await create(req("POST", body), p())).status).toBe(403);
    as(admin);
    expect((await orgPatch(req("PATCH", { enabled: true }), p())).status).toBe(200);
    as(owner);
    expect((await create(req("POST", body), p())).status).toBe(201);
  });

  it("bad input is a 400 with the reason", async () => {
    as(owner);
    const r = await create(req("POST", { ...body, cron: "0 8,20 * * *" }), p());
    expect(r.status).toBe(400);
    expect(JSON.stringify(await r.json())).toMatch(/at most once a day/);
    expect((await create(req("POST", { ...body, check: "STALE", params: { days: 0 } }), p())).status).toBe(400);
  });
});
