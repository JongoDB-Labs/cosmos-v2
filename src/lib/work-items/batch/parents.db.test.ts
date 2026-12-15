// @vitest-environment node
//
// The existing-parent search, through its route, against a real database:
// readable items of the batch's project only (never archived ones), an exact
// ticket number first, at most 20, `q` as literal text, and nothing for a
// caller who can create in the project but not read its items.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import type { AuthContext } from "@/lib/rbac/check";
import { makeBatchWorld, type BatchWorld } from "./__tests__/world";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { GET as parentsRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-item-batches/[batchId]/parents/route";
import { createBatch } from "./drafts.server";

let w: BatchWorld;
let owner: AuthContext;
let batchId = "";
let projectKey = "";
/** Title -> item, for the items made here. */
const items = new Map<string, { id: string; ticketNumber: number }>();

async function item(title: string, projectId = w.projectId) {
  const made = await createFixtureWorkItem({ orgId: w.orgId, projectId, workItemTypeId: w.types.epic, createdById: w.owner, title, columnKey: "todo" });
  items.set(title, { id: made.id, ticketNumber: made.ticketNumber });
  return made;
}

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "par" });
  owner = (await loadMemberAuthContext(w.orgId, w.owner))!;
  projectKey = (await prisma.project.findUniqueOrThrow({ where: { id: w.projectId }, select: { key: true } })).key;
  batchId = (await createBatch(owner, { orgId: w.orgId, projectId: w.projectId }, { rows: [] }, "WIZARD")).id;
  // Ticket 1..: "Alpha" first, so its number is 1.
  await item("Alpha");
  for (let i = 0; i < 25; i++) await item(`Bulk ${String(i).padStart(2, "0")}`);
  await item("Ticket 1 mentioned in a title");
  await item("100% done");
  await item("100 percent");
  await item("snake_case");
  await item("snakeXcase");
  // An item whose title holds its own ticket number.
  const self = await item("Self");
  await prisma.workItem.update({ where: { id: self.id }, data: { title: `Self ${self.ticketNumber}` } });
  const gone = await item("Archived bulk");
  await prisma.workItem.update({ where: { id: gone.id }, data: { archivedAt: new Date() } });
  // Another project's item with a matching title.
  const other = await prisma.project.create({ data: { orgId: w.orgId, name: "Other", key: `O${Math.random().toString(36).slice(2, 5).toUpperCase()}` } });
  await item("Alpha elsewhere", other.id);
}, 120_000);

afterAll(async () => {
  await w?.cleanup();
});

async function search(q: string | null, who: unknown = owner, id = batchId) {
  h.ctx = who;
  const url = q === null ? "http://localhost/parents" : `http://localhost/parents?q=${encodeURIComponent(q)}`;
  const res = await parentsRoute(new NextRequest(url), { params: Promise.resolve({ orgId: w.orgId, projectId: w.projectId, batchId: id }) });
  return { status: res.status, body: (await res.json()) as { id: string; ticketNumber: number; title: string }[] };
}

const titles = (r: { body: { title: string }[] }) => r.body.map((p) => p.title);

