// @vitest-environment node
//
// A plan of many work items, committed at once, counts as ONE run toward each
// rule's five-minute budget: a big plan never throttles or switches off a rule
// that opted in to it. Everything else about the guards is as before: the
// loop guard, the org's hourly cap, and per-run counting for a CSV import.
// Driven through the commit service and the outbox worker, as in production.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { prisma } from "@/lib/db/client";
import { maskToDb, Permission } from "@/lib/rbac/permissions";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import type { AuthContext } from "@/lib/rbac/check";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { createWorkItemRow } from "@/lib/work-items/write.server";
import { makeBatchWorld, type BatchWorld } from "@/lib/work-items/batch/__tests__/world";
import { processOutboxBatch } from "./outbox.server";
import { runRulesForEvents, rulesRecentRuns, RULE_RUNS_PER_5_MIN, ORG_RUNS_PER_HOUR, type RuleEvent } from "./engine.server";
import { batchCorrelationId, isBatchCorrelation } from "./batch-marker";
import type { AutomationSpec } from "./spec";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));

import { createBatch, getBatch } from "@/lib/work-items/batch/drafts.server";
import { commitBatch } from "@/lib/work-items/batch/commit.server";

const ALL = Object.values(Permission).reduce((acc, bit) => acc | bit, 0n);
let w: BatchWorld;
let ctx: AuthContext;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 1, tag: "ab" });
  ctx = (await loadMemberAuthContext(w.orgId, w.owner))!;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

beforeEach(async () => {
  await prisma.automationRule.deleteMany({ where: { orgId: w.orgId } });
  await prisma.domainEvent.updateMany({ where: { orgId: w.orgId, processedAt: null }, data: { processedAt: new Date() } });
});

function rule(spec: AutomationSpec | Record<string, unknown>, over: Record<string, unknown> = {}) {
  return prisma.automationRule.create({
    data: {
      orgId: w.orgId, projectId: w.projectId, name: `R ${Math.random().toString(36).slice(2, 6)}`,
      spec: spec as object, actorCap: maskToDb(ALL), ownerId: w.owner, ...over,
    },
  });
}

/** `n` earlier ordinary runs of the rule, inside the five-minute window. */
function pastRuns(ruleId: string, n: number) {
  return prisma.automationRun.createMany({
    data: Array.from({ length: n }, () => ({
      orgId: w.orgId, ruleId, ruleRevision: 1, correlationId: crypto.randomUUID(), depth: 1, status: "SUCCESS" as const, durationMs: 1,
    })),
  });
}

const rows = (n: number, over: Partial<BatchRowDraft> = {}): BatchRowDraft[] =>
  Array.from({ length: n }, (_, i) => ({ tempId: `r${i}`, workItemTypeId: w.types.epic, title: `Planned ${i}`, ...over }));

async function commit(planned: BatchRowDraft[]) {
  const d = await createBatch(ctx, { orgId: w.orgId, projectId: w.projectId }, { piIntervalId: null, rows: planned }, "WIZARD");
  const key = { orgId: w.orgId, projectId: w.projectId, batchId: d.id };
  const r = await getBatch(ctx, key);
  const out = await commitBatch(ctx, key, { revision: r.revision, reviewHash: r.reviewHash });
  return { batchId: d.id, ids: Object.values(out.result).map((x) => x.id) };
}

/** Drain the org's outbox, rules and all, 50 events a poll like the worker. */
async function settle() {
  for (let i = 0; i < 200; i++) if ((await processOutboxBatch(prisma, { orgId: w.orgId })).events === 0) return;
  throw new Error("outbox did not settle");
}

/** The project's next ticket number, as the allocator gives it (the commit takes max + 1 too). */
const nextTicket = async () => ((await prisma.workItem.aggregate({ where: { projectId: w.projectId }, _max: { ticketNumber: true } }))._max.ticketNumber ?? 0) + 1;

