// @vitest-environment node
import { randomUUID } from "node:crypto";
//
// The draft routes and service, against a real database: browser only,
// owner only, the open-draft and row limits (also under concurrency), the
// purge job, and the org cascade.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { BATCH_MAX_ROWS, type BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import type { AuthContext } from "@/lib/rbac/check";
import { makeBatchWorld, type BatchWorld } from "./__tests__/world";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { GET as listRoute, POST as createRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-item-batches/route";
import {
  GET as getRoute,
  PUT as saveRoute,
  DELETE as discardRoute,
} from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-item-batches/[batchId]/route";
import { appendBatchRows, createBatch, saveBatch } from "./drafts.server";
import { purgeStaleBatches } from "./purge.server";

let w: BatchWorld;
let owner: AuthContext;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "d" });
  owner = (await loadMemberAuthContext(w.orgId, w.owner))!;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

const json = (method: string, body?: unknown, url = "http://localhost/x") => {
  const text = body === undefined ? undefined : JSON.stringify(body);
  return new NextRequest(url, {
    method,
    ...(text !== undefined && { body: text, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } }),
  });
};
const projectParams = () => ({ params: Promise.resolve({ orgId: w.orgId, projectId: w.projectId }) });
const batchParams = (batchId: string) => ({ params: Promise.resolve({ orgId: w.orgId, projectId: w.projectId, batchId }) });

const rows = (n: number, prefix = "r"): BatchRowDraft[] => Array.from({ length: n }, (_, i) => ({ tempId: `${prefix}${i}`, title: `Row ${i}` }));

async function projectOfMyOwn() {
  const p = await prisma.project.create({ data: { orgId: w.orgId, name: "limits", key: `L${Math.random().toString(36).slice(2, 6).toUpperCase()}` } });
  return p.id;
}

describe("draft routes", () => {
  it("create, read, save and discard through the routes", async () => {
    h.ctx = owner;
    const created = await createRoute(json("POST", { piIntervalId: w.piId, rows: [{ tempId: "a", typeName: "feature", title: "One" }] }), projectParams());
    expect(created.status).toBe(201);
    const batch = await created.json();
    expect(batch.rows).toEqual([{ tempId: "a", workItemTypeId: w.types.feature, title: "One" }]);
    expect(batch.reviewHash).toMatch(/^[0-9a-f]{64}$/);
    expect(batch.findings.map((f: { code: string }) => f.code)).toContain("interval_required");
    expect(batch.refs.types.map((t: { id: string }) => t.id)).toContain(w.types.feature);

    const list = await (await listRoute(json("GET"), projectParams())).json();
    expect(list.map((b: { id: string }) => b.id)).toContain(batch.id);

    const got = await getRoute(json("GET"), batchParams(batch.id));
    expect(got.status).toBe(200);

    const saved = await saveRoute(json("PUT", { revision: 0, rows: [{ tempId: "a", title: "Changed" }] }), batchParams(batch.id));
    expect(saved.status).toBe(200);
    expect((await saved.json()).revision).toBe(1);
    // A second save from the same stale page: 409.
    expect((await saveRoute(json("PUT", { revision: 0, rows: [] }), batchParams(batch.id))).status).toBe(409);

    expect((await discardRoute(json("DELETE", undefined, "http://localhost/x?revision=0"), batchParams(batch.id))).status).toBe(409);
    const discarded = await discardRoute(json("DELETE", undefined, "http://localhost/x?revision=1"), batchParams(batch.id));
    expect(discarded.status).toBe(200);
    expect((await discarded.json()).status).toBe("DISCARDED");
  });

  it("an API key of any scope is refused on every route", async () => {
    h.ctx = owner;
    const batch = await (await createRoute(json("POST", { rows: [] }), projectParams())).json();
    h.ctx = { ...owner, isApiKey: true, scopes: ["items:write", "read", "admin"] };
    const answers = await Promise.all([
      listRoute(json("GET"), projectParams()),
      createRoute(json("POST", { rows: [] }), projectParams()),
      getRoute(json("GET"), batchParams(batch.id)),
      saveRoute(json("PUT", { revision: 0, rows: [] }), batchParams(batch.id)),
      discardRoute(json("DELETE", undefined, "http://localhost/x?revision=0"), batchParams(batch.id)),
    ]);
    expect(answers.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    h.ctx = owner;
  });

  it("another person's batch is not found on GET, PUT and DELETE", async () => {
    h.ctx = owner;
    const batch = await (await createRoute(json("POST", { rows: [] }), projectParams())).json();
    h.ctx = await loadMemberAuthContext(w.orgId, w.people[0]);
    const answers = await Promise.all([
      getRoute(json("GET"), batchParams(batch.id)),
      saveRoute(json("PUT", { revision: 0, rows: [] }), batchParams(batch.id)),
      discardRoute(json("DELETE", undefined, "http://localhost/x?revision=0"), batchParams(batch.id)),
    ]);
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404]);
    h.ctx = owner;
  });

  it("a body over 2 MB, or with no stated size, is refused before it is read", async () => {
    h.ctx = owner;
    const big = new NextRequest("http://localhost/x", { method: "POST", body: "{}", headers: { "content-length": String(3 * 1024 * 1024) } });
    expect((await createRoute(big, projectParams())).status).toBe(400);
    const unsized = new NextRequest("http://localhost/x", { method: "POST", body: "{}" });
    unsized.headers.delete("content-length");
    expect((await createRoute(unsized, projectParams())).status).toBe(400);
  });
});