describe("parents route", () => {
  it("an exact ticket number comes first, then title matches; the ticket match is not repeated", async () => {
    const alpha = items.get("Alpha")!;
    for (const q of [`${alpha.ticketNumber}`, `#${alpha.ticketNumber}`, `${projectKey}-${alpha.ticketNumber}`, `${projectKey.toLowerCase()}-${alpha.ticketNumber}`]) {
      const r = await search(q);
      expect(r.status).toBe(200);
      expect(r.body[0]?.id).toBe(alpha.id);
      expect(r.body.filter((p) => p.id === alpha.id)).toHaveLength(1);
    }
    // "1" is Alpha's number and also in a title: the ticket first, then the title match.
    const one = await search("1");
    expect(one.body[0].id).toBe(alpha.id);
    expect(titles(one)).toContain("Ticket 1 mentioned in a title");
    expect(one.body.filter((p) => p.id === alpha.id)).toHaveLength(1);
    // Its own number in its title: listed once, as the ticket match.
    const self = items.get("Self")!;
    const own = await search(String(self.ticketNumber));
    expect(own.body[0].id).toBe(self.id);
    expect(own.body.filter((p) => p.id === self.id)).toHaveLength(1);
  });

  it("only this project's readable, live items; at most 20", async () => {
    const bulk = await search("bulk");
    expect(bulk.body).toHaveLength(20);
    expect(titles(bulk)).not.toContain("Archived bulk");
    expect(titles(bulk)).toEqual([...titles(bulk)].sort());
    expect(titles(await search("alpha"))).toEqual(["Alpha"]);
  });

  it("another project's key, or a number past INT4, gives no ticket match", async () => {
    const alpha = items.get("Alpha")!;
    expect((await search(`OTHER-${alpha.ticketNumber}`)).body).toEqual([]);
    expect((await search("99999999999")).body).toEqual([]);
  });

  it("% and _ match only themselves", async () => {
    expect(titles(await search("100%"))).toEqual(["100% done"]);
    expect(titles(await search("snake_"))).toEqual(["snake_case"]);
  });

  it("an empty q finds nothing; more than 100 characters is a 400", async () => {
    expect((await search("")).body).toEqual([]);
    expect((await search("   ")).body).toEqual([]);
    expect((await search(null)).body).toEqual([]);
    expect((await search("x".repeat(101))).status).toBe(400);
    expect((await search("x".repeat(100))).status).toBe(200);
  });

  it("a caller who can create in this project but read items only in another gets nothing", async () => {
    const who = w.people[0];
    await prisma.orgMember.updateMany({
      where: { orgId: w.orgId, userId: who },
      data: { abacRules: { rules: [{ effect: "deny", actions: ["ITEM_READ"], conditions: [{ attr: "projectId", op: "eq", value: w.projectId }] }] } },
    });
    try {
      const whoCtx = (await loadMemberAuthContext(w.orgId, who))!;
      const theirs = (await createBatch(whoCtx, { orgId: w.orgId, projectId: w.projectId }, { rows: [] }, "WIZARD")).id;
      const r = await search("Alpha", whoCtx, theirs);
      expect(r.status).toBe(200);
      expect(r.body).toEqual([]);
      expect((await search(String(items.get("Alpha")!.ticketNumber), whoCtx, theirs)).body).toEqual([]);
    } finally {
      await prisma.orgMember.updateMany({ where: { orgId: w.orgId, userId: who }, data: { abacRules: { rules: [] } } });
    }
  });

  it("a caller who can read no project at all gets nothing (no scope)", async () => {
    const who = w.people[1];
    await prisma.orgMember.updateMany({
      where: { orgId: w.orgId, userId: who },
      data: { abacRules: { rules: [{ effect: "deny", actions: ["ITEM_READ"], conditions: [] }] } },
    });
    try {
      const whoCtx = (await loadMemberAuthContext(w.orgId, who))!;
      const theirs = (await createBatch(whoCtx, { orgId: w.orgId, projectId: w.projectId }, { rows: [] }, "WIZARD")).id;
      const r = await search("Alpha", whoCtx, theirs);
      expect(r.status).toBe(200);
      expect(r.body).toEqual([]);
    } finally {
      await prisma.orgMember.updateMany({ where: { orgId: w.orgId, userId: who }, data: { abacRules: { rules: [] } } });
    }
  });

  it("another person's batch is not found; an API key is refused", async () => {
    const other = (await loadMemberAuthContext(w.orgId, w.people[0]))!;
    expect((await search("Alpha", other)).status).toBe(404);
    expect((await search("Alpha", { ...owner, isApiKey: true, scopes: ["items:write", "read", "admin"] })).status).toBe(403);
  });
});
