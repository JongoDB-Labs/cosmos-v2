// @vitest-environment node
//
// Committing a plan of many work items, against a real database: all or
// nothing, safe to call twice, refused when anything the person reviewed has
// changed. Every commit test runs twice: against the commit service, and
// through the commit route (browser session mocked), whose answers carry the
// same status and findings.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { ForbiddenError, type AuthContext } from "@/lib/rbac/check";
import { makeBatchWorld, type BatchWorld } from "./__tests__/world";
import { processOutboxBatch } from "@/lib/automation/outbox.server";
import { createWorkItemRows, type NewWorkItemRow } from "@/lib/work-items/write.server";
import { batchCorrelationId } from "@/lib/automation/batch-marker";
import { allocateTicketNumbers } from "@/lib/work-items/allocate";
import { depthOrder } from "./validate";
import { withLockCycle, type HolderEnd } from "@/lib/testing/lock-cycle";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));

const h = vi.hoisted(() => ({
  ctx: null as unknown,
  // The observer a commit through the route gets: read once, when the service is called.
  observer: undefined as import("./commit.server").CommitObserver | undefined,
  rateLimited: false,
  // Set by the late-rollback test only: the batch's audit insert runs, then this is thrown.
  auditThrows: null as Error | null,
  auditReturned: 0,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
// The route cannot pass a test's observer; the service it calls picks it up here.
vi.mock("./commit.server", async (importOriginal) => {
  const m = await importOriginal<typeof import("./commit.server")>();
  return {
    ...m,
    commitBatch: (...[c, k, sent, observer]: Parameters<typeof m.commitBatch>) => m.commitBatch(c, k, sent, observer ?? h.observer ?? {}),
  };
});
// Many commits by one person in a minute here; the limit has its own test.
vi.mock("./http.server", async (importOriginal) => {
  const m = await importOriginal<typeof import("./http.server")>();
  return { ...m, commitRateLimit: (...a: Parameters<typeof m.commitRateLimit>) => (h.rateLimited ? m.commitRateLimit(...a) : null) };
});

// The real audit insert, then (only while a test sets the flag) a failure after it.
vi.mock("@/lib/audit", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...m,
    logAuditMany: async (...a: Parameters<typeof m.logAuditMany>) => {
      await m.logAuditMany(...a);
      if (h.auditThrows) {
        h.auditReturned++;
        throw h.auditThrows;
      }
    },
  };
});

import { createBatch, getBatch, saveBatch, discardBatch } from "./drafts.server";
import { commitBatch, BatchCheckError, type CommitObserver } from "./commit.server";
import { POST as commitRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-item-batches/[batchId]/commit/route";

type Via = "service" | "route";
/** How the commit tests reach the commit: set by the suite that runs them. */
let via: Via = "service";

let w: BatchWorld;
let ctx: AuthContext;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 3, tag: "c" });
  ctx = (await loadMemberAuthContext(w.orgId, w.owner))!;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

/**
 * Project keys are unique per org. A counter can't repeat (random 4-char keys
 * clashed about once per thousand runs); this file has its own org, and
 * world.ts keys start with "B", so no clash.
 */
let keySeq = 0;

/** Each test plans in a project of its own, so counts and ticket numbers are its own. */
async function freshProject(name: string, keys?: string[]) {
  const p = await prisma.project.create({
    data: { orgId: w.orgId, name, key: `K${++keySeq}` },
  });
  await ensureFixtureStatuses(p.id, keys);
  const sprint = await prisma.interval.create({
    data: {
      orgId: w.orgId, projectId: p.id, intervalKind: "SPRINT", number: 1, name: "S1",
      startDate: new Date(`${w.sprintStart}T00:00:00Z`), endDate: new Date(`${w.sprintEnd}T00:00:00Z`),
    },
  });
  return { projectId: p.id, sprintId: sprint.id };
}

const tree = (sprintId: string, over: Partial<BatchRowDraft> = {}): BatchRowDraft[] => [
  { tempId: "e", workItemTypeId: w.types.epic, title: "Epic one", intervalId: sprintId, tags: ["Plan", "Q1"], ...over },
  { tempId: "f", workItemTypeId: w.types.feature, title: "Feature one", parent: { tempId: "e" }, intervalId: sprintId, ...over },
  {
    tempId: "s", workItemTypeId: w.types.story, title: "Story one", parent: { tempId: "f" }, intervalId: sprintId,
    assigneeIds: [w.people[0], w.people[1]], storyPoints: 5, estimateHours: 2, startDate: "2027-01-05", dueDate: "2027-01-20",
    tags: ["plan"], priority: "HIGH", description: "As a user...", ...over,
  },
];

async function draft(projectId: string, rows: BatchRowDraft[], piIntervalId: string | null = null, who = ctx) {
  const d = await createBatch(who, { orgId: w.orgId, projectId }, { piIntervalId, rows }, "WIZARD");
  const r = await getBatch(who, { orgId: w.orgId, projectId, batchId: d.id });
  return { key: { orgId: w.orgId, projectId, batchId: d.id }, revision: r.revision, reviewHash: r.reviewHash, detail: r };
}

type Key = { orgId: string; projectId: string; batchId: string };
type Outcome = Awaited<ReturnType<typeof commitBatch>>;

/** A refusal from the route, shaped like the service's: status, findings, message. */
class RouteRefusal extends Error {
  constructor(readonly status: number, readonly findings: { code: string; level?: string }[], message: string) {
    super(message);
  }
}

