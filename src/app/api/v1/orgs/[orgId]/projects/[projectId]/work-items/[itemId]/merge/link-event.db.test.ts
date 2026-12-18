// @vitest-environment node
//
// A merge moves the duplicate's links and adds one, so it tells open boards
// that links changed: a `blocked` filter is settled from links, and nothing
// else in the merge says so (USMCPO-78). Against a real database.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";

const h = vi.hoisted(() => ({ ctx: null as unknown, publish: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/realtime/broker", async (actual) => ({ ...(await actual<object>()), publishToOrg: h.publish }));

import { POST as merge } from "./route";

const stamp = Math.random().toString(36).slice(2, 8);
let orgId = "", projectId = "", typeId = "", owner = "";

beforeAll(async () => {
  owner = (await prisma.user.create({ data: { email: `owner-${stamp}@merge-event.test`, displayName: "Owner" } })).id;
  orgId = (await prisma.organization.create({ data: { name: `me ${stamp}`, slug: `me-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: owner, role: "OWNER", permissions: "0" } });
  projectId = (await prisma.project.create({ data: { orgId, name: "P", key: `ME${stamp.slice(0, 3).toUpperCase()}` } })).id;
  await ensureFixtureStatuses(projectId);
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: { endsWith: ".task" } } })).id;
  h.ctx = await loadMemberAuthContext(orgId, owner);
});
beforeEach(() => void h.publish.mockReset());
afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: owner } }).catch(() => undefined);
});

const item = (title: string) =>
  createFixtureWorkItem({ orgId, projectId, workItemTypeId: typeId, createdById: owner, title, columnKey: "todo" });
const post = (itemId: string, intoId: string) =>
  merge(
    new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ intoId }), headers: { "Content-Type": "application/json" } }),
    { params: Promise.resolve({ orgId, projectId, itemId }) },
  );
const linkEvents = () => h.publish.mock.calls.filter(([, type]) => String(type).startsWith("work-item-link."));

describe("merge live events", () => {
  it("sends one link event for the project", async () => {
    const [survivor, dup] = [await item("survivor"), await item("duplicate")];
    expect((await post(dup.id, survivor.id)).status).toBe(200);
    expect(linkEvents()).toEqual([[orgId, "work-item-link.created", { projectId }]]);
  });

  it("names the project as the database stores it, however the URL spelled the id", async () => {
    const [survivor, dup] = [await item("survivor 2"), await item("duplicate 2")];
    const res = await merge(
      new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ intoId: survivor.id }), headers: { "Content-Type": "application/json" } }),
      { params: Promise.resolve({ orgId, projectId: projectId.toUpperCase(), itemId: dup.id }) },
    );
    expect(res.status).toBe(200);
    expect(linkEvents()).toEqual([[orgId, "work-item-link.created", { projectId }]]);
  });

  it("sends none when the merge is refused", async () => {
    const only = await item("only");
    expect((await post(only.id, only.id)).status).toBeGreaterThanOrEqual(400);
    expect(linkEvents()).toEqual([]);
  });
});
