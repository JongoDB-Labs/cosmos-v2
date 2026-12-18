// @vitest-environment node
//
// The lock budget of a batch commit, on the worst mix a batch may hold.
//
// A commit holds the project's ticket lock from the allocation to the end of
// its transaction, and every other create in the project waits on it with
// Prisma's default 5 s timeout. The budget is under 2 s for a full batch: 250
// rows, every row a different set of 20 tags (case variants included), 10
// assignees each, three levels of parents. Meanwhile another org keeps writing
// audit rows: the audit chain's lock is instance-wide, so those writes may
// wait for the batch's audit insert, but not for the whole commit. And a
// single create through the real route, started once the batch holds the
// ticket lock, waits for it within its own 5 s and gets the next number.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { logAudit } from "@/lib/audit";
import { makeBatchWorld, type BatchWorld } from "./__tests__/world";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { NextRequest } from "next/server";
import { POST as createItem } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/route";

import { createBatch, getBatch } from "./drafts.server";
import { commitBatch } from "./commit.server";

let w: BatchWorld;
let otherOrg = "";

beforeAll(async () => {
  w = await makeBatchWorld({ people: 10, tag: "t" });
  otherOrg = (await prisma.organization.create({ data: { name: "audit neighbour", slug: `an-${Math.random().toString(36).slice(2, 8)}` } })).id;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
  await prisma.organization.deleteMany({ where: { id: otherOrg } }).catch(() => undefined);
});

/** 10 Epics, 4 Features each, 5 Stories under most Features: 250 rows. */
function worstRows(): BatchRowDraft[] {
  const rows: BatchRowDraft[] = [];
  const tagsFor = (i: number) =>
    Array.from({ length: 20 }, (_, j) => {
      const n = (i * 7 + j * 17) % 400;
      return (i + j) % 3 === 0 ? `Tag-${n}` : `tag-${n}`;
    });
  const base = (i: number, typeId: string, parent: BatchRowDraft["parent"]): BatchRowDraft => ({
    tempId: `r${i}`,
    workItemTypeId: typeId,
    title: `Planned item ${i}`,
    description: "Worst-case row for the lock budget.",
    parent,
    teamId: w.teamId,
    assigneeIds: [...w.people],
    tags: tagsFor(i),
    intervalId: w.sprintId,
    startDate: w.sprintStart,
    dueDate: w.sprintEnd,
    storyPoints: 3,
    estimateHours: 6,
    priority: "HIGH",
  });
  let i = 0;
  for (let e = 0; e < 10; e++) {
    const epic = base(i++, w.types.epic, null);
    rows.push(epic);
    for (let f = 0; f < 4; f++) {
      const feature = base(i++, w.types.feature, { tempId: epic.tempId });
      rows.push(feature);
      for (let s = 0; s < 5 && rows.length < 250; s++) rows.push(base(i++, w.types.story, { tempId: feature.tempId }));
    }
  }
  while (rows.length < 250) rows.push(base(i++, w.types.epic, null));
  return rows;
}

describe("batch commit lock budget", () => {
  it("holds the ticket lock under 2 s for 250 worst-mix rows; a neighbour's audit write waits only for the audit step; a single create meanwhile succeeds", async () => {
    const ctx = (await loadMemberAuthContext(w.orgId, w.owner))!;
    const rows = worstRows();
    expect(rows).toHaveLength(250);
    const key = { orgId: w.orgId, projectId: w.projectId };
    const draft = await createBatch(ctx, key, { piIntervalId: w.piId, rows }, "WIZARD");
    const reviewed = await getBatch(ctx, { ...key, batchId: draft.id });
    expect(reviewed.findings.filter((f) => f.level === "error")).toEqual([]);

    // A neighbour writing audit rows the whole time.
    let stop = false;
    const auditWaits: { start: number; ms: number }[] = [];
    const neighbour = (async () => {
      while (!stop) {
        const start = performance.now();
        await logAudit({ orgId: otherOrg, action: "neighbour.ping", entity: "test" });
        auditWaits.push({ start, ms: performance.now() - start });
      }
    })();

    h.ctx = ctx;
    let single: Promise<Response> | null = null;
    const startSingle = () => {
      const body = JSON.stringify({ title: "Single create meanwhile", workItemTypeId: w.types.epic, columnKey: "backlog" });
      single = createItem(
        new NextRequest("http://localhost/x", { method: "POST", body, headers: { "content-type": "application/json" } }),
        { params: Promise.resolve({ orgId: w.orgId, projectId: w.projectId }) },
      );
    };

    let lockAt = 0, auditAt = 0;
    const t0 = performance.now();
    const out = await commitBatch(
      ctx,
      { ...key, batchId: draft.id },
      { revision: reviewed.revision, reviewHash: reviewed.reviewHash },
      {
        onTicketLock: () => {
          lockAt = performance.now();
          startSingle();
        },
        onAuditStart: () => (auditAt = performance.now()),
      },
    );
    const end = performance.now();
    stop = true;
    await neighbour;
    const singleAnswer = await single!;

    const lockHeld = end - lockAt;
    const auditStep = end - auditAt;
    const maxAuditWait = Math.max(...auditWaits.map((a) => a.ms));
    const window = auditAt - lockAt;
    const inWindow = auditWaits.filter((a) => a.start >= lockAt && a.start + a.ms < auditAt);
    const lastStart = Math.max(...auditWaits.filter((a) => a.start < auditAt).map((a) => a.start));
    console.log(
      `[batch timing] rows=250 total=${Math.round(end - t0)}ms ticketLockHeld=${Math.round(lockHeld)}ms ` +
        `auditStep=${Math.round(auditStep)}ms neighbourAuditWrites=${auditWaits.length} neighbourMaxWait=${Math.round(maxAuditWait)}ms ` +
        `window=${Math.round(window)}ms inWindow=${inWindow.length} lastStartMinusLock=${Math.round(lastStart - lockAt)}ms`,
    );

    expect(out.alreadyCommitted).toBe(false);
    expect(Object.keys(out.result)).toHaveLength(250);
    expect(singleAnswer.status).toBe(201);
    const numbers = (await prisma.workItem.findMany({ where: { projectId: w.projectId }, select: { ticketNumber: true } })).map((i) => i.ticketNumber);
    expect(numbers).toHaveLength(251);
    expect(new Set(numbers).size).toBe(251);
    expect((await singleAnswer.json()).ticketNumber).toBe(251);
    expect(lockHeld).toBeLessThan(2_000);
    // The audit lock is instance-wide and other test files write audits in parallel,
    // so a wait margin is noisy. Check the fact instead: neighbour writes keep getting
    // through while the batch holds its ticket lock, until late before its audit step.
    // An audit lock taken in the first half of the window fails this; one taken in
    // the second half is not caught.
    expect(inWindow.length).toBeGreaterThan(0);
    expect(lastStart).toBeGreaterThan(lockAt + window / 2);
  }, 120_000);
});