function commitRequest(body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest("http://localhost/commit", {
    method: "POST",
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}

async function commitThroughRoute(who: AuthContext, key: Key, sent: { revision: number; reviewHash: string }, observer?: CommitObserver): Promise<Outcome> {
  h.ctx = who;
  h.observer = observer;
  const res = await commitRoute(commitRequest(sent), { params: Promise.resolve(key) });
  const body = await res.json();
  if (res.status !== 200) throw new RouteRefusal(res.status, body.issues ?? [], body.detail ?? "");
  return body as Outcome;
}

/** Commit, through the service or the route (the suite's `via`). */
function commitWith(who: AuthContext, key: Key, sent: { revision: number; reviewHash: string }, observer: CommitObserver = {}) {
  return via === "service" ? commitBatch(who, key, sent, observer) : commitThroughRoute(who, key, sent, observer);
}

const commitOf = (d: Awaited<ReturnType<typeof draft>>, who = ctx, observer: CommitObserver = {}) =>
  commitWith(who, d.key, { revision: d.revision, reviewHash: d.reviewHash }, observer);

async function refusal(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as { status: number; findings?: { code: string }[]; message: string };
  }
  throw new Error("expected a refusal");
}

const itemsIn = (projectId: string) => prisma.workItem.count({ where: { projectId } });

/** The commit tests, run once per way in. */
function commitSuite() {
  describe("commit: happy path", () => {
    it("creates every row with every field, parents linked, numbers contiguous, one activity and audit row each", async () => {
      const { projectId, sprintId } = await freshProject("happy");
      const d = await draft(projectId, tree(sprintId).map((r) => ({ ...r, teamId: null })));
      const before = new Date();
      const out = await commitOf(d);
      expect(out.alreadyCommitted).toBe(false);

      const items = await prisma.workItem.findMany({
        where: { projectId },
        include: { assignees: { orderBy: { sortOrder: "asc" } } },
        orderBy: { ticketNumber: "asc" },
      });
      expect(items).toHaveLength(3);
      const [e, f, s] = ["e", "f", "s"].map((t) => items.find((i) => i.id === out.result[t].id)!);
      expect(items.map((i) => i.ticketNumber)).toEqual([1, 2, 3]);
      expect([e, f, s].map((i) => i.ticketNumber)).toEqual([1, 2, 3]);
      expect(f.parentId).toBe(e.id);
      expect(s.parentId).toBe(f.id);
      expect(s).toMatchObject({
        title: "Story one", description: "As a user...", workItemTypeId: w.types.story, intervalId: sprintId,
        storyPoints: 5, originalEstimate: 7200, priority: "HIGH", assigneeId: w.people[0], createdById: w.owner,
      });
      expect(s.assignees.map((a) => a.userId)).toEqual([w.people[0], w.people[1]]);
      expect(s.startDate?.toISOString()).toBe("2027-01-05T00:00:00.000Z");
      expect(s.dueDate?.toISOString()).toBe("2027-01-20T00:00:00.000Z");
      // Starting status: the workflow's initial one; sort order counts up in it.
      expect(new Set(items.map((i) => i.columnKey)).size).toBe(1);
      expect(items.map((i) => i.sortOrder)).toEqual([0, 1, 2]);
      // Tags through the catalogue, first spelling kept.
      expect(e.tags.sort()).toEqual(["Plan", "Q1"]);
      expect(s.tags).toEqual(["Plan"]);
      expect(f.tags).toEqual([]);

      expect(await prisma.activity.count({ where: { workItemId: { in: items.map((i) => i.id) }, action: "created" } })).toBe(3);
      const audits = await prisma.auditLog.findMany({ where: { orgId: w.orgId, createdAt: { gte: before } } });
      const created = audits.filter((a) => a.action === "work_item.created" && items.some((i) => i.id === a.entityId));
      expect(created).toHaveLength(3);
      expect(created.every((a) => (a.metadata as { batchId?: string }).batchId === d.key.batchId)).toBe(true);
      expect(audits.filter((a) => a.action === "work_item_batch.committed" && a.entityId === d.key.batchId)).toHaveLength(1);

      // Events: written as an import, none as a plugin; tagged items also record their tags update.
      const events = await prisma.domainEvent.findMany({ where: { subjectId: { in: items.map((i) => i.id) } } });
      expect(new Set(events.map((ev) => ev.source))).toEqual(new Set(["IMPORT"]));
      expect(events.filter((ev) => ev.type === "work_item.created")).toHaveLength(3);
      expect(events.filter((ev) => ev.type === "work_item.updated")).toHaveLength(2);

      const batch = await prisma.workItemBatch.findUniqueOrThrow({ where: { id: d.key.batchId } });
      expect(batch.status).toBe("COMMITTED");
      expect(batch.committedAt).not.toBeNull();
      expect(batch.result).toEqual(out.result);
    });

    it("parents under an existing item the caller can read", async () => {
      const { projectId, sprintId } = await freshProject("existing-parent");
      const first = await commitOf(await draft(projectId, [tree(sprintId)[0]]));
      const d = await draft(projectId, [
        { tempId: "f2", workItemTypeId: w.types.feature, title: "Under existing", parent: { itemId: first.result.e.id }, intervalId: sprintId },
      ]);
      const out = await commitOf(d);
      const f2 = await prisma.workItem.findUniqueOrThrow({ where: { id: out.result.f2.id } });
      expect(f2.parentId).toBe(first.result.e.id);
    });

    it("a starting status from the workflow, in a project with reordered statuses and no backlog", async () => {
      const { projectId, sprintId } = await freshProject("statuses", ["ready", "doing", "finished"]);
      await prisma.workflowStatus.updateMany({ where: { projectId, key: "doing" }, data: { sortOrder: -1 } });
      const out = await commitOf(await draft(projectId, [tree(sprintId)[0]]));
      const item = await prisma.workItem.findUniqueOrThrow({ where: { id: out.result.e.id } });
      expect(item.columnKey).toBe("doing");
    });
  });

  describe("commit: safe twice", () => {
    it("two commits at once make one set, and both answers carry the same ids", async () => {
      const { projectId, sprintId } = await freshProject("double");
      const d = await draft(projectId, tree(sprintId));
      const [a, b] = await Promise.all([commitOf(d), commitOf(d)]);
      expect(await itemsIn(projectId)).toBe(3);
      expect(a.result).toEqual(b.result);
      expect([a.alreadyCommitted, b.alreadyCommitted].sort()).toEqual([false, true]);
    });

    it("a retry after success gets the stored result, even after a sprint it used was deleted", async () => {
      const { projectId, sprintId } = await freshProject("retry");
      const d = await draft(projectId, tree(sprintId));
      const first = await commitOf(d);
      const again = await commitOf(d);
      expect(again).toEqual({ ...first, alreadyCommitted: true });
      await prisma.interval.delete({ where: { id: sprintId } });
      expect(await commitOf(d)).toEqual({ ...first, alreadyCommitted: true });
      expect(await itemsIn(projectId)).toBe(3);
    });

    it("a save or discard after a commit leaves the batch committed with its result", async () => {
      const { projectId, sprintId } = await freshProject("race");
      const d = await draft(projectId, tree(sprintId));
      const out = await commitOf(d);
      const saved = await saveBatch(ctx, d.key, { revision: d.revision, rows: [] });
      expect(saved.status).toBe("COMMITTED");
      expect(saved.result).toEqual(out.result);
      expect((await discardBatch(ctx, d.key, d.revision)).status).toBe("COMMITTED");
      const batch = await prisma.workItemBatch.findUniqueOrThrow({ where: { id: d.key.batchId } });
      expect(batch.status).toBe("COMMITTED");
      expect(batch.result).toEqual(out.result);
    });
  });

  describe("commit: refused when the plan changed", () => {
    it("a stale revision: 409, nothing written", async () => {
      const { projectId, sprintId } = await freshProject("stale");
      const d = await draft(projectId, tree(sprintId));
      await saveBatch(ctx, d.key, { revision: d.revision, rows: tree(sprintId) });
      const e = await refusal(commitOf(d));
      expect(e.status).toBe(409);
      expect(await itemsIn(projectId)).toBe(0);
    });

    it("a new warning since review: 409 with the new findings, nothing written", async () => {
      const { projectId, sprintId } = await freshProject("new-warning");
      const d = await draft(projectId, tree(sprintId));
      // The sprint ends earlier now: the Story's due date falls outside it.
      await prisma.interval.update({ where: { id: sprintId }, data: { endDate: new Date("2027-01-10T00:00:00Z") } });
      const e = await refusal(commitOf(d));
      if (via === "service") expect(e).toBeInstanceOf(BatchCheckError);
      expect(e.status).toBe(409);
      expect(e.findings!.map((f) => f.code)).toContain("dates_outside_interval");
      expect(await itemsIn(projectId)).toBe(0);
    });

    it("a changed starting status: 409, nothing written", async () => {
      const { projectId, sprintId } = await freshProject("status-changed");
      const d = await draft(projectId, tree(sprintId));
      const first = await prisma.workflowStatus.findFirstOrThrow({ where: { projectId }, orderBy: { sortOrder: "asc" } });
      await prisma.workflowStatus.updateMany({ where: { projectId, NOT: { key: first.key } }, data: { sortOrder: -5 } });
      const e = await refusal(commitOf(d));
      expect(e.status).toBe(409);
      expect(await itemsIn(projectId)).toBe(0);
    });

    it("a save between the checks and the lock (an assignee a policy denies): 409, the new assignee never written", async () => {
      const { projectId, sprintId } = await freshProject("save-between");
      const d = await draft(projectId, tree(sprintId));
      const e = await refusal(
        commitOf(d, ctx, {
          afterPreflight: async () => {
            await saveBatch(ctx, d.key, { revision: d.revision, rows: tree(sprintId, { assigneeIds: [w.people[2]] }) });
          },
        }),
      );
      expect(e.status).toBe(409);
      expect(await itemsIn(projectId)).toBe(0);
    });

    it("a sprint deleted, moved to another PI, or completed between review and commit", async () => {
      // Deleted after the checks, before the lock: the reload inside the transaction refuses it.
      const a = await freshProject("sprint-deleted");
      const da = await draft(a.projectId, tree(a.sprintId));
      const ea = await refusal(commitOf(da, ctx, { afterPreflight: async () => void (await prisma.interval.delete({ where: { id: a.sprintId } })) }));
      expect(ea.status).toBe(422);
      expect(ea.findings!.map((f) => f.code)).toContain("interval_not_found");
      expect(await itemsIn(a.projectId)).toBe(0);
      expect((await prisma.workItemBatch.findUniqueOrThrow({ where: { id: da.key.batchId } })).status).toBe("DRAFT");

      // Moved out of the chosen PI.
      const pi = await prisma.interval.create({
        data: {
          orgId: w.orgId, projectId: a.projectId, intervalKind: "PROGRAM_INCREMENT", number: 9, name: "PI",
          startDate: new Date("2027-01-01T00:00:00Z"), endDate: new Date("2027-06-30T00:00:00Z"),
        },
      });
      const s2 = await prisma.interval.create({
        data: {
          orgId: w.orgId, projectId: a.projectId, intervalKind: "SPRINT", number: 10, name: "S2", parentId: pi.id,
          startDate: new Date(`${w.sprintStart}T00:00:00Z`), endDate: new Date(`${w.sprintEnd}T00:00:00Z`),
        },
      });
      const db = await draft(a.projectId, tree(s2.id), pi.id);
      await prisma.interval.update({ where: { id: s2.id }, data: { parentId: null } });
      const eb = await refusal(commitOf(db));
      expect(eb.status).toBe(422);
      expect(eb.findings!.map((f) => f.code)).toContain("interval_outside_pi");

      // Completed: a new warning, so the review is stale.
      await prisma.interval.update({ where: { id: s2.id }, data: { parentId: pi.id } });
      const dc = await draft(a.projectId, tree(s2.id), pi.id);
      await prisma.interval.update({ where: { id: s2.id }, data: { status: "COMPLETED" } });
      const ec = await refusal(commitOf(dc));
      expect(ec.status).toBe(409);
      expect(await itemsIn(a.projectId)).toBe(0);
    });
  });

  describe("commit: all or nothing", () => {
    it("one bad row (a sprint from another project): 422, zero items, batch still a draft", async () => {
      const { projectId, sprintId } = await freshProject("bad-row");
      const other = await freshProject("elsewhere");
      const rows = tree(sprintId);
      rows[2] = { ...rows[2], intervalId: other.sprintId };
      const d = await draft(projectId, rows);
      expect(d.detail.findings.some((f) => f.level === "error" && f.code === "interval_not_found")).toBe(true);
      const e = await refusal(commitOf(d));
      expect(e.status).toBe(422);
      expect(await itemsIn(projectId)).toBe(0);
      expect((await prisma.workItemBatch.findUniqueOrThrow({ where: { id: d.key.batchId } })).status).toBe("DRAFT");
    });

    it("a parent the caller can't read (another project's item) is an error, not committed", async () => {
      const { projectId, sprintId } = await freshProject("foreign-parent");
      const other = await freshProject("other-parent");
      const theirs = await commitOf(await draft(other.projectId, [tree(other.sprintId)[0]]));
      const d = await draft(projectId, [
        { tempId: "x", workItemTypeId: w.types.feature, title: "Under theirs", parent: { itemId: theirs.result.e.id }, intervalId: sprintId },
      ]);
      expect(d.detail.findings.map((f) => f.code)).toContain("parent_not_found");
      expect((await refusal(commitOf(d))).status).toBe(422);
      expect(await itemsIn(projectId)).toBe(0);
    });

    it("a deny policy on one assignee refuses the whole batch", async () => {
      const { projectId, sprintId } = await freshProject("deny");
      const maker = w.people[0];
      await prisma.orgMember.updateMany({
        where: { orgId: w.orgId, userId: maker },
        data: { abacRules: { rules: [{ effect: "deny", actions: ["ITEM_CREATE"], conditions: [{ attr: "assigneeId", op: "eq", value: w.people[2] }] }] } },
      });
      try {
        const makerCtx = (await loadMemberAuthContext(w.orgId, maker))!;
        const rows = tree(sprintId, { assigneeIds: [w.people[1]] });
        rows[1] = { ...rows[1], assigneeIds: [w.people[2]] };
        const d = await draft(projectId, rows, null, makerCtx);
        const e = await refusal(commitOf(d, makerCtx));
        if (via === "service") expect(e).toBeInstanceOf(ForbiddenError);
        else expect(e.status).toBe(403);
        expect(await itemsIn(projectId)).toBe(0);
      } finally {
        await prisma.orgMember.updateMany({ where: { orgId: w.orgId, userId: maker }, data: { abacRules: { rules: [] } } });
      }
    });

    it("a failed commit leaves no new labels; two batches in different projects with the same new tags both commit", async () => {
      const a = await freshProject("labels-a");
      const b = await freshProject("labels-b");
      const tag = `fresh-${Math.random().toString(36).slice(2, 8)}`;
      const bad = await draft(a.projectId, tree(a.sprintId, { tags: [tag, "Zeta"] }));
      // Deleted after the checks: the transaction rolls back, labels with it.
      await refusal(commitOf(bad, ctx, { afterPreflight: async () => void (await prisma.interval.delete({ where: { id: a.sprintId } })) }));
      expect(await prisma.label.count({ where: { orgId: w.orgId, name: tag } })).toBe(0);

      const c = await freshProject("labels-c");
      const tags = [`${tag}-x`, `${tag}-y`, `${tag}-z`];
      const db = await draft(b.projectId, tree(b.sprintId, { tags }));
      const dc = await draft(c.projectId, tree(c.sprintId, { tags: [...tags].reverse() }));
      const [rb, rc] = await Promise.all([commitOf(db), commitOf(dc)]);
      expect(Object.keys(rb.result)).toHaveLength(3);
      expect(Object.keys(rc.result)).toHaveLength(3);
      expect(await prisma.label.count({ where: { orgId: w.orgId, name: { in: tags } } })).toBe(3);
    });
  });

  describe("drafts: who and what", () => {
    it("another person's batch is not found on read, save, discard and commit", async () => {
      const { projectId, sprintId } = await freshProject("not-yours");
      const d = await draft(projectId, tree(sprintId));
      const other = (await loadMemberAuthContext(w.orgId, w.people[0]))!;
      expect((await refusal(getBatch(other, d.key))).status).toBe(404);
      expect((await refusal(saveBatch(other, d.key, { revision: d.revision, rows: [] }))).status).toBe(404);
      expect((await refusal(discardBatch(other, d.key, d.revision))).status).toBe(404);
      expect((await refusal(commitOf(d, other))).status).toBe(404);
    });

    it("without sprint access, the draft shows no sprint names or dates", async () => {
      const { projectId, sprintId } = await freshProject("no-sprints");
      const who = w.people[1];
      await prisma.orgMember.updateMany({
        where: { orgId: w.orgId, userId: who },
        data: { abacRules: { rules: [{ effect: "deny", actions: ["SPRINT_READ"], conditions: [{ attr: "projectId", op: "eq", value: projectId }] }] } },
      });
      try {
        const whoCtx = (await loadMemberAuthContext(w.orgId, who))!;
        const d = await draft(projectId, tree(sprintId), null, whoCtx);
        expect(d.detail.refs.sprintAccess).toBe(false);
        expect(d.detail.refs.intervals).toEqual([]);
        expect(JSON.stringify(d.detail)).not.toContain('"S1"');
        // A row naming a sprint can't be completed by this caller.
        expect(d.detail.findings.some((f) => f.code === "interval_not_found")).toBe(true);
      } finally {
        await prisma.orgMember.updateMany({ where: { orgId: w.orgId, userId: who }, data: { abacRules: { rules: [] } } });
      }
    });

    it("a PI from another project is refused on save; a PI deleted after save is an error and blocks the commit", async () => {
      const { projectId, sprintId } = await freshProject("pi");
      const other = await freshProject("pi-other");
      const theirPi = await prisma.interval.create({
        data: {
          orgId: w.orgId, projectId: other.projectId, intervalKind: "PROGRAM_INCREMENT", number: 5, name: "Their PI",
          startDate: new Date("2027-01-01T00:00:00Z"), endDate: new Date("2027-06-30T00:00:00Z"),
        },
      });
      expect((await refusal(createBatch(ctx, { orgId: w.orgId, projectId }, { piIntervalId: theirPi.id, rows: [] }, "WIZARD"))).status).toBe(400);

      const pi = await prisma.interval.create({
        data: {
          orgId: w.orgId, projectId, intervalKind: "PROGRAM_INCREMENT", number: 6, name: "Our PI",
          startDate: new Date("2027-01-01T00:00:00Z"), endDate: new Date("2027-06-30T00:00:00Z"),
        },
      });
      await prisma.interval.update({ where: { id: sprintId }, data: { parentId: pi.id } });
      const d = await draft(projectId, tree(sprintId), pi.id);
      expect((await refusal(saveBatch(ctx, d.key, { revision: d.revision, piIntervalId: theirPi.id, rows: tree(sprintId) }))).status).toBe(400);
      await prisma.interval.update({ where: { id: sprintId }, data: { parentId: null } });
      await prisma.interval.delete({ where: { id: pi.id } });
      const now = await getBatch(ctx, d.key);
      expect(now.findings.map((f) => f.code)).toContain("pi_not_found");
      expect((await refusal(commitWith(ctx, d.key, { revision: now.revision, reviewHash: now.reviewHash }))).status).toBe(422);
    });
  });

  describe("review fixes", () => {
    it("tags whose lower case differs between JavaScript and Postgres still commit, with the tag on the item", async () => {
      const { projectId, sprintId } = await freshProject("unicode-tags");
      // JavaScript lowers these differently from Postgres' lower() (final sigma, dotted I).
      const d = await draft(projectId, [{ ...tree(sprintId)[0], tags: ["ΟΔΟΣ", "İstanbul"] }]);
      const out = await commitOf(d);
      const item = await prisma.workItem.findUniqueOrThrow({ where: { id: out.result.e.id } });
      expect(item.tags.sort()).toEqual(["ΟΔΟΣ", "İstanbul"].sort());
      expect(await prisma.workItemLabel.count({ where: { workItemId: item.id } })).toBe(2);
    });

    it("a parent in this project the caller can't read is an error, and the commit is refused", async () => {
      const { projectId, sprintId } = await freshProject("unreadable-parent");
      const parent = await commitOf(await draft(projectId, [tree(sprintId)[0]]));
      const who = w.people[2];
      await prisma.orgMember.updateMany({
        where: { orgId: w.orgId, userId: who },
        data: { abacRules: { rules: [{ effect: "deny", actions: ["ITEM_READ"], conditions: [{ attr: "projectId", op: "eq", value: projectId }] }] } },
      });
      try {
        const whoCtx = (await loadMemberAuthContext(w.orgId, who))!;
        const d = await draft(projectId, [
          { tempId: "x", workItemTypeId: w.types.feature, title: "Under unreadable", parent: { itemId: parent.result.e.id }, intervalId: sprintId },
        ], null, whoCtx);
        expect(d.detail.findings.map((f) => f.code)).toContain("parent_not_found");
        expect(d.detail.refs.parents).toEqual([]);
        expect((await refusal(commitOf(d, whoCtx))).status).toBe(422);
        expect(await itemsIn(projectId)).toBe(1);
      } finally {
        await prisma.orgMember.updateMany({ where: { orgId: w.orgId, userId: who }, data: { abacRules: { rules: [] } } });
      }
    });

    it("without project read access, the draft lists no teams or people", async () => {
      const { projectId, sprintId } = await freshProject("no-project-read");
      await prisma.team.create({ data: { orgId: w.orgId, projectId, name: "Hidden team" } });
      const om = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.orgId, userId: w.people[0] } });
      await prisma.projectMember.create({ data: { projectId, orgMemberId: om.id } });
      const who = w.people[1];
      await prisma.orgMember.updateMany({
        where: { orgId: w.orgId, userId: who },
        data: { abacRules: { rules: [{ effect: "deny", actions: ["PROJECT_READ"], conditions: [{ attr: "projectId", op: "eq", value: projectId }] }] } },
      });
      try {
        // With access, both are listed.
        const mine = await draft(projectId, tree(sprintId));
        expect(mine.detail.refs.projectAccess).toBe(true);
        expect(mine.detail.refs.teams.map((t) => t.name)).toEqual(["Hidden team"]);
        expect(mine.detail.refs.people.length).toBeGreaterThan(0);

        const whoCtx = (await loadMemberAuthContext(w.orgId, who))!;
        const d = await draft(projectId, tree(sprintId), null, whoCtx);
        expect(d.detail.refs.projectAccess).toBe(false);
        expect(d.detail.refs.teams).toEqual([]);
        expect(d.detail.refs.people).toEqual([]);
        expect(JSON.stringify(d.detail)).not.toContain("Hidden team");
      } finally {
        await prisma.orgMember.updateMany({ where: { orgId: w.orgId, userId: who }, data: { abacRules: { rules: [] } } });
      }
    });
  });

  describe("commit: two submits", () => {
    it("a second submit held before its checks while the first commits (with a new tag) gets the first one's result", async () => {
      const { projectId, sprintId } = await freshProject("held-submit");
      const tag = `held-${Math.random().toString(36).slice(2, 8)}`;
      const d = await draft(projectId, tree(sprintId, { tags: [tag] }));
      expect(d.detail.findings.map((f) => f.code)).toContain("new_tag");
      let reached!: () => void;
      const atRefs = new Promise<void>((r) => (reached = r));
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const second = commitOf(d, ctx, {
        beforeRefs: async () => {
          reached();
          await held;
        },
      });
      await atRefs;
      h.observer = undefined;
      const first = await commitOf(d);
      expect(first.alreadyCommitted).toBe(false);
      release();
      // The new tag exists now, so the second's checks no longer match its hash;
      // it reads the batch again and answers with the stored result.
      const out = await second;
      expect(out).toEqual({ ...first, alreadyCommitted: true });
      expect(await itemsIn(projectId)).toBe(3);
    });
  });
}

