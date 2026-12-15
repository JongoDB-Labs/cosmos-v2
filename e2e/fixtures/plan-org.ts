import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { test as authTest } from "./auth";
import { seedBoardColumns } from "../../src/lib/workflow/provision.server";
import { DEFAULT_COLUMNS } from "../../src/lib/boards/default-columns";

/**
 * A fresh org for the plan-items specs, made per test (CI retries a failed
 * test, so nothing is shared between attempts) and deleted after it.
 *
 * Always: an org with the e2e user as ADMIN, one project (key PLN) with the
 * user as its only member, org-local Epic and Story types, and a project
 * template of sector `software` owned by the org (so the unit is points and
 * over / under is shown, and the template goes with the org).
 *
 * Options:
 *  - `withFeature`: an org-local Feature type too.
 *  - `withStatuses`: a board and its default columns, which also writes the
 *    workflow statuses (a work item needs a live one).
 *  - `withSprints`: a PI with two sprints on fixed UTC dates, a capacity row of
 *    10 per sprint for the user, and one existing item in the first sprint
 *    with the user as primary assignee and 3 points. Turns on `withStatuses`.
 *  - `withDraft`: a saved draft with the PI, an Epic, and a Story in the first
 *    sprint, assigned to the user, 2 points, on the first sprint's own dates.
 *    Turns on `withSprints`. So the first sprint reads before 3, added 2,
 *    after 5, capacity 10 for the user.
 */

const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";
export const PLAN_PROJECT_KEY = "PLN";

/** Fixed UTC days. The first sprint sits well inside the PI, before the second. */
export const PLAN_DATES = {
  pi: { start: "2030-01-07", end: "2030-03-29" },
  sprint1: { start: "2030-01-21", end: "2030-02-01" },
  sprint2: { start: "2030-02-11", end: "2030-02-22" },
} as const;

export const PLAN_TITLES = {
  existing: "Existing sprint work",
  epic: "Checkout epic",
  story: "Payment story",
} as const;

export interface PlanOrgOptions {
  withFeature?: boolean;
  withStatuses?: boolean;
  withSprints?: boolean;
  withDraft?: boolean;
}

export interface PlanOrg {
  orgId: string;
  orgSlug: string;
  projectId: string;
  projectKey: string;
  userId: string;
  types: { epic: string; story: string; feature?: string };
  piId?: string;
  sprint1Id?: string;
  sprint2Id?: string;
  existingItemId?: string;
  batchId?: string;
  /** The project's work item count, from the database. */
  countItems: () => Promise<number>;
  prisma: PrismaClient;
}

const day = (s: string) => new Date(`${s}T00:00:00Z`);

