// @vitest-environment node
//
// USMCPO-63: a project whose tickets moved (settings.movedTo) takes no new
// tickets. Every create path answers 409 `project_moved` (or the assistant's
// fixed text) for an otherwise valid request, and writes no row. Against a real
// database, through the real routes and services.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { makeBatchWorld, type BatchWorld } from "@/lib/work-items/batch/__tests__/world";
import { PROJECT_MOVED_TEXT } from "@/lib/projects/moved";
import { jsonRequest, makeProject, movedPair, setMarker, ticket } from "./moved-world";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/cache/queries", async (orig) => ({ ...(await orig<object>()), revalidateOrgProjects: vi.fn() }));

import { POST as createRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/route";
import { POST as duplicateRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/duplicate/route";
import { POST as splitRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/[itemId]/split-assignees/route";
import { POST as ticketImportRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/import/route";
import { POST as itemsImportRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/items/import/route";
import { POST as commitRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-item-batches/[batchId]/commit/route";
import { createBatch, getBatch } from "@/lib/work-items/batch/drafts.server";
import { commitBatch } from "@/lib/work-items/batch/commit.server";
import { convertBlockToWorkItem, convertTableToWorkItems } from "@/lib/files/convert";
import { promoteCeremonyAction } from "@/lib/intervals/ceremony.server";

let w: BatchWorld;
let ctx: AuthContext;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "mvc" });
  ctx = (await loadMemberAuthContext(w.orgId, w.owner))!;
  h.ctx = ctx;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

const count = (projectId: string) => prisma.workItem.count({ where: { projectId } });

async function expectMoved(res: Response) {
  expect(res.status).toBe(409);
  const body = await res.json();
  expect(body.code ?? body.type).toMatch(/project_moved/);
  expect(body.detail).toBe(PROJECT_MOVED_TEXT);
  return body;
}

const p = (projectId: string, extra: Record<string, string> = {}) => ({ params: Promise.resolve({ orgId: w.orgId, projectId, ...extra }) });
const pi = (projectId: string, itemId: string) => ({ params: Promise.resolve({ orgId: w.orgId, projectId, itemId }) });

describe("creates in a moved project: 409 project_moved, no row", () => {
  it("create route", async () => {
    const { oldP } = await movedPair(w.orgId);
    await expectMoved(await createRoute(jsonRequest("POST", { title: "A", columnKey: "todo", workItemTypeId: w.types.epic }), p(oldP.id)));
    expect(await count(oldP.id)).toBe(0);
  });

  it("create route with a parent in the new project answers moved, not a parent error", async () => {
    const { oldP, newP } = await movedPair(w.orgId);
    const parent = await ticket(w.orgId, newP.id, 101, w.types.epic, w.owner);
    await expectMoved(
      await createRoute(jsonRequest("POST", { title: "Child", columnKey: "todo", workItemTypeId: w.types.feature, parentId: parent.id }), p(oldP.id)),
    );
    expect(await count(oldP.id)).toBe(0);
  });

  it("duplicate (a ticket left in the marked project)", async () => {
    const { oldP } = await movedPair(w.orgId);
    const t = await ticket(w.orgId, oldP.id, 1, w.types.epic, w.owner);
    await expectMoved(await duplicateRoute(jsonRequest("POST", {}), pi(oldP.id, t.id)));
    expect(await count(oldP.id)).toBe(1);
  });

  it("split assignees (a ticket with two assignees left in the marked project)", async () => {
    const { oldP } = await movedPair(w.orgId);
    const t = await ticket(w.orgId, oldP.id, 1, w.types.epic, w.owner, {
      assigneeId: w.people[0],
    });
    await prisma.workItemAssignee.createMany({
      data: [
        { workItemId: t.id, userId: w.people[0], sortOrder: 0 },
        { workItemId: t.id, userId: w.people[1], sortOrder: 1 },
      ],
    });
    await expectMoved(await splitRoute(jsonRequest("POST"), pi(oldP.id, t.id)));
    expect(await count(oldP.id)).toBe(1);
  });

  it.each(["validate", "commit"] as const)("ticket import, %s mode", async (mode) => {
    const { oldP } = await movedPair(w.orgId);
    const body = {
      mode,
      mapping: { Title: "title" },
      valueMaps: {},
      rows: [{ Title: "Imported one" }, { Title: "Imported two" }],
      defaults: { columnKey: "todo", workItemTypeId: w.types.epic, priority: "MEDIUM" },
    };
    await expectMoved(await ticketImportRoute(jsonRequest("POST", body), p(oldP.id)));
    expect(await count(oldP.id)).toBe(0);
    expect(await prisma.interval.count({ where: { projectId: oldP.id } })).toBe(0);
  });

  it("items import: refused before the milestone that comes first is created", async () => {
    const { oldP } = await movedPair(w.orgId);
    const body = { mode: "create", items: [{ type: "MILESTONE", title: "Beta" }, { type: "ISSUE", title: "Wire it" }] };
    await expectMoved(await itemsImportRoute(jsonRequest("POST", body), p(oldP.id)));
    expect(await count(oldP.id)).toBe(0);
    expect(await prisma.milestone.count({ where: { projectId: oldP.id } })).toBe(0);
  });

  describe("Plan items commit: a valid reviewed draft, then the marker", () => {
    async function reviewedDraftThenMarker() {
      const oldP = await makeProject(w.orgId, "Acme old", "ACME");
      const newP = await makeProject(w.orgId, "New home", "NEW");
      const d = await createBatch(ctx, { orgId: w.orgId, projectId: oldP.id }, {
        piIntervalId: null,
        rows: [{ tempId: "e", workItemTypeId: w.types.epic, title: "Epic one" }],
      }, "WIZARD");
      const r = await getBatch(ctx, { orgId: w.orgId, projectId: oldP.id, batchId: d.id });
      await setMarker(oldP.id, { projectId: newP.id, offset: 0, maxNumber: 1 });
      return { oldP, key: { orgId: w.orgId, projectId: oldP.id, batchId: d.id }, sent: { revision: r.revision, reviewHash: r.reviewHash } };
    }

    it("through the service", async () => {
      const { oldP, key, sent } = await reviewedDraftThenMarker();
      await expect(commitBatch(ctx, key, sent)).rejects.toMatchObject({ status: 409, code: "project_moved" });
      expect(await count(oldP.id)).toBe(0);
    });

    it("through the route", async () => {
      const { oldP, key, sent } = await reviewedDraftThenMarker();
      await expectMoved(await commitRoute(jsonRequest("POST", sent), { params: Promise.resolve(key) }));
      expect(await count(oldP.id)).toBe(0);
    });
  });

  describe("document convert", () => {
    async function docWith(projectId: string, block: { kind: "PARAGRAPH" | "TABLE"; text?: string; data?: unknown }) {
      const doc = await prisma.document.create({
        data: {
          orgId: w.orgId, projectId, title: "Spec", storageKey: `k-${Math.random()}`, filename: "spec.docx",
          contentType: "application/octet-stream", size: 1, uploadedById: w.owner,
        },
      });
      const b = await prisma.documentBlock.create({
        data: { documentId: doc.id, orgId: w.orgId, kind: block.kind, text: block.text ?? "", data: block.data as never, anchor: "b1", ordinal: 0 },
      });
      return { docId: doc.id, blockId: b.id };
    }

    it("one block", async () => {
      const { oldP } = await movedPair(w.orgId);
      const d = await docWith(oldP.id, { kind: "PARAGRAPH", text: "Make the thing" });
      await expect(convertBlockToWorkItem({ orgId: w.orgId, projectId: oldP.id, userId: w.owner, ...d })).rejects.toMatchObject({
        status: 409,
        code: "project_moved",
      });
      expect(await count(oldP.id)).toBe(0);
    });

    it("a table", async () => {
      const { oldP } = await movedPair(w.orgId);
      const d = await docWith(oldP.id, { kind: "TABLE", data: { rows: [["Title"], ["One"], ["Two"]] } });
      await expect(
        convertTableToWorkItems({ orgId: w.orgId, projectId: oldP.id, userId: w.owner, titleColumn: 0, headerRow: true, ...d }),
      ).rejects.toMatchObject({ status: 409, code: "project_moved" });
      expect(await count(oldP.id)).toBe(0);
    });
  });

  it("promoting a ceremony action", async () => {
    const { oldP } = await movedPair(w.orgId);
    const sprint = await prisma.interval.create({
      data: { orgId: w.orgId, projectId: oldP.id, intervalKind: "SPRINT", number: 1, name: "S1", startDate: new Date("2027-01-04"), endDate: new Date("2027-01-18") },
    });
    const board = await prisma.board.create({ data: { orgId: w.orgId, projectId: oldP.id, name: "Retro", type: "SPRINT_REVIEW" } });
    const ceremony = await prisma.sprintCeremony.create({
      data: { orgId: w.orgId, boardId: board.id, intervalId: sprint.id, kind: "REVIEW" },
    });
    const action = await prisma.retroActionItem.create({ data: { ceremonyId: ceremony.id, text: "Fix the flaky build" } });
    await expect(
      promoteCeremonyAction(ctx, { orgId: w.orgId, projectId: oldP.id, intervalId: sprint.id }, action.id, { source: "API" }),
    ).rejects.toMatchObject({ status: 409, code: "project_moved" });
    expect(await count(oldP.id)).toBe(0);
    expect((await prisma.retroActionItem.findUniqueOrThrow({ where: { id: action.id } })).workItemId).toBeNull();
  });
});

describe("a malformed or null marker counts as none", () => {
  it.each([
    ["null", null],
    ["string number", { offset: "1", maxNumber: 5 }],
    ["negative offset", { offset: -1, maxNumber: 5 }],
    ["zero maxNumber", { offset: 0, maxNumber: 0 }],
  ])("%s: create, list and delete work", async (_label, shape) => {
    const target = await makeProject(w.orgId, "Target", "NEW");
    const proj = await makeProject(w.orgId, "Odd", "ACME");
    await setMarker(proj.id, shape === null ? null : { projectId: target.id, ...shape });
    const res = await createRoute(jsonRequest("POST", { title: "Fine", columnKey: "todo", workItemTypeId: w.types.epic }), p(proj.id));
    expect(res.status).toBe(201);
    expect(await count(proj.id)).toBe(1);
  });
});