describe.each<Via>(["service", "route"])("through the %s", (way) => {
  beforeAll(() => {
    via = way;
  });
  afterAll(() => {
    via = "service";
    h.observer = undefined;
  });
  commitSuite();
});

describe("webhooks", () => {
  it("get one created event per item; webhooks have no import filter", async () => {
    const t = await makeBatchWorld({ people: 1, tag: "h" });
    try {
      const tctx = (await loadMemberAuthContext(t.orgId, t.owner))!;
      const hook = await prisma.webhook.create({
        data: { orgId: t.orgId, url: "https://hooks.example/in", events: ["work_item.created"], secret: "unused: deliveries are only queued here, never sent", createdById: t.owner },
      });
      const d = await createBatch(tctx, { orgId: t.orgId, projectId: t.projectId }, { rows: tree(t.sprintId).map((r) => ({
        ...r,
        workItemTypeId: r.tempId === "e" ? t.types.epic : r.tempId === "f" ? t.types.feature : t.types.story,
        assigneeIds: [],
      })) }, "WIZARD");
      const r = await getBatch(tctx, { orgId: t.orgId, projectId: t.projectId, batchId: d.id });
      await commitBatch(tctx, { orgId: t.orgId, projectId: t.projectId, batchId: d.id }, { revision: r.revision, reviewHash: r.reviewHash });
      while ((await processOutboxBatch(prisma, { orgId: t.orgId, rules: async () => 0 })).events > 0) { /* drain */ }
      expect(await prisma.webhookDelivery.count({ where: { webhookId: hook.id } })).toBe(3);
    } finally {
      await t.cleanup();
    }
  });
});

