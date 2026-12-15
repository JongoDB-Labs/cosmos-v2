// @vitest-environment node
//
// USMCPO-58 1a: the project PUT merges `settings` IN the database, in one
// statement, so a key someone else wrote after this request read the project
// is kept rather than overwritten with a stale copy. Through the real route,
// against a real database:
//   - parity: every single PUT stores what the old JS merge stored;
//   - interleaving: a write forced between the route's read and its write
//     survives (both cases fail on the old code);
//   - rollback: if the second step fails, the merge is undone.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
// Outside a Next request there is no cache store to revalidate.
vi.mock("@/lib/cache/queries", async (orig) => ({ ...(await orig<object>()), revalidateOrgProjects: vi.fn() }));

import { PUT as putProject } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/route";

const stamp = Math.random().toString(36).slice(2, 8);
const K = stamp.slice(0, 3).toUpperCase();

let orgId = "", manager = "", editor = "";
let managerOm = "";
let seq = 0;

const sessionOf = (userId: string, permissions: bigint): AuthContext => ({
  userId, orgId, orgRole: "MEMBER", permissions, basePermissions: permissions, abacRules: [],
});
const READ = Permission.ORG_READ | Permission.PROJECT_READ;
const asManager = () => sessionOf(manager, READ);
const asEditor = () => sessionOf(editor, READ | Permission.PROJECT_UPDATE);

const put = (projectId: string, body: unknown) =>
  putProject(
    new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    { params: Promise.resolve({ orgId, projectId }) },
  );

/** A fresh project, `manager` its MANAGER, with these settings. */
async function project(settings: Prisma.InputJsonValue | typeof Prisma.JsonNull = {}, extra: { number?: string } = {}) {
  seq += 1;
  const p = await prisma.project.create({ data: { orgId, name: `P${seq}`, key: `SM${K}${seq}`, settings, ...extra } });
  await prisma.projectMember.create({ data: { projectId: p.id, orgMemberId: managerOm, role: "MANAGER" } });
  return p;
}
const storedSettings = async (id: string) => (await prisma.project.findUniqueOrThrow({ where: { id } })).settings;

beforeAll(async () => {
  const user = async (n: string) => (await prisma.user.create({ data: { email: `${n}-${stamp}@sm.test`, displayName: n } })).id;
  [manager, editor] = [await user("manager"), await user("editor")];
  orgId = (await prisma.organization.create({ data: { name: `sm ${stamp}`, slug: `sm-${stamp}` } })).id;
  managerOm = (await prisma.orgMember.create({ data: { orgId, userId: manager, role: "MEMBER", permissions: "0" } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: editor, role: "MEMBER", permissions: "0" } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [manager, editor] } } }).catch(() => undefined);
});

describe("parity with the old merge", () => {
  async function expectPut(seed: Prisma.InputJsonValue | typeof Prisma.JsonNull, body: unknown, want: unknown) {
    const p = await project(seed);
    h.ctx = asEditor();
    const res = await put(p.id, body);
    expect(res.status).toBe(200);
    expect((await res.json()).settings).toEqual(want);
    expect(await storedSettings(p.id)).toEqual(want);
  }

  it("keeps other keys", () => expectPut({ a: 1, b: 2 }, { settings: { b: 3, c: 4 } }, { a: 1, b: 3, c: 4 }));
  it("replaces a nested object, not merges it", () =>
    expectPut({ n: { x: 1, y: 2 } }, { settings: { n: { x: 9 } } }, { n: { x: 9 } }));
  it("keeps a nested JSON null", () => expectPut({ a: 1 }, { settings: { n: null } }, { a: 1, n: null }));
  it("removes a stored legacy status on any settings write", () => expectPut({ status: "ACTIVE", a: 1 }, { settings: {} }, { a: 1 }));
  it("drops an incoming legacy status", () => expectPut({ a: 1 }, { settings: { status: "ACTIVE" } }, { a: 1 }));
  it("disabledBoardTypes alone", () => expectPut({ a: 1 }, { disabledBoardTypes: ["KANBAN"] }, { a: 1, disabledBoardTypes: ["KANBAN"] }));
  it("top-level disabledBoardTypes wins over settings.disabledBoardTypes", () =>
    expectPut({}, { settings: { disabledBoardTypes: ["GANTT"] }, disabledBoardTypes: ["KANBAN"] }, { disabledBoardTypes: ["KANBAN"] }));
  it("stored JSON null is treated as {}", () => expectPut(Prisma.JsonNull, { settings: { a: 1 } }, { a: 1 }));
  it("a stored array is treated as {}", () => expectPut([1, 2], { settings: { a: 1 } }, { a: 1 }));
  it("a stored string is treated as {}", () => expectPut("x", { settings: { a: 1 } }, { a: 1 }));

  it("a name-only PUT leaves settings byte-identical", async () => {
    const p = await project({ b: 2, a: 1 });
    const before = await prisma.$queryRaw<{ s: string }[]>`SELECT settings::text AS s FROM projects WHERE id = ${p.id}::uuid`;
    h.ctx = asEditor();
    expect((await put(p.id, { name: "Renamed" })).status).toBe(200);
    const after = await prisma.$queryRaw<{ s: string }[]>`SELECT settings::text AS s FROM projects WHERE id = ${p.id}::uuid`;
    expect(after[0].s).toBe(before[0].s);
  });

  it("an untouched big integer keeps its exact database form", async () => {
    const p = await project({});
    await prisma.$executeRaw`UPDATE projects SET settings = '{"big": 9007199254740993}'::jsonb WHERE id = ${p.id}::uuid`;
    h.ctx = asEditor();
    expect((await put(p.id, { settings: { a: 1 } })).status).toBe(200);
    const row = await prisma.$queryRaw<{ big: string }[]>`SELECT settings->>'big' AS big FROM projects WHERE id = ${p.id}::uuid`;
    expect(row[0].big).toBe("9007199254740993");
  });

  it("a mixed PUT stores both, and moves updatedAt", async () => {
    const p = await project({ a: 1 });
    h.ctx = asEditor();
    const res = await put(p.id, { name: "Both", settings: { k: 1 } });
    expect(res.status).toBe(200);
    const row = await prisma.project.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.name).toBe("Both");
    expect(row.settings).toEqual({ a: 1, k: 1 });
    expect(row.updatedAt.getTime()).toBeGreaterThan(p.updatedAt.getTime());
  });

  it("an empty settings patch changes nothing but still moves updatedAt", async () => {
    const p = await project({ a: 1 });
    h.ctx = asEditor();
    expect((await put(p.id, { settings: {} })).status).toBe(200);
    const row = await prisma.project.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.settings).toEqual({ a: 1 });
    expect(row.updatedAt.getTime()).toBeGreaterThan(p.updatedAt.getTime());
  });
});

