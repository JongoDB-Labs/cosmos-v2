// @vitest-environment node
//
// The audit rows of a batch commit (USMCPO-86): `logAuditMany` writes what one
// `logAudit` per entry writes (attribution included), and a commit's rows come
// in plan order, each linked to the one before in the hash chain.
//
// Its own file: `next/headers` is mocked here so attribution is not empty, and
// that mock must touch nothing else.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { makeBatchWorld, type BatchWorld } from "./__tests__/world";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));

const h = vi.hoisted(() => ({
  /** The request's headers; null: outside a request (headers() throws). */
  headers: null as Headers | null,
  apiKeyId: "",
}));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (!h.headers) throw new Error("headers() outside a request");
    return h.headers;
  },
}));
// A key "verifies" only when it is the test's own bearer.
vi.mock("@/lib/auth/api-key", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/auth/api-key")>();
  return { ...m, verifiedApiKeyId: async (authorization: string | null) => (authorization === "Bearer test-key" ? h.apiKeyId : null) };
});

import { logAudit, logAuditMany, type AuditEntry } from "@/lib/audit";
import { createBatch, getBatch } from "./drafts.server";
import { commitBatch } from "./commit.server";
import { depthOrder } from "./validate";

const SESSION = () => new Headers({ cookie: "theme=dark; session=abc" });
const API_KEY = () => new Headers({ authorization: "Bearer test-key" });

let w: BatchWorld;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "aud" });
  h.apiKeyId = (await prisma.$queryRaw<{ id: string }[]>`SELECT gen_random_uuid()::text AS id`)[0].id;
}, 60_000);

afterAll(async () => {
  h.headers = null;
  await w?.cleanup();
});

/** The columns an audit row carries for its caller, in `seq` order. */
async function rowsOf(action: string) {
  return prisma.auditLog.findMany({
    where: { orgId: w.orgId, action },
    orderBy: { seq: "asc" },
    select: { orgId: true, userId: true, action: true, entity: true, entityId: true, metadata: true, ipAddress: true },
  });
}