const runsOf = (ruleId: string) => prisma.automationRun.findMany({ where: { ruleId }, orderBy: { createdAt: "asc" } });
const enabled = async (ruleId: string) => (await prisma.automationRule.findUniqueOrThrow({ where: { id: ruleId } })).enabled;

const ordinary = (subjectId: string): RuleEvent => ({
  id: BigInt(Math.floor(Math.random() * 1e12)), orgId: w.orgId, projectId: w.projectId, type: "work_item.created", subjectId,
  payload: {}, actorId: w.owner, source: "API", correlationId: crypto.randomUUID(), depth: 0, causedByRuleId: null,
});

const ON_CREATE = { trigger: { on: "item.created" }, actions: [{ kind: "addLabels", labels: ["seen"] }] };
const ON_CREATE_WITH_IMPORTS = { ...ON_CREATE, options: { includeImports: true } };

describe("a committed plan and the rules it fires", () => {
  it("writes its events under the batch's marker, as an import, none as a plugin", async () => {
    const { batchId, ids } = await commit(rows(3, { tags: ["plan"] }));
    const events = await prisma.domainEvent.findMany({ where: { subjectId: { in: ids } } });
    expect(events.length).toBe(6); // created + tags update, each
    expect(new Set(events.map((e) => e.source))).toEqual(new Set(["IMPORT"]));
    expect(new Set(events.map((e) => e.correlationId))).toEqual(new Set([batchCorrelationId(batchId)]));
  });

  it("an on-create rule without includeImports skips the plan; with it, every item gets a run", async () => {
    const off = await rule(ON_CREATE);
    const on = await rule(ON_CREATE_WITH_IMPORTS);
    const { ids } = await commit(rows(4));
    await settle();
    expect(await runsOf(off.id)).toHaveLength(0);
    const runs = (await runsOf(on.id)).filter((r) => r.status !== "SKIPPED_SELF");
    expect(runs.map((r) => r.status)).toEqual(["SUCCESS", "SUCCESS", "SUCCESS", "SUCCESS"]);
    for (const id of ids) expect((await prisma.workItem.findUniqueOrThrow({ where: { id } })).tags).toEqual(["seen"]);
  });

  it("an on-update rule without includeImports does not run; with it, once per tagged item", async () => {
    const spec = { trigger: { on: "item.updated" }, actions: [{ kind: "addLabels", labels: ["touched"] }] };
    const off = await rule(spec);
    const on = await rule({ ...spec, options: { includeImports: true } });
    await commit([...rows(2, { tags: ["plan"] }), { tempId: "plain", workItemTypeId: w.types.epic, title: "No tags" }]);
    await settle();
    expect(await runsOf(off.id)).toHaveLength(0);
    expect((await runsOf(on.id)).filter((r) => r.status !== "SKIPPED_SELF")).toHaveLength(2);
  });
});

