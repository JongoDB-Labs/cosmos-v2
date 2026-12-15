import type { Locator } from "@playwright/test";
import { test, expect, PLAN_TITLES } from "./fixtures/plan-org";

/**
 * Plan items, Review previews: a seeded draft (an Epic, and a Story in the
 * first sprint for 2 points) in a fresh org whose first sprint already holds
 * 3 points of the user's work against a capacity of 10.
 *
 *  - Timeline: the Story's bar lines up with the first sprint's band, which
 *    sits inside the PI and before the second sprint.
 *  - Capacity: before 3, added 2, after 5, capacity 10 for the user.
 *  - Arrow keys move between the tabs; a bar opens Items on its row; going
 *    back to Review opens Timeline again.
 *  - Create is shown and never clicked: the project still holds only the
 *    seeded item.
 */

test.use({ planOrgOptions: { withDraft: true } });

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error("element has no box");
  return b;
}

test("timeline bars line up with their sprint, capacity adds up, and nothing is created without a click", async ({ page, signInAs, planOrg }) => {
  test.setTimeout(120_000);
  await signInAs(process.env.E2E_EMAIL ?? "alice@test.local");
  await page.goto(`/${planOrg.orgSlug}/projects/${planOrg.projectKey}/plan-items/${planOrg.batchId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "3. Review" }).click({ timeout: 30_000 });

  // Timeline.
  await page.getByRole("tab", { name: "Timeline" }).click();
  const bar = page.getByRole("button", { name: new RegExp(`^${PLAN_TITLES.story}, `) });
  await expect(bar).toBeVisible();
  const sprint1 = await box(page.locator('[data-band="Sprint 1"]'));
  const sprint2 = await box(page.locator('[data-band="Sprint 2"]'));
  const track = await box(page.locator("[data-track]"));
  const b = await box(bar);
  expect(Math.abs(b.x - sprint1.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(b.x + b.width - (sprint1.x + sprint1.width))).toBeLessThanOrEqual(2);
  expect(sprint1.x).toBeGreaterThan(track.x + 2);
  expect(sprint1.x + sprint1.width).toBeLessThan(sprint2.x);
  // The Epic has no dates: listed, with no bar.
  await expect(page.getByRole("region", { name: "No dates" }).getByRole("button", { name: PLAN_TITLES.epic })).toBeVisible();

  // Arrow keys: Timeline -> Capacity.
  await page.getByRole("tab", { name: "Timeline" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Capacity" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Capacity" })).toBeFocused();

  // Capacity, for the user in the first sprint.
  const people = page.getByRole("table", { name: "People, Sprint 1" });
  await expect(people).toBeVisible({ timeout: 30_000 });
  const { displayName } = await planOrg.prisma.user.findUniqueOrThrow({ where: { id: planOrg.userId }, select: { displayName: true } });
  const me = people.getByRole("row").filter({ has: page.getByRole("rowheader", { name: displayName, exact: true }) });
  await expect(me.getByRole("cell")).toHaveText(["3", "2", "5", "10", "Within capacity"]);
  await expect(page.getByRole("table", { name: "Total, Sprint 1" }).getByRole("cell")).toHaveText(["3", "2", "5", "10", "Within capacity"]);

  // Arrow keys back to Timeline, then a bar opens Items on its row.
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true");
  await bar.click();
  await expect(page.getByRole("textbox", { name: `Title, ${PLAN_TITLES.story}` })).toBeFocused();
  await page.getByRole("button", { name: "3. Review" }).click();
  await expect(page.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true");

  // Create is offered, and never clicked here: nothing is created.
  await expect(page.getByRole("button", { name: "Create 2 items" })).toBeVisible();
  expect(await planOrg.countItems()).toBe(1);
  const only = await planOrg.prisma.workItem.findFirstOrThrow({ where: { projectId: planOrg.projectId }, select: { id: true, title: true } });
  expect(only.id).toBe(planOrg.existingItemId);
  expect([PLAN_TITLES.epic, PLAN_TITLES.story]).not.toContain(only.title);
});