/** The entries again, under another action, so the two writers' rows can be told apart. */
const tagged = (entries: AuditEntry[], action: string) => entries.map((e) => ({ ...e, action }));
/** An object without the given keys. */
const without = (o: object, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const strip = (rows: Awaited<ReturnType<typeof rowsOf>>) => rows.map((r) => without(r, "action"));

describe("logAuditMany writes what logAudit writes", () => {
  it("one entry with a session: the same row, attribution included", async () => {
    h.headers = SESSION();
    try {
      const entry: AuditEntry = { orgId: w.orgId, userId: w.owner, action: "", entity: "thing", entityId: "e1", metadata: { k: 1 }, ipAddress: "10.0.0.1" };
      await logAuditMany(tagged([entry], "one.many"));
      await logAudit(tagged([entry], "one.single")[0]);
      const [many, single] = [await rowsOf("one.many"), await rowsOf("one.single")];
      expect(many).toHaveLength(1);
      expect(strip(many)).toEqual(strip(single));
      expect(many[0].metadata).toEqual({ authMethod: "session", k: 1 });
    } finally {
      h.headers = null;
    }
  });

  it("many entries, for a key, for a session and outside a request: overrides, missing fields and non-object metadata as logAudit", async () => {
    const entries: AuditEntry[] = [
      { orgId: w.orgId, userId: w.owner, action: "", entity: "thing", entityId: "a", metadata: { authMethod: "mine", n: 1 }, ipAddress: "10.0.0.2" },
      { orgId: w.orgId, action: "", entity: "thing" },
      { orgId: w.orgId, userId: w.people[0], action: "", entity: "other", entityId: "c", metadata: [1, "two"] },
      { orgId: w.orgId, action: "", entity: "thing", entityId: "d", metadata: { nested: { deep: true } } },
    ];
    const modes: [string, (() => Headers) | null, Record<string, unknown>][] = [
      ["key", API_KEY, { authMethod: "api_key", apiKeyId: h.apiKeyId }],
      ["session", SESSION, { authMethod: "session" }],
      ["none", null, {}],
    ];
    for (const [mode, headers, auth] of modes) {
      h.headers = headers?.() ?? null;
      try {
        await logAuditMany(tagged(entries, `m.${mode}.many`));
        for (const e of tagged(entries, `m.${mode}.single`)) await logAudit(e);
      } finally {
        h.headers = null;
      }
      const [many, single] = [await rowsOf(`m.${mode}.many`), await rowsOf(`m.${mode}.single`)];
      expect(many).toHaveLength(4);
      expect(strip(many)).toEqual(strip(single));
      expect(strip(many).map((r) => r.entityId)).toEqual(["a", null, "c", "d"]);
      expect(many[0].metadata).toEqual({ ...auth, authMethod: "mine", n: 1 });
      expect(many[1].metadata).toEqual(auth);
      expect(many[2].metadata).toEqual([1, "two"]);
      expect(many[1]).toMatchObject({ userId: null, entityId: null, ipAddress: null });
    }
  });
});

describe("a batch commit's audit rows", () => {
  it("one per item in plan order, then the batch; exact columns; each linked to the one before; the chain verifies", async () => {
    const ctx = (await loadMemberAuthContext(w.orgId, w.owner))!;
    const key = { orgId: w.orgId, projectId: w.projectId };
    const rows: BatchRowDraft[] = [
      { tempId: "c", workItemTypeId: w.types.feature, title: "Child", parent: { tempId: "p" }, intervalId: w.sprintId, tags: ["Audit"] },
      { tempId: "p", workItemTypeId: w.types.epic, title: "Parent" },
      { tempId: "q", workItemTypeId: w.types.epic, title: "Other" },
      { tempId: "r", workItemTypeId: w.types.epic, title: "Third", assigneeIds: [w.people[0]] },
    ];
    const plan = depthOrder(rows.map((r) => ({ ...r, parent: r.parent ?? null })));
    expect(plan.map((r) => r.tempId)).toEqual(["p", "q", "r", "c"]);
    const d = await createBatch(ctx, key, { rows }, "WIZARD");
    const reviewed = await getBatch(ctx, { ...key, batchId: d.id });
    h.headers = SESSION();
    let out!: Awaited<ReturnType<typeof commitBatch>>;
    try {
      out = await commitBatch(ctx, { ...key, batchId: d.id }, { revision: reviewed.revision, reviewHash: reviewed.reviewHash });
    } finally {
      h.headers = null;
    }

    const audit = await prisma.$queryRaw<
      { orgId: string; userId: string | null; action: string; entity: string; entityId: string | null; metadata: unknown; ipAddress: string | null; seq: bigint | null; rowHash: string | null; prevHash: string | null }[]
    >`
      SELECT org_id::text AS "orgId", user_id::text AS "userId", action, entity, entity_id AS "entityId", metadata,
             ip_address AS "ipAddress", seq, encode(row_hash, 'hex') AS "rowHash", encode(prev_hash, 'hex') AS "prevHash"
      FROM audit_logs
      WHERE org_id = ${w.orgId}::uuid
        AND (metadata->>'batchId' = ${d.id} OR (entity = 'work_item_batch' AND entity_id = ${d.id}))
      ORDER BY seq`;
    const items = new Map((await prisma.workItem.findMany({ where: { projectId: w.projectId } })).map((i) => [i.id, i]));
    const expected = [
      ...plan.map((r) => {
        const made = out.result[r.tempId];
        return {
          orgId: w.orgId, userId: w.owner, action: "work_item.created", entity: "work_item", entityId: made.id,
          metadata: { authMethod: "session", title: r.title, workItemTypeId: r.workItemTypeId, ticketNumber: String(made.ticketNumber), batchId: d.id },
          ipAddress: null,
        };
      }),
      {
        orgId: w.orgId, userId: w.owner, action: "work_item_batch.committed", entity: "work_item_batch", entityId: d.id,
        metadata: { authMethod: "session", projectId: w.projectId, count: 4, source: "WIZARD" }, ipAddress: null,
      },
    ];
    expect(audit).toHaveLength(items.size + 1);
    expect(audit.map((a) => without(a, "seq", "rowHash", "prevHash"))).toEqual(expected);
    for (const [i, a] of audit.entries()) {
      expect(a.seq).not.toBeNull();
      expect(a.rowHash).not.toBeNull();
      if (i > 0) {
        expect(a.seq! > audit[i - 1].seq!).toBe(true);
        expect(a.prevHash).toBe(audit[i - 1].rowHash);
      }
    }
    const broken = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM verify_audit_chain('audit_logs'::regclass)`;
    expect(Number(broken[0].n)).toBe(0);
  });
});