describe("a write between the route's read and its write survives", () => {
  /**
   * Intercept the route's first read of the project (`where: { id, orgId }`,
   * no select): run the real read, then `inject`, then hand the route the
   * stale row. Every other call, including the injected PUT's own read,
   * passes through.
   */
  async function interleave(projectId: string, inject: () => Promise<void>, run: () => Promise<Response>) {
    const realFindFirst = prisma.project.findFirst.bind(prisma.project);
    let fired = false;
    const spy = vi.spyOn(prisma.project, "findFirst").mockImplementation(((args: Prisma.ProjectFindFirstArgs) => {
      const w = (args?.where ?? {}) as Record<string, unknown>;
      const isExistingRead = !fired && !args?.select && w.id === projectId && w.orgId === orgId && Object.keys(w).length === 2;
      if (!isExistingRead) return realFindFirst(args);
      fired = true;
      return (async () => {
        const stale = await realFindFirst(args);
        await inject();
        return stale;
      })();
    }) as unknown as typeof prisma.project.findFirst);
    try {
      const res = await run();
      expect(fired).toBe(true);
      return res;
    } finally {
      spy.mockRestore();
    }
  }

  it("A: a manager's toggle survives an editor's stale echo, and the editor's key is stored", async () => {
    const p = await project({});
    let injected = 0;
    h.ctx = asEditor();
    try {
      const res = await interleave(
        p.id,
        async () => {
          h.ctx = asManager();
          injected = (await put(p.id, { settings: { teamLayout: true } })).status;
          h.ctx = asEditor();
        },
        () => put(p.id, { settings: { teamLayout: false, x: 1 } }),
      );
      expect(injected).toBe(200);
      expect(res.status).toBe(200);
    } finally {
      h.ctx = null;
    }
    const s = (await storedSettings(p.id)) as Record<string, unknown>;
    expect(s.teamLayout).toBe(true);
    expect(s.x).toBe(1);
  });

  it("B: a key written directly in between is kept beside the manager's toggle", async () => {
    const p = await project({});
    h.ctx = asManager();
    try {
      const res = await interleave(
        p.id,
        async () => {
          await prisma.$executeRaw`UPDATE projects SET settings = settings || '{"y": 1}'::jsonb WHERE id = ${p.id}::uuid`;
        },
        () => put(p.id, { settings: { teamLayout: true } }),
      );
      expect(res.status).toBe(200);
    } finally {
      h.ctx = null;
    }
    const s = (await storedSettings(p.id)) as Record<string, unknown>;
    expect(s.teamLayout).toBe(true);
    expect(s.y).toBe(1);
  });
});

describe("rollback", () => {
  it("a number clash in the second step undoes the settings merge, and nothing is audited", async () => {
    const taken = `N-${stamp}`;
    await project({}, { number: taken });
    const p = await project({ a: 1 });
    const realFindFirst = prisma.project.findFirst.bind(prisma.project);
    let skipped = false;
    // Let the route past its own number pre-check, so the database's unique
    // index is what refuses, inside the transaction.
    const spy = vi.spyOn(prisma.project, "findFirst").mockImplementation(((args: Prisma.ProjectFindFirstArgs) => {
      const w = (args?.where ?? {}) as Record<string, unknown>;
      if (w.number === taken) {
        skipped = true;
        return Promise.resolve(null);
      }
      return realFindFirst(args);
    }) as unknown as typeof prisma.project.findFirst);
    h.ctx = asEditor();
    try {
      const res = await put(p.id, { settings: { z: 1 }, number: taken });
      expect(skipped).toBe(true);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("conflict");
    } finally {
      spy.mockRestore();
      h.ctx = null;
    }
    const row = await prisma.project.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.settings).toEqual({ a: 1 });
    expect(row.updatedAt.getTime()).toBe(p.updatedAt.getTime());
    expect(await prisma.auditLog.count({ where: { orgId, entityId: p.id, action: "project.updated" } })).toBe(0);
  });
});