describe("createWorkItemRows", () => {
  it("refuses a row pointing at another project's sprint, and writes none of the rows", async () => {
    const { projectId, sprintId } = await freshProject("many-writer");
    const other = await freshProject("many-writer-other");
    const status = await prisma.workflowStatus.findFirstOrThrow({ where: { projectId }, select: { key: true } });
    const row = (n: number, intervalId: string) => ({
      orgId: w.orgId, projectId, workItemTypeId: w.types.epic, title: `Row ${n}`, description: "", columnKey: status.key,
      priority: "MEDIUM", ticketNumber: 100 + n, sortOrder: n, intervalId, createdById: w.owner,
    }) satisfies NewWorkItemRow;
    const e = await refusal(
      prisma.$transaction((tx) => createWorkItemRows(tx, [row(1, sprintId), row(2, other.sprintId)], { actorId: w.owner, source: "IMPORT" })),
    );
    expect(e.status).toBe(400);
    expect(await itemsIn(projectId)).toBe(0);
    const ok = await prisma.$transaction((tx) => createWorkItemRows(tx, [row(1, sprintId), row(2, sprintId)], { actorId: w.owner, source: "IMPORT" }));
    expect(ok).toHaveLength(2);
    expect(await prisma.domainEvent.count({ where: { subjectId: { in: ok }, type: "work_item.created", source: "IMPORT" } })).toBe(2);
  });
});