async function seed(prisma: PrismaClient, opts: PlanOrgOptions, made: { orgId?: string; itemId?: string }): Promise<PlanOrg> {
  const withDraft = !!opts.withDraft;
  const withSprints = withDraft || !!opts.withSprints;
  const withStatuses = withSprints || !!opts.withStatuses;

  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const user = await prisma.user.findFirst({ where: { email: EMAIL }, select: { id: true } });
  if (!user) throw new Error(`seed missing: user "${EMAIL}"`);
  const orgSlug = `plan-org-${stamp}`;
  const orgId = (await prisma.organization.create({ data: { name: `Plan org ${stamp}`, slug: orgSlug } })).id;
  made.orgId = orgId;
  const member = await prisma.orgMember.create({ data: { orgId, userId: user.id, role: "ADMIN" } });
  const template = await prisma.projectTemplate.create({
    data: { orgId, slug: `plan-${stamp}`, sector: "software", name: "Plan template" },
  });
  const projectId = (
    await prisma.project.create({ data: { orgId, name: "Planning", key: PLAN_PROJECT_KEY, projectTemplateId: template.id } })
  ).id;
  await prisma.projectMember.create({ data: { projectId, orgMemberId: member.id, role: "MANAGER" } });

  const type = (key: string, name: string, sortOrder: number, defaultParentTypeKey: string | null = null) =>
    prisma.workItemType.create({ data: { orgId, key, name, sortOrder, defaultParentTypeKey } }).then((t) => t.id);
  const types: PlanOrg["types"] = {
    epic: await type("plan.epic", "Epic", 0),
    story: await type("plan.story", "Story", 2, "plan.epic"),
  };
  if (opts.withFeature) types.feature = await type("plan.feature", "Feature", 1, "plan.epic");

  if (withStatuses) {
    await prisma.$transaction(async (tx) => {
      const board = await tx.board.create({ data: { orgId, projectId, name: "Board", type: "KANBAN", sortOrder: 0 } });
      await seedBoardColumns(tx, board, DEFAULT_COLUMNS);
    });
  }

  const out: PlanOrg = {
    orgId,
    orgSlug,
    projectId,
    projectKey: PLAN_PROJECT_KEY,
    userId: user.id,
    types,
    prisma,
    countItems: () => prisma.workItem.count({ where: { projectId } }),
  };

  if (withSprints) {
    const interval = (name: string, number: number, kind: "PROGRAM_INCREMENT" | "SPRINT", d: { start: string; end: string }, parentId: string | null) =>
      prisma.interval
        .create({ data: { orgId, projectId, name, number, intervalKind: kind, parentId, startDate: day(d.start), endDate: day(d.end) } })
        .then((i) => i.id);
    out.piId = await interval("PI 1", 1, "PROGRAM_INCREMENT", PLAN_DATES.pi, null);
    out.sprint1Id = await interval("Sprint 1", 2, "SPRINT", PLAN_DATES.sprint1, out.piId);
    out.sprint2Id = await interval("Sprint 2", 3, "SPRINT", PLAN_DATES.sprint2, out.piId);
    for (const intervalId of [out.sprint1Id, out.sprint2Id]) {
      await prisma.intervalCapacity.create({ data: { intervalId, userId: user.id, capacity: 10 } });
    }
    out.existingItemId = (
      await prisma.workItem.create({
        data: {
          orgId,
          projectId,
          workItemTypeId: types.story,
          createdById: user.id,
          title: PLAN_TITLES.existing,
          columnKey: "todo",
          ticketNumber: 1,
          assigneeId: user.id,
          intervalId: out.sprint1Id,
          storyPoints: 3,
        },
      })
    ).id;
    made.itemId = out.existingItemId;
  }

  if (withDraft) {
    const rows = [
      { tempId: "epic1", workItemTypeId: types.epic, title: PLAN_TITLES.epic },
      {
        tempId: "story1",
        workItemTypeId: types.story,
        title: PLAN_TITLES.story,
        parent: { tempId: "epic1" },
        intervalId: out.sprint1Id,
        assigneeIds: [user.id],
        storyPoints: 2,
        startDate: PLAN_DATES.sprint1.start,
        dueDate: PLAN_DATES.sprint1.end,
      },
    ];
    out.batchId = (
      await prisma.workItemBatch.create({
        data: { orgId, projectId, createdById: user.id, source: "WIZARD", piIntervalId: out.piId, rows: rows as Prisma.InputJsonValue },
      })
    ).id;
  }
  return out;
}

/**
 * Delete every work item of the org first (the seeded one and any Create
 * made: their status reference does not cascade), then the org. Throws if
 * either fails.
 */
async function teardown(prisma: PrismaClient, made: { orgId?: string; itemId?: string }) {
  if (made.orgId) await prisma.workItem.deleteMany({ where: { orgId: made.orgId } });
  if (made.orgId) await prisma.organization.delete({ where: { id: made.orgId } });
}

export const test = authTest.extend<{ planOrgOptions: PlanOrgOptions; planOrg: PlanOrg }, { planPrisma: PrismaClient }>({
  planOrgOptions: [{}, { option: true }],
  planPrisma: [
    async ({}, use) => {
      const prisma = new PrismaClient<Prisma.PrismaClientOptions>({
        adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
      });
      await use(prisma);
      await prisma.$disconnect();
    },
    { scope: "worker" },
  ],
  planOrg: async ({ planOrgOptions, planPrisma }, use) => {
    const made: { orgId?: string; itemId?: string } = {};
    let org: PlanOrg;
    try {
      org = await seed(planPrisma, planOrgOptions, made);
    } catch (e) {
      // A half-made org is removed too; the setup error is the one reported.
      await teardown(planPrisma, made).catch(() => undefined);
      throw e;
    }
    try {
      await use(org);
    } finally {
      await teardown(planPrisma, made);
    }
  },
});

export { expect } from "./auth";
