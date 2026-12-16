import { test, expect } from "./fixtures/plan-org";

/**
 * The dashboard's Schedule Slippage card, in a fresh org.
 *
 * Eight items, four of them late: one in Backlog, two in To Do, one in
 * progress. The other four must not count: cancelled, done with no finish
 * date, due today, and no due date. The card shows the one full number; the
 * split by status appears only in the list it opens, and a row opens the ticket.
 */

test.use({ planOrgOptions: { withStatuses: true } });

/** Midnight UTC on the reader's calendar day `n` days from today. */
function day(n: number): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

test("shows one number, and its list splits it by status", async ({ page, signInAs, planOrg }) => {
  test.setTimeout(120_000);
  const { prisma, orgId, orgSlug, projectId, projectKey, userId, types } = planOrg;

  const rows: Array<[title: string, columnKey: string, dueDate: Date | null]> = [
    ["Late in backlog", "backlog", day(-9)],
    ["Late in to do", "todo", day(-3)],
    ["Later in to do", "todo", day(-6)],
    ["Late in progress", "in-progress", day(-4)],
    ["Cancelled work", "cancelled", day(-5)],
    ["Done, no finish date", "done", day(-5)],
    ["Due today", "todo", day(0)],
    ["No due date", "todo", null],
  ];
  await prisma.workItem.createMany({
    data: rows.map(([title, columnKey, dueDate], i) => ({
      orgId, projectId, workItemTypeId: types.story, createdById: userId, title, columnKey, dueDate, ticketNumber: i + 1,
    })),
  });

  await signInAs(process.env.E2E_EMAIL ?? "alice@test.local");
  await page.goto(`/${orgSlug}`, { waitUntil: "domcontentloaded" });
  const res = await page.request.post(`/api/v1/orgs/${orgId}/projects/${projectId}/boards`, {
    data: { name: "Health", type: "DASHBOARD" },
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const board = await prisma.board.findFirstOrThrow({ where: { projectId, type: "DASHBOARD" }, select: { id: true } });

  await page.goto(`/${orgSlug}/projects/${projectKey}/boards/${board.id}`, { waitUntil: "domcontentloaded" });
  const card = page.getByRole("button", { name: /Schedule Slippage/ });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId("metric-schedule-slippage")).toHaveText("4");

  const dialog = page.getByRole("dialog");
  await expect(async () => {
    if (!(await dialog.isVisible())) await card.click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Schedule Slippage · 4 items");
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(["Backlog · 1", "To Do · 2", "In Progress · 1"]);
  // Oldest due date first within To Do.
  await expect(dialog.getByRole("button", { name: new RegExp(`^${projectKey}-`) })).toHaveText([
    /Late in backlog/, /Later in to do/, /Late in to do/, /Late in progress/,
  ]);

  await dialog.getByRole("button", { name: /Late in progress/ }).click();
  await expect(page.getByRole("heading", { name: /Schedule Slippage/ })).toHaveCount(0);
  await expect(page.getByTestId("card-detail-body")).toContainText("Late in progress", { timeout: 30_000 });
});