/**
 * The tags events of one commit are written in plan order since USMCPO-86;
 * before, in the order of an unordered read, so they were compared as a set.
 */
const TAG_EVENTS_IN_PLAN_ORDER = true;

describe("commit: exact events, assignees and activities", () => {
  it("every event in order (created in plan order, then the tags events), each assignee and activity row exactly", async () => {
    const { projectId, sprintId } = await freshProject("exact-rows");
    const [u0, u1] = w.people;
    const tagC = `cc-${Math.random().toString(36).slice(2, 8)}`;
    const tagP = `pp-${Math.random().toString(36).slice(2, 8)}`;
    // Drafted child first, so plan order (parents first) differs from draft order.
    const rows: BatchRowDraft[] = [
      { tempId: "C", workItemTypeId: w.types.feature, title: "Child", parent: { tempId: "P" }, intervalId: sprintId, tags: [tagC, "Shared"], assigneeIds: [u0, u1] },
      { tempId: "P", workItemTypeId: w.types.epic, title: "Parent", tags: [tagP], assigneeIds: [u0] },
      { tempId: "S", workItemTypeId: w.types.epic, title: "Sibling" },
    ];
    const plan = depthOrder(rows.map((r) => ({ ...r, parent: r.parent ?? null }))).map((r) => r.tempId);
    expect(plan).toEqual(["P", "S", "C"]);
    const d = await draft(projectId, rows);
    const out = await commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash });
    const id = (t: string) => out.result[t].id;
    const items = new Map((await prisma.workItem.findMany({ where: { projectId } })).map((i) => [i.id, i]));
    expect(items.size).toBe(3);

    const events = await prisma.domainEvent.findMany({
      where: { correlationId: batchCorrelationId(d.key.batchId) },
      orderBy: { id: "asc" },
    });
    const shape = (e: (typeof events)[number]) => ({ type: e.type, subjectId: e.subjectId, orgId: e.orgId, projectId: e.projectId, payload: e.payload });
    const createdEvent = (t: string) => {
      const i = items.get(id(t))!;
      return {
        type: "work_item.created", subjectId: i.id, orgId: w.orgId, projectId,
        payload: { ticketNumber: i.ticketNumber, columnKey: i.columnKey, workItemTypeId: i.workItemTypeId, parentId: i.parentId },
      };
    };
    const tagsEvent = (t: string) => ({
      type: "work_item.updated", subjectId: id(t), orgId: w.orgId, projectId, payload: { changes: { tags: { from: null, to: null } } },
    });
    expect(events).toHaveLength(5);
    expect(events.slice(0, 3).map(shape)).toEqual(plan.map(createdEvent));
    const tagged = plan.filter((t) => t !== "S").map(tagsEvent);
    if (TAG_EVENTS_IN_PLAN_ORDER) expect(events.slice(3).map(shape)).toEqual(tagged);
    else expect(events.slice(3).map(shape)).toEqual(expect.arrayContaining(tagged));
    for (const e of events) {
      expect({ actorId: e.actorId, source: e.source, depth: e.depth, causedByRuleId: e.causedByRuleId }).toEqual({
        actorId: w.owner, source: "IMPORT", depth: 0, causedByRuleId: null,
      });
    }

    const assignees = await prisma.workItemAssignee.findMany({ where: { workItemId: { in: [...items.keys()] } } });
    const tuples = assignees.map((a) => [a.workItemId, a.userId, a.sortOrder]);
    expect(tuples).toHaveLength(3);
    expect(tuples).toEqual(expect.arrayContaining([[id("C"), u0, 0], [id("C"), u1, 1], [id("P"), u0, 0]]));

    const activities = await prisma.activity.findMany({ where: { workItemId: { in: [...items.keys()] } } });
    expect(activities).toHaveLength(3);
    expect(activities.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => k !== "id" && k !== "createdAt")))).toEqual(
      expect.arrayContaining(plan.map((t) => ({
        orgId: w.orgId, workItemId: id(t), userId: w.owner, action: "created",
        field: null, oldValue: null, newValue: null, subjectType: null, subjectId: null,
      }))),
    );
    expect(new Set(activities.map((a) => a.workItemId)).size).toBe(3);
  });
});