describe("the five-minute budget counts a plan as one run", () => {
  it("198 runs, then a 250-item plan over several polls: every item runs, the rule stays on, and the next ordinary event is the 200th and runs", async () => {
    const r = await rule(ON_CREATE_WITH_IMPORTS);
    await pastRuns(r.id, RULE_RUNS_PER_5_MIN - 2);
    const { ids } = await commit(rows(250));
    await settle();
    const runs = await runsOf(r.id);
    expect(runs.filter((x) => x.status === "THROTTLED")).toHaveLength(0);
    expect(runs.filter((x) => x.status === "SUCCESS")).toHaveLength(RULE_RUNS_PER_5_MIN - 2 + 250);
    expect(await enabled(r.id)).toBe(true);

    await runRulesForEvents([ordinary(ids[0])]);
    expect((await runsOf(r.id)).at(-1)!.status).toBe("SUCCESS");
    expect(await enabled(r.id)).toBe(true);
  }, 240_000);

  it("199 runs, then a plan: the plan runs, and the next ordinary event is the 201st, throttled and switched off as before", async () => {
    const r = await rule(ON_CREATE_WITH_IMPORTS);
    await pastRuns(r.id, RULE_RUNS_PER_5_MIN - 1);
    const { ids } = await commit(rows(5));
    await settle();
    expect((await runsOf(r.id)).filter((x) => x.status === "THROTTLED")).toHaveLength(0);
    expect(await enabled(r.id)).toBe(true);

    await runRulesForEvents([ordinary(ids[0])]);
    expect((await runsOf(r.id)).at(-1)!.status).toBe("THROTTLED");
    expect(await enabled(r.id)).toBe(false);
  }, 60_000);

  it("a rule switched off by an ordinary event does not run for a later plan event in the same poll", async () => {
    const { ids } = await commit(rows(2));
    await settle();
    const r = await rule(ON_CREATE_WITH_IMPORTS);
    await pastRuns(r.id, RULE_RUNS_PER_5_MIN);
    const planned: RuleEvent = { ...ordinary(ids[1]), source: "IMPORT", correlationId: batchCorrelationId(crypto.randomUUID()) };
    await runRulesForEvents([ordinary(ids[0]), planned]);
    expect(await enabled(r.id)).toBe(false);
    // The 200 past runs and the ordinary event's THROTTLED run: no run for the plan event.
    const runs = await runsOf(r.id);
    expect(runs).toHaveLength(RULE_RUNS_PER_5_MIN + 1);
    expect(runs.filter((x) => x.status === "THROTTLED")).toHaveLength(1);
    expect((await prisma.workItem.findUniqueOrThrow({ where: { id: ids[1] } })).tags).not.toContain("seen");
  }, 60_000);

  it("a plan still counts toward the org's hourly cap: over it, the plan's runs are throttled and the rule stays on", async () => {
    const filler = await rule(ON_CREATE, { enabled: false });
    await prisma.automationRun.createMany({
      data: Array.from({ length: ORG_RUNS_PER_HOUR }, () => ({
        orgId: w.orgId, ruleId: filler.id, ruleRevision: 1, correlationId: crypto.randomUUID(), depth: 1, status: "SUCCESS" as const, durationMs: 1,
      })),
    });
    const r = await rule(ON_CREATE_WITH_IMPORTS);
    const { ids } = await commit(rows(2));
    await settle();
    const runs = (await runsOf(r.id)).filter((x) => x.status !== "SKIPPED_SELF");
    expect(runs.map((x) => x.status)).toEqual(["THROTTLED", "THROTTLED"]);
    expect(await enabled(r.id)).toBe(true);
    for (const id of ids) expect((await prisma.workItem.findUniqueOrThrow({ where: { id } })).tags).not.toContain("seen");
  }, 60_000);

  it("a rule that edits the plan's items (its own SKIPPED_SELF runs), a chained rule, and a chained parent-scope rule that edits an existing parent, count with the plan", async () => {
    const parent = (await createWorkItemRow(
      prisma,
      { data: { orgId: w.orgId, projectId: w.projectId, workItemTypeId: w.types.epic, createdById: w.owner, title: "Existing", description: "", columnKey: (await prisma.workflowStatus.findFirstOrThrow({ where: { projectId: w.projectId }, orderBy: { sortOrder: "asc" } })).key, ticketNumber: await nextTicket() }, select: { id: true } },
      { actorId: w.owner, source: "API" },
    )).id;
    await settle();
    await rule(ON_CREATE_WITH_IMPORTS);
    const chained = await rule({ trigger: { on: "item.updated" }, actions: [{ kind: "addLabels", labels: ["chained"] }] }, { allowChain: true });
    const toParent = await rule({ trigger: { on: "item.updated" }, scope: "parent", actions: [{ kind: "addLabels", labels: ["child-moved"] }] }, { allowChain: true });
    // Fires on the plan's tags update, then on its own label change: SKIPPED_SELF.
    const selfEdit = await rule({ trigger: { on: "item.updated" }, options: { includeImports: true }, actions: [{ kind: "addLabels", labels: ["self"] }] });
    for (const r of [chained, toParent, selfEdit]) await pastRuns(r.id, RULE_RUNS_PER_5_MIN - 1);

    const { batchId } = await commit(rows(5, { workItemTypeId: w.types.feature, parent: { itemId: parent }, intervalId: w.sprintId, tags: ["plan"] }));
    await settle();
    expect((await runsOf(selfEdit.id)).filter((x) => x.status === "SKIPPED_SELF" && isBatchCorrelation(x.correlationId)).length).toBeGreaterThan(0);
    for (const r of [chained, toParent, selfEdit]) {
      const mine = (await runsOf(r.id)).filter((x) => isBatchCorrelation(x.correlationId));
      expect(mine.length).toBeGreaterThan(1);
      expect(new Set(mine.map((x) => x.correlationId))).toEqual(new Set([batchCorrelationId(batchId)]));
      expect(mine.filter((x) => x.status === "THROTTLED")).toHaveLength(0);
      expect(await enabled(r.id)).toBe(true);
    }
    expect((await prisma.workItem.findUniqueOrThrow({ where: { id: parent } })).tags).toContain("child-moved");
  }, 120_000);

  it("deleting the plan between two polls changes nothing: the rest still count as the plan", async () => {
    const r = await rule(ON_CREATE_WITH_IMPORTS);
    await pastRuns(r.id, RULE_RUNS_PER_5_MIN - 1);
    const { batchId } = await commit(rows(80));
    await processOutboxBatch(prisma, { orgId: w.orgId });
    await prisma.workItemBatch.delete({ where: { id: batchId } });
    await settle();
    const runs = await runsOf(r.id);
    expect(runs.filter((x) => x.status === "SUCCESS")).toHaveLength(RULE_RUNS_PER_5_MIN - 1 + 80);
    expect(runs.filter((x) => x.status === "THROTTLED")).toHaveLength(0);
    expect(await enabled(r.id)).toBe(true);
  }, 120_000);

  it("a CSV import still counts per run", async () => {
    const r = await rule(ON_CREATE_WITH_IMPORTS);
    await pastRuns(r.id, RULE_RUNS_PER_5_MIN - 1);
    const status = (await prisma.workflowStatus.findFirstOrThrow({ where: { projectId: w.projectId }, orderBy: { sortOrder: "asc" } })).key;
    for (let i = 0; i < 2; i++) {
      await createWorkItemRow(
        prisma,
        { data: { orgId: w.orgId, projectId: w.projectId, workItemTypeId: w.types.epic, createdById: w.owner, title: `csv ${i}`, description: "", columnKey: status, ticketNumber: await nextTicket() }, select: { id: true } },
        { actorId: null, source: "IMPORT" },
      );
    }
    await settle();
    expect((await runsOf(r.id)).filter((x) => x.status === "THROTTLED")).toHaveLength(1);
    expect(await enabled(r.id)).toBe(false);
  }, 60_000);

  it("counts in SQL as isBatchCorrelation tells, for version 4 ids and two version 8 ids", async () => {
    const r = await rule(ON_CREATE);
    const v4 = crypto.randomUUID();
    const v8 = batchCorrelationId(crypto.randomUUID());
    const otherV8 = batchCorrelationId(crypto.randomUUID());
    expect([isBatchCorrelation(v4), isBatchCorrelation(v8)]).toEqual([false, true]);
    const row = (correlationId: string) => ({ orgId: w.orgId, ruleId: r.id, ruleRevision: 1, correlationId, depth: 1, status: "SUCCESS" as const, durationMs: 1 });
    await prisma.automationRun.createMany({ data: [row(v4), row(v4), row(v8), row(v8), row(v8), row(otherV8), row(otherV8)] });
    // Two ordinary runs, each counted, plus two batches.
    expect(await rulesRecentRuns(r.id, new Date(Date.now() - 60_000))).toBe(4);
  });
});