describe("row cap", () => {
  it("250 rows pass and 251 are refused on create and save", async () => {
    h.ctx = owner;
    const ok = await createRoute(json("POST", { rows: rows(BATCH_MAX_ROWS) }), projectParams());
    expect(ok.status).toBe(201);
    const batch = await ok.json();
    expect((await createRoute(json("POST", { rows: rows(BATCH_MAX_ROWS + 1) }), projectParams())).status).toBe(400);
    expect((await saveRoute(json("PUT", { revision: batch.revision, rows: rows(BATCH_MAX_ROWS + 1) }), batchParams(batch.id))).status).toBe(400);
    expect((await saveRoute(json("PUT", { revision: batch.revision, rows: rows(BATCH_MAX_ROWS) }), batchParams(batch.id))).status).toBe(200);
  });

  it("an append past 250 is refused, and two appends at once can't together pass it", async () => {
    const key = { orgId: w.orgId, projectId: w.projectId };
    const conversationId = randomUUID();
    const d = await createBatch(owner, key, { rows: rows(200), conversationId }, "ASSISTANT");
    const k = { ...key, batchId: d.id };
    expect(await appendBatchRows(owner, k, { revision: d.revision, rows: rows(51, "x"), conversationId })).toEqual({ miss: "rows" });
    const after = await appendBatchRows(owner, k, { revision: d.revision, rows: rows(50, "x"), conversationId });
    expect("batch" in after && after.batch.rows).toHaveLength(250);

    const e = await createBatch(owner, key, { rows: rows(200), conversationId }, "ASSISTANT");
    const ke = { ...key, batchId: e.id };
    const both = await Promise.all([
      appendBatchRows(owner, ke, { revision: e.revision, rows: rows(30, "p"), conversationId }),
      appendBatchRows(owner, ke, { revision: e.revision, rows: rows(30, "q"), conversationId }),
    ]);
    expect(both.filter((r) => "batch" in r)).toHaveLength(1);
    expect(both.filter((r) => "miss" in r).map((r) => ("miss" in r ? r.miss : null))).toEqual(["changed"]);
    const stored = await prisma.workItemBatch.findUniqueOrThrow({ where: { id: e.id } });
    expect((stored.rows as unknown[]).length).toBe(230);
  });
});

describe("open-draft limit", () => {
  it("21 creates at once: exactly 20 succeed; the next is refused with a plain message", async () => {
    const projectId = await projectOfMyOwn();
    const key = { orgId: w.orgId, projectId };
    const all = await Promise.allSettled(Array.from({ length: 21 }, () => createBatch(owner, key, { rows: [] }, "WIZARD")));
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(20);
    const refused = all.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason.message).toMatch(/20 open plans/);
    await expect(createBatch(owner, key, { rows: [] }, "WIZARD")).rejects.toMatchObject({ status: 409 });
  });
});

describe("purge and cascade", () => {
  it("the purge deletes drafts and discarded plans untouched for 30 days, and keeps committed ones", async () => {
    const projectId = await projectOfMyOwn();
    const mk = async (status: "DRAFT" | "DISCARDED" | "COMMITTED", daysAgo: number) => {
      const b = await prisma.workItemBatch.create({ data: { orgId: w.orgId, projectId, createdById: w.owner, status } });
      await prisma.$executeRaw`UPDATE work_item_batches SET updated_at = now() - make_interval(days => ${daysAgo}) WHERE id = ${b.id}::uuid`;
      return b.id;
    };
    const oldDraft = await mk("DRAFT", 31);
    const oldDiscarded = await mk("DISCARDED", 31);
    const oldCommitted = await mk("COMMITTED", 90);
    const recentDraft = await mk("DRAFT", 5);
    await purgeStaleBatches();
    const left = (await prisma.workItemBatch.findMany({ where: { projectId }, select: { id: true } })).map((b) => b.id);
    expect(left.sort()).toEqual([oldCommitted, recentDraft].sort());
    expect(left).not.toContain(oldDraft);
    expect(left).not.toContain(oldDiscarded);
  });

  it("deleting the org removes its batches", async () => {
    const t = await makeBatchWorld({ people: 0, tag: "x" });
    const ctx = (await loadMemberAuthContext(t.orgId, t.owner))!;
    const d = await createBatch(ctx, { orgId: t.orgId, projectId: t.projectId }, { rows: rows(2) }, "WIZARD");
    await saveBatch(ctx, { orgId: t.orgId, projectId: t.projectId, batchId: d.id }, { revision: 0, rows: rows(3) });
    await prisma.organization.delete({ where: { id: t.orgId } });
    expect(await prisma.workItemBatch.count({ where: { id: d.id } })).toBe(0);
    await t.cleanup();
  });
});

describe("save rate limit", () => {
  it("over 60 saves a minute: a 429 in the problem format, with Retry-After", async () => {
    const t = await makeBatchWorld({ people: 0, tag: "rl" });
    try {
      h.ctx = await loadMemberAuthContext(t.orgId, t.owner);
      const params = { params: Promise.resolve({ orgId: t.orgId, projectId: t.projectId }) };
      let limited: Response | null = null;
      for (let i = 0; i < 70 && !limited; i++) {
        const r = await createRoute(json("POST", { rows: [] }), params);
        if (r.status === 429) limited = r;
      }
      expect(limited).not.toBeNull();
      expect(limited!.headers.get("content-type")).toContain("application/problem+json");
      expect(limited!.headers.get("retry-after")).toMatch(/^\d+$/);
      expect(await limited!.json()).toMatchObject({ status: 429, code: "rate_limited" });
    } finally {
      h.ctx = owner;
      await t.cleanup();
    }
  });
});