/** A failure Prisma reports for a deadlock or one for a foreign key. */
const prismaError = (code: "P2034" | "P2003") =>
  new Prisma.PrismaClientKnownRequestError(`test ${code}`, { code, clientVersion: Prisma.prismaVersion.client });

describe("commit: a failure late in the commit rolls everything back", () => {
  /** Rows the org holds that a rolled-back batch could leave behind, counted. */
  const orgCounts = async () => ({
    activities: await prisma.activity.count({ where: { orgId: w.orgId } }),
    labelRows: await prisma.workItemLabel.count({ where: { orgId: w.orgId } }),
    assignees: await prisma.workItemAssignee.count({ where: { userId: { in: w.people } } }),
  });

  async function nothingSurvived(projectId: string, batchId: string, tags: string[], before: Awaited<ReturnType<typeof orgCounts>>) {
    expect(await itemsIn(projectId)).toBe(0);
    expect(await orgCounts()).toEqual(before);
    expect(await prisma.domainEvent.count({ where: { correlationId: batchCorrelationId(batchId) } })).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { OR: [{ metadata: { path: ["batchId"], equals: batchId } }, { entity: "work_item_batch", entityId: batchId }] },
      }),
    ).toBe(0);
    expect(await prisma.label.count({ where: { orgId: w.orgId, name: { in: tags } } })).toBe(0);
    const batch = await prisma.workItemBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(batch.status).toBe("DRAFT");
    expect(batch.result).toBeNull();
    // The ticket numbers rolled back too: the next create gets 1.
    expect(await prisma.$transaction((tx) => allocateTicketNumbers(tx, { orgId: w.orgId, projectId }, 1))).toBe(1);
  }

  const lateRows = (sprintId: string, tags: string[]) =>
    tree(sprintId, { tags }).map((r, i) => ({ ...r, assigneeIds: i === 2 ? [w.people[0], w.people[1]] : [w.people[0]] }));

  it("the audit hook throws (before the audit insert): the exact error comes out, nothing is left", async () => {
    const { projectId, sprintId } = await freshProject("late-hook");
    const tags = [`late-a-${Math.random().toString(36).slice(2, 8)}`];
    const d = await draft(projectId, lateRows(sprintId, tags));
    const before = await orgCounts();
    const sentinel = new Error("sentinel: audit hook");
    let calls = 0;
    const e = await refusal(commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, {
      onAuditStart: () => {
        calls++;
        throw sentinel;
      },
    }));
    expect(e).toBe(sentinel);
    expect(calls).toBe(1);
    await nothingSurvived(projectId, d.key.batchId, tags, before);
  });

  it("the audit insert went through, then a failure: the exact error comes out, nothing is left", async () => {
    const { projectId, sprintId } = await freshProject("late-audit");
    const tags = [`late-b-${Math.random().toString(36).slice(2, 8)}`];
    const d = await draft(projectId, lateRows(sprintId, tags));
    const before = await orgCounts();
    const sentinel = new Error("sentinel: after audit");
    h.auditThrows = sentinel;
    h.auditReturned = 0;
    try {
      const e = await refusal(commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }));
      expect(e).toBe(sentinel);
      expect(h.auditReturned).toBe(1);
    } finally {
      h.auditThrows = null;
    }
    await nothingSurvived(projectId, d.key.batchId, tags, before);
  });
});

