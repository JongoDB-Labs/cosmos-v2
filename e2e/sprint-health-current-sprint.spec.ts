import type { Page } from "@playwright/test";
import { test, expect, type PlanOrg } from "./fixtures/plan-org";
import { editor, runCql } from "./fixtures/work-items-query";
import { seedBoardColumns } from "../src/lib/workflow/provision.server";
import { DEFAULT_COLUMNS } from "../src/lib/boards/default-columns";

/**
 * USMCPO-64 (F1): Sprint Health's "Current sprint" tab shows only the current
 * sprint, in a fresh org.
 *
 * Sprint "Now" is ACTIVE with 3 items (1 done); "Before" is COMPLETED with 2
 * (1 done); 2 items have no interval. A second project in the same org has its
 * own COMPLETED sprint also named "Before", with one item: the server resolves
 * a sprint name across every readable project, so `sprint = "Before"` names
 * both, and the board must still show only its own.
 *
 * The query language is on by default, so the board shows the query bar (the
 * path the real predicate route and resolver take). Case 2 switches it off
 * for the org and uses the filter bar.
 */

test.use({ planOrgOptions: { withStatuses: true } });

/** Midnight UTC on the reader's calendar day `n` days from today. */
function day(n: number): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

async function seedSprints(planOrg: PlanOrg) {
  const { prisma, orgId, projectId, userId, types } = planOrg;
  const sprint = (pid: string, name: string, number: number, status: "ACTIVE" | "COMPLETED", start: number, end: number) =>
    prisma.interval.create({
      data: { orgId, projectId: pid, name, number, status, intervalKind: "SPRINT", startDate: day(start), endDate: day(end) },
      select: { id: true },
    });
  const now = await sprint(projectId, "Now", 2, "ACTIVE", -5, 5);
  const before = await sprint(projectId, "Before", 1, "COMPLETED", -19, -6);
  const rows: Array<[title: string, columnKey: string, intervalId: string | null, completedAt: Date | null]> = [
    ["Now done", "done", now.id, day(-2)],
    ["Now doing", "in-progress", now.id, null],
    ["Now todo", "todo", now.id, null],
    ["Before done", "done", before.id, day(-10)],
    ["Before todo", "todo", before.id, null],
    ["Loose one", "todo", null, null],
    ["Loose two", "todo", null, null],
  ];
  await prisma.workItem.createMany({
    data: rows.map(([title, columnKey, intervalId, completedAt], i) => ({
      orgId, projectId, workItemTypeId: types.story, createdById: userId, title, columnKey, intervalId, completedAt, ticketNumber: i + 1,
    })),
  });

  // The other project: the same user is a member, so the resolver reads it.
  const other = await prisma.project.create({ data: { orgId, name: "Other", key: "OTH" }, select: { id: true } });
  const orgMember = await prisma.orgMember.findFirstOrThrow({ where: { orgId, userId }, select: { id: true } });
  await prisma.projectMember.create({ data: { projectId: other.id, orgMemberId: orgMember.id, role: "MANAGER" } });
  await prisma.$transaction(async (tx) => {
    const board = await tx.board.create({ data: { orgId, projectId: other.id, name: "Board", type: "KANBAN", sortOrder: 0 } });
    await seedBoardColumns(tx, board, DEFAULT_COLUMNS);
  });
  const otherBefore = await sprint(other.id, "Before", 1, "COMPLETED", -19, -6);
  await prisma.workItem.create({
    data: {
      orgId, projectId: other.id, workItemTypeId: types.story, createdById: userId, title: "Other before", columnKey: "todo",
      intervalId: otherBefore.id, ticketNumber: 1,
    },
  });
}

async function openBoard(page: Page, planOrg: PlanOrg, query = "") {
  const { orgId, orgSlug, projectId, projectKey, prisma } = planOrg;
  await page.goto(`/${orgSlug}`, { waitUntil: "domcontentloaded" });
  const res = await page.request.post(`/api/v1/orgs/${orgId}/projects/${projectId}/boards`, {
    data: { name: "Health", type: "DASHBOARD" },
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const board = await prisma.board.findFirstOrThrow({ where: { projectId, type: "DASHBOARD" }, select: { id: true } });
  await page.goto(`/${orgSlug}/projects/${projectKey}/boards/${board.id}${query}`, { waitUntil: "domcontentloaded" });
}

const total = (page: Page) => page.getByTestId("metric-total-items").first();

test("query bar: the current sprint, then a sprint whose name another project shares", async ({ page, signInAs, planOrg }) => {
  test.setTimeout(150_000);
  await seedSprints(planOrg);
  await signInAs(process.env.E2E_EMAIL ?? "alice@test.local");
  await openBoard(page, planOrg);

  const scope = page.getByTestId("tab-scope");
  await expect(scope).toHaveText("Showing Now (active).", { timeout: 60_000 });
  await expect(total(page)).toHaveText("3");
  await expect(page.getByTestId("metric-completed").first()).toHaveText("1");

  const card = page.getByRole("button", { name: /Total Items/ }).first();
  const dialog = page.getByRole("dialog");
  await expect(async () => {
    if (!(await dialog.isVisible())) await card.click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("All items · 3 items");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // The server resolves "Before" to both projects' sprints; the board drops
  // the other project's and shows its own Before.
  await page.getByRole("group", { name: "How to filter" }).getByRole("button", { name: "CQL" }).click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await runCql(page, 'sprint = "Before"');
  await expect(scope).toHaveText("Showing your filter's results.", { timeout: 30_000 });
  await expect(total(page)).toHaveText("2");

  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await expect(scope).toHaveText("Showing Now (active).", { timeout: 30_000 });
  await expect(total(page)).toHaveText("3");

  // Across time is not narrowed: both finished items (Now and Before) count.
  await page.getByRole("tab", { name: "Across time" }).click();
  await expect(page.getByText(/Average 1\.0 items across 1 closed sprint/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^2 finished items, none carrying both a start and a completion time/)).toBeVisible();
});

test("filter bar (query language off): pick a sprint, then clear it", async ({ page, signInAs, planOrg }) => {
  test.setTimeout(150_000);
  await seedSprints(planOrg);
  await planOrg.prisma.organization.update({ where: { id: planOrg.orgId }, data: { settings: { cql: { enabled: false } } } });
  await signInAs(process.env.E2E_EMAIL ?? "alice@test.local");
  await openBoard(page, planOrg);

  const scope = page.getByTestId("tab-scope");
  await expect(scope).toHaveText("Showing Now (active).", { timeout: 60_000 });
  await expect(total(page)).toHaveText("3");

  const pick = async (label: string) => {
    const more = page.getByRole("button", { name: /More filters/ });
    if (await more.isVisible()) await more.click();
    await page.getByRole("combobox", { name: "Filter by interval" }).first().click();
    await page.getByRole("option", { name: label, exact: true }).click();
  };
  await pick("Before");
  await expect(scope).toHaveText("Showing your filter's results.", { timeout: 30_000 });
  await expect(total(page)).toHaveText("2");

  await pick("All");
  await expect(scope).toHaveText("Showing Now (active).", { timeout: 30_000 });
  await expect(total(page)).toHaveText("3");
});
