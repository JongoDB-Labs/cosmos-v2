// @vitest-environment node
//
// USMCPO-63: the OLD project itself, once its tickets moved. Its ticket list
// says "moved" (after the read check), it can't be deleted, a settings save
// can't add, change or clear the marker, no 409 names the new project, and a
// ticket's history shows its old and new id. Real routes, real database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { apiKeyAuthContext } from "@/lib/auth/api-key";
import type { AuthContext } from "@/lib/rbac/check";
import { makeBatchWorld, type BatchWorld } from "@/lib/work-items/batch/__tests__/world";
import { PROJECT_MOVED_DELETE_TEXT, PROJECT_MOVED_TARGET_DELETE_TEXT, PROJECT_MOVED_TEXT } from "@/lib/projects/moved";
import { activityFieldLabel } from "@/lib/work-items/activity-label";
import { jsonRequest, makeProject, movedPair, setMarker, ticket } from "./moved-world";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/cache/queries", async (orig) => ({ ...(await orig<object>()), revalidateOrgProjects: vi.fn() }));

import { GET as listRoute, POST as createRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/route";
import { DELETE as deleteRoute, PUT as putRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/route";
import { GET as activityRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/activity/route";

let w: BatchWorld;
let owner: AuthContext;
let member: AuthContext;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "mvo" });
  owner = (await loadMemberAuthContext(w.orgId, w.owner))!;
  member = (await loadMemberAuthContext(w.orgId, w.people[0]))!;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

const p = (projectId: string, extra: Record<string, string> = {}) => ({ params: Promise.resolve({ orgId: w.orgId, projectId, ...extra }) });
const pi = (projectId: string, itemId: string) => ({ params: Promise.resolve({ orgId: w.orgId, projectId, itemId }) });
const list = (projectId: string) => listRoute(jsonRequest("GET", undefined, "http://localhost/x"), p(projectId));
const del = (projectId: string) => deleteRoute(jsonRequest("DELETE"), p(projectId));
const stored = async (id: string) =>
  ((await prisma.project.findUniqueOrThrow({ where: { id }, select: { settings: true } })).settings ?? {}) as Record<string, unknown>;

async function keyFor(projectIds: string[] | null): Promise<AuthContext> {
  const k = await apiKeyAuthContext(w.orgId, { createdById: w.owner, scopes: ["read", "items:write"], projectIds, createdAt: new Date() });
  if (!k) throw new Error("no key context");
  return k;
}

describe("ticket list of a moved project", () => {
  it("answers 409 project_moved with the fixed text", async () => {
    const { oldP } = await movedPair(w.orgId);
    h.ctx = owner;
    const res = await list(oldP.id);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.detail).toBe(PROJECT_MOVED_TEXT);
    expect(body.type).toContain("project_moved");
  });

  it("without read access it is still 403/404, not 409", async () => {
    const { oldP } = await movedPair(w.orgId);
    await prisma.project.update({ where: { id: oldP.id }, data: { teamScopedAccess: true } });
    h.ctx = member;
    const res = await list(oldP.id);
    expect([403, 404]).toContain(res.status);
  });

  it("a normal project still lists", async () => {
    const proj = await makeProject(w.orgId, "Plain", "ACME");
    await ticket(w.orgId, proj.id, 1, w.types.epic, w.owner);
    h.ctx = owner;
    const res = await list(proj.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
  });

  it("a malformed marker lists as normal", async () => {
    const proj = await makeProject(w.orgId, "Odd", "ACME");
    await setMarker(proj.id, { projectId: "not-a-uuid", offset: 0, maxNumber: 3 });
    h.ctx = owner;
    expect((await list(proj.id)).status).toBe(200);
  });
});

describe("deleting", () => {
  it("a moved project: 409 with the delete text, and the row stays", async () => {
    const { oldP } = await movedPair(w.orgId);
    h.ctx = owner;
    const res = await del(oldP.id);
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe(PROJECT_MOVED_DELETE_TEXT);
    expect(await prisma.project.count({ where: { id: oldP.id } })).toBe(1);
  });

  it("the project tickets moved into: 409 with the target text, and the row stays", async () => {
    const { newP } = await movedPair(w.orgId);
    h.ctx = owner;
    const res = await del(newP.id);
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe(PROJECT_MOVED_TARGET_DELETE_TEXT);
    expect(await prisma.project.count({ where: { id: newP.id } })).toBe(1);
  });

  it("a project named only by a broken marker is still deleted", async () => {
    const proj = await makeProject(w.orgId, "Named", "ACME");
    const other = await makeProject(w.orgId, "Pointer", "ACME");
    await setMarker(other.id, { projectId: proj.id, offset: "1", maxNumber: 3 });
    h.ctx = owner;
    expect((await del(proj.id)).status).toBe(204);
  });

  it("a normal project is still deleted", async () => {
    const proj = await makeProject(w.orgId, "Plain", "ACME");
    h.ctx = owner;
    expect((await del(proj.id)).status).toBe(204);
    expect(await prisma.project.count({ where: { id: proj.id } })).toBe(0);
  });

  it.each([
    ["null", null],
    ["wrong shape", { projectId: "x", offset: "1" }],
  ])("a %s marker does not block the delete", async (_l, shape) => {
    const proj = await makeProject(w.orgId, "Odd", "ACME");
    await setMarker(proj.id, shape);
    h.ctx = owner;
    expect((await del(proj.id)).status).toBe(204);
  });
});

describe("settings save never touches movedTo", () => {
  const put = (projectId: string, body: unknown) => putRoute(jsonRequest("PUT", body), p(projectId));

  describe.each([
    ["a session", () => Promise.resolve(owner)],
    ["an API key", () => keyFor(null)],
  ])("by %s", (_who, who) => {
    it("can't add it to a normal project; another setting in the same request is saved", async () => {
      const target = await makeProject(w.orgId, "Target", "NEW");
      const proj = await makeProject(w.orgId, "Plain", "ACME");
      h.ctx = await who();
      const res = await put(proj.id, { settings: { movedTo: { projectId: target.id, offset: 0, maxNumber: 5 }, colour: "blue" } });
      expect(res.status).toBe(200);
      const s = await stored(proj.id);
      expect(s.movedTo).toBeUndefined();
      expect(s.colour).toBe("blue");
      // The new tickets path still works: it is not moved.
      h.ctx = owner;
      expect((await list(proj.id)).status).toBe(200);
    });

    it("can't change or clear a stored one", async () => {
      const { oldP, newP } = await movedPair(w.orgId);
      const before = (await stored(oldP.id)).movedTo;
      h.ctx = await who();
      for (const movedTo of [{ projectId: newP.id, offset: 7, maxNumber: 9 }, null]) {
        const res = await put(oldP.id, { settings: { movedTo, colour: "green" } });
        expect(res.status).toBe(200);
        const s = await stored(oldP.id);
        expect(s.movedTo).toEqual(before);
        expect(s.colour).toBe("green");
      }
    });
  });
});

describe("hidden target: a key limited to the old project", () => {
  it("gets no name or key of the new project in any 409", async () => {
    const { oldP, newP } = await movedPair(w.orgId);
    await prisma.project.update({ where: { id: newP.id }, data: { name: "Secret destination" } });
    h.ctx = await keyFor([oldP.id]);
    const bodies: string[] = [];
    const created = await createRoute(jsonRequest("POST", { title: "x", columnKey: "todo", workItemTypeId: w.types.epic }), p(oldP.id));
    expect(created.status).toBe(409);
    bodies.push(await created.text());
    const listed = await list(oldP.id);
    expect(listed.status).toBe(409);
    bodies.push(await listed.text());
    const deleted = await del(oldP.id);
    expect([403, 409]).toContain(deleted.status);
    bodies.push(await deleted.text());
    for (const b of bodies) {
      expect(b).not.toContain("Secret destination");
      expect(b).not.toContain(newP.key);
    }
  });
});

describe("history", () => {
  it("shows both ids of a ticketKey change, labelled 'ticket ID'", async () => {
    const { newP } = await movedPair(w.orgId);
    const t = await ticket(w.orgId, newP.id, 145, w.types.epic, w.owner);
    await prisma.activity.create({
      data: { orgId: w.orgId, workItemId: t.id, userId: w.owner, action: "updated", field: "ticketKey", oldValue: "ACME-45", newValue: `${newP.key}-145` },
    });
    h.ctx = owner;
    const res = await activityRoute(jsonRequest("GET"), pi(newP.id, t.id));
    expect(res.status).toBe(200);
    const rows = (await res.json()) as { field: string | null; oldValue: string | null; newValue: string | null }[];
    const row = (Array.isArray(rows) ? rows : (rows as unknown as { data: typeof rows }).data).find((r) => r.field === "ticketKey");
    expect(row).toMatchObject({ oldValue: "ACME-45", newValue: `${newP.key}-145` });
    expect(activityFieldLabel("ticketKey")).toBe("ticket ID");
  });
});