describe("commit: a deadlock is retried once", () => {
  async function oneSetOf(projectId: string, batchId: string, out: Outcome) {
    const ids = Object.values(out.result).map((r) => r.id);
    expect(ids).toHaveLength(3);
    expect(await itemsIn(projectId)).toBe(3);
    expect(await prisma.activity.count({ where: { workItemId: { in: ids } } })).toBe(3);
    // 3 created, and a tags event for each of the 2 tagged items (tree()).
    expect(await prisma.domainEvent.count({ where: { correlationId: batchCorrelationId(batchId) } })).toBe(5);
    expect(
      await prisma.auditLog.count({
        where: { OR: [{ metadata: { path: ["batchId"], equals: batchId } }, { entity: "work_item_batch", entityId: batchId }] },
      }),
    ).toBe(4);
  }

  it("a deadlock on the first attempt: the second commits one set", async () => {
    const { projectId, sprintId } = await freshProject("retry-once");
    const d = await draft(projectId, tree(sprintId));
    let calls = 0;
    const out = await commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, {
      onAuditStart: () => {
        if (++calls === 1) throw prismaError("P2034");
      },
    });
    expect(calls).toBe(2);
    expect(out.alreadyCommitted).toBe(false);
    await oneSetOf(projectId, d.key.batchId, out);
  });

  it("a deadlock on both attempts: P2034 after exactly two, and the route answers 409", async () => {
    const { projectId, sprintId } = await freshProject("retry-twice");
    const d = await draft(projectId, tree(sprintId));
    let calls = 0;
    const always = { onAuditStart: () => { calls++; throw prismaError("P2034"); } };
    const e = await refusal(commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, always));
    expect((e as unknown as Prisma.PrismaClientKnownRequestError).code).toBe("P2034");
    expect(calls).toBe(2);
    expect(await itemsIn(projectId)).toBe(0);

    calls = 0;
    h.ctx = ctx;
    h.observer = always;
    try {
      const res = await commitRoute(commitRequest({ revision: d.revision, reviewHash: d.reviewHash }), { params: Promise.resolve(d.key) });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("conflict");
    } finally {
      h.observer = undefined;
    }
    expect(calls).toBe(2);
    expect(await itemsIn(projectId)).toBe(0);
  });

  it("any other error is not retried", async () => {
    const { projectId, sprintId } = await freshProject("no-retry");
    const d = await draft(projectId, tree(sprintId));
    let calls = 0;
    const e = await refusal(commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, {
      onAuditStart: () => { calls++; throw prismaError("P2003"); },
    }));
    expect((e as unknown as Prisma.PrismaClientKnownRequestError).code).toBe("P2003");
    expect(calls).toBe(1);
    expect(await itemsIn(projectId)).toBe(0);
  });

  // The error Prisma 7 with the pg adapter gives for a raw statement that
  // deadlocks, unwrapped (captured against Postgres 16): no meta.code.
  const rawDeadlock = () =>
    new Prisma.PrismaClientKnownRequestError("Raw query failed.", {
      code: "P2010",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        driverAdapterError: {
          name: "DriverAdapterError",
          cause: { originalCode: "40P01", originalMessage: "deadlock detected", kind: "TransactionWriteConflict" },
        },
      },
    });

  it("a raw (unwrapped) deadlock on the first attempt is retried: the second commits one set", async () => {
    const { projectId, sprintId } = await freshProject("retry-raw");
    const d = await draft(projectId, tree(sprintId));
    let calls = 0;
    const out = await commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, {
      onTicketLock: () => {
        if (++calls === 1) throw rawDeadlock();
      },
    });
    expect(calls).toBe(2);
    expect(out.alreadyCommitted).toBe(false);
    await oneSetOf(projectId, d.key.batchId, out);
  });

  it("a raw deadlock on both attempts: that P2010 after exactly two, and the route answers 409", async () => {
    const { projectId, sprintId } = await freshProject("retry-raw-twice");
    const d = await draft(projectId, tree(sprintId));
    let calls = 0;
    const always = { onTicketLock: () => { calls++; throw rawDeadlock(); } };
    const e = await refusal(commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, always));
    expect((e as unknown as Prisma.PrismaClientKnownRequestError).code).toBe("P2010");
    expect(calls).toBe(2);

    calls = 0;
    h.ctx = ctx;
    h.observer = always;
    try {
      const res = await commitRoute(commitRequest({ revision: d.revision, reviewHash: d.reviewHash }), { params: Promise.resolve(d.key) });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("conflict");
    } finally {
      h.observer = undefined;
    }
    expect(calls).toBe(2);
    expect(await itemsIn(projectId)).toBe(0);
  });

  /**
   * A real deadlock on the batch's label insert. Two new tags, `dl-a-*` and
   * `dl-b-*` (fresh each call: this file's org keeps what a test commits). The
   * holder inserts dl-b; the batch inserts dl-a, then waits on dl-b; the
   * holder then inserts dl-a, which waits on the batch: Postgres aborts the
   * batch (see lock-cycle.ts).
   */
  function labelDeadlock<T>(names: [string, string], finish: "commit" | "rollback", start: (holderEnd: Promise<HolderEnd>) => Promise<T>) {
    const insert = (tx: Prisma.TransactionClient, name: string) =>
      tx.$executeRaw`INSERT INTO labels (org_id, name) VALUES (${w.orgId}::uuid, ${name})`;
    return withLockCycle({ hold: (tx) => insert(tx, names[1]), then: (tx) => insert(tx, names[0]), finish, start });
  }

  const newTagNames = (): [string, string] => {
    const rand = Math.random().toString(36).slice(2, 8);
    return [`dl-a-${rand}`, `dl-b-${rand}`];
  };

  /** tree() with only the tags changed: e gets both new tags, s the second, f none. */
  const taggedTree = (sprintId: string, [a, b]: [string, string]) =>
    tree(sprintId).map((r) => (r.tempId === "e" ? { ...r, tags: [a, b] } : r.tempId === "s" ? { ...r, tags: [b] } : r));

  it("a real label deadlock, the other side rolls back: retried once, one set committed", async () => {
    const { projectId, sprintId } = await freshProject("retry-real");
    let ticketLocks = 0;
    let refs = 0;
    const names = newTagNames();
    const d = await draft(projectId, taggedTree(sprintId, names));
    const { result, holderEnd } = await labelDeadlock(names, "rollback", (holderEnd) =>
      commitBatch(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash }, {
        onTicketLock: () => void ticketLocks++,
        beforeRefs: async () => {
          if (++refs === 2) await holderEnd;
        },
      }),
    );
    expect(holderEnd).toBe("rolledBack");
    if (result.status === "rejected") throw result.reason;
    const out = result.value;
    expect(out.alreadyCommitted).toBe(false);
    expect(ticketLocks).toBe(2);
    await oneSetOf(projectId, d.key.batchId, out);
    for (const name of names) expect(await prisma.label.count({ where: { orgId: w.orgId, name } })).toBe(1);
    const e = await prisma.workItem.findUniqueOrThrow({ where: { id: out.result.e.id }, include: { labels: { include: { label: true } } } });
    const s = await prisma.workItem.findUniqueOrThrow({ where: { id: out.result.s.id }, include: { labels: { include: { label: true } } } });
    expect(e.labels.map((l) => l.label.name).sort()).toEqual(names);
    expect([...e.tags].sort()).toEqual(names);
    expect(s.labels.map((l) => l.label.name)).toEqual([names[1]]);
    expect(s.tags).toEqual([names[1]]);
  }, 20_000);

  it("a real label deadlock, the other side commits the tags: the route answers 409 'review again', nothing written", async () => {
    const { projectId, sprintId } = await freshProject("retry-real-route");
    let ticketLocks = 0;
    let refs = 0;
    const names = newTagNames();
    const before = new Date();
    const d = await draft(projectId, taggedTree(sprintId, names));
    const { result, holderEnd } = await labelDeadlock(names, "commit", async (holderEnd) => {
      h.ctx = ctx;
      h.observer = {
        onTicketLock: () => void ticketLocks++,
        beforeRefs: async () => {
          if (++refs === 2) await holderEnd;
        },
      };
      try {
        const res = await commitRoute(commitRequest({ revision: d.revision, reviewHash: d.reviewHash }), { params: Promise.resolve(d.key) });
        return { status: res.status, body: await res.json() };
      } finally {
        h.observer = undefined;
      }
    });
    expect(holderEnd).toBe("committed");
    if (result.status === "rejected") throw result.reason;
    expect(result.value.status).toBe(409);
    expect(result.value.body).toMatchObject({ code: "conflict", detail: "Something changed. Review again." });
    expect(refs).toBe(2);
    expect(ticketLocks).toBe(1);
    expect(await itemsIn(projectId)).toBe(0);
    const batch = await prisma.workItemBatch.findUniqueOrThrow({ where: { id: d.key.batchId } });
    expect(batch.status).toBe("DRAFT");
    expect(batch.result).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: {
          createdAt: { gte: before },
          OR: [{ metadata: { path: ["batchId"], equals: d.key.batchId } }, { entity: "work_item_batch", entityId: d.key.batchId }],
        },
      }),
    ).toBe(0);
  }, 20_000);
});

describe("commit route only", () => {
  const ask = (who: unknown, key: Key, body: unknown, init?: { contentLength?: string | null }) => {
    h.ctx = who;
    const text = JSON.stringify(body);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (init?.contentLength !== null) headers["content-length"] = init?.contentLength ?? String(Buffer.byteLength(text));
    return commitRoute(new NextRequest("http://localhost/commit", { method: "POST", body: text, headers }), { params: Promise.resolve(key) });
  };

  it("an API key of any scope is refused, and nothing is created", async () => {
    const { projectId, sprintId } = await freshProject("route-key");
    const d = await draft(projectId, tree(sprintId));
    const res = await ask({ ...ctx, isApiKey: true, scopes: ["items:write", "read", "admin"] }, d.key, { revision: d.revision, reviewHash: d.reviewHash });
    expect(res.status).toBe(403);
    expect(await itemsIn(projectId)).toBe(0);
  });

  it("a body over 2 MB, or with no stated size, is refused before it is read", async () => {
    const { projectId, sprintId } = await freshProject("route-size");
    const d = await draft(projectId, tree(sprintId));
    const sent = { revision: d.revision, reviewHash: d.reviewHash };
    expect((await ask(ctx, d.key, sent, { contentLength: String(2 * 1024 * 1024 + 1) })).status).toBe(400);
    expect((await ask(ctx, d.key, sent, { contentLength: null })).status).toBe(400);
    expect(await itemsIn(projectId)).toBe(0);
  });

  it("a 422 carries the findings in the problem's issues; a 409 is a conflict", async () => {
    const { projectId, sprintId } = await freshProject("route-shapes");
    const other = await freshProject("route-shapes-other");
    const bad = tree(sprintId);
    bad[0] = { ...bad[0], intervalId: other.sprintId };
    const d = await draft(projectId, bad);
    const res = await ask(ctx, d.key, { revision: d.revision, reviewHash: d.reviewHash });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.issues.map((f: { code: string }) => f.code)).toContain("interval_not_found");
    const stale = await ask(ctx, d.key, { revision: d.revision + 5, reviewHash: d.reviewHash });
    expect(stale.status).toBe(409);
    expect((await stale.json()).code).toBe("conflict");
  });

  it("over 10 commits a minute: a 429 in the problem format, with Retry-After", async () => {
    const t = await makeBatchWorld({ people: 0, tag: "crl" });
    h.rateLimited = true;
    try {
      const who = (await loadMemberAuthContext(t.orgId, t.owner))!;
      const key = { orgId: t.orgId, projectId: t.projectId, batchId: "00000000-0000-4000-8000-000000000000" };
      let limited: Response | null = null;
      for (let i = 0; i < 15 && !limited; i++) {
        const r = await ask(who, key, { revision: 0, reviewHash: "x" });
        if (r.status === 429) limited = r;
        else expect(r.status).toBe(404);
      }
      expect(limited).not.toBeNull();
      expect(limited!.headers.get("content-type")).toContain("application/problem+json");
      expect(limited!.headers.get("retry-after")).toMatch(/^\d+$/);
      expect(await limited!.json()).toMatchObject({ status: 429, code: "rate_limited" });
    } finally {
      h.rateLimited = false;
      await t.cleanup();
    }
  });
});
