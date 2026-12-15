import type { Page } from "@playwright/test";
import { test, expect, PLAN_TITLES } from "./fixtures/plan-org";

/**
 * Plan items, Create: in a fresh org with a PI, two sprints and 3 points of
 * the user's work already in the first sprint (capacity 10).
 *
 *  - Journey: from the intervals page's entry button, start a plan, build
 *    Epic -> Feature -> Story, give the Feature and the Story the first sprint
 *    and the Story the user and 2 points, check the Timeline bar and the
 *    Capacity numbers (before 3, added 2, after 5, capacity 10), tick the
 *    warnings, Create, see Done, and open the Story from its link: its parent
 *    is the Feature. No item with these titles exists before Create; one set after.
 *  - Double click on Create makes exactly one set.
 */

const TITLES = { epic: "Payments epic", feature: "Card feature", story: "Refund story" } as const;
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";

async function pickOption(page: Page, control: string, option: string) {
  await page.getByRole("combobox", { name: control }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Work items of the project, by title, through the API the boards read. */
async function countByTitle(page: Page, orgId: string, projectId: string, titles: readonly string[]) {
  const res = await page.request.get(`/api/v1/orgs/${orgId}/projects/${projectId}/work-items`);
  expect(res.status()).toBe(200);
  const rows = (await res.json()) as { title: string }[];
  return titles.map((t) => rows.filter((r) => r.title === t).length);
}

test.describe("journey", () => {
  test.use({ planOrgOptions: { withFeature: true, withSprints: true } });

  test("plan Epic, Feature and Story, review them, create them all with one click", async ({ page, signInAs, planOrg }) => {
    test.setTimeout(180_000);
    await signInAs(EMAIL);
    const titles = [TITLES.epic, TITLES.feature, TITLES.story];

    // The entry button on the intervals page.
    await page.goto(`/${planOrg.orgSlug}/projects/${planOrg.projectKey}/intervals`, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Plan items" }).click({ timeout: 30_000 });
    await expect(page.getByText("No plans yet")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "New plan" }).click();
    await page.waitForURL(/\/plan-items\/[0-9a-f-]{36}$/i, { timeout: 30_000 });

    // Setup: the PI.
    await expect(page.getByRole("button", { name: "Next: items" })).toBeVisible({ timeout: 30_000 });
    await pickOption(page, "Program increment", "PI 1");
    await page.getByRole("button", { name: "Next: items" }).click();

    // Items: Epic, Feature under it, Story under the Feature.
    await page.getByRole("button", { name: "Add item" }).click();
    await expect(page.getByRole("textbox", { name: "Title, row 1" })).toBeFocused();
    await page.getByRole("textbox", { name: "Title, row 1" }).fill(TITLES.epic);
    await pickOption(page, `Type, ${TITLES.epic}`, "Epic");

    await page.getByRole("textbox", { name: `Title, ${TITLES.epic}` }).press("Enter");
    await page.getByRole("textbox", { name: "Title, row 2" }).fill(TITLES.feature);
    await pickOption(page, `Type, ${TITLES.feature}`, "Feature");
    await page.getByRole("button", { name: `Indent ${TITLES.feature}` }).click();
    await pickOption(page, `Sprint, ${TITLES.feature}`, "Sprint 1");

    await page.getByRole("textbox", { name: `Title, ${TITLES.feature}` }).press("Enter");
    await page.getByRole("textbox", { name: "Title, row 3" }).fill(TITLES.story);
    await pickOption(page, `Type, ${TITLES.story}`, "Story");
    await page.getByRole("button", { name: `Indent ${TITLES.story}` }).click();
    await pickOption(page, `Sprint, ${TITLES.story}`, "Sprint 1");
    const { displayName } = await planOrg.prisma.user.findUniqueOrThrow({ where: { id: planOrg.userId }, select: { displayName: true } });
    await page.getByRole("combobox", { name: `Assignees, ${TITLES.story}` }).click();
    await page.getByRole("option", { name: displayName }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("spinbutton", { name: `Points, ${TITLES.story}` }).fill("2");
    await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 20_000 });

    // Review: the Timeline bar of the Story, and the first sprint's capacity.
    await page.getByRole("button", { name: "3. Review" }).click();
    await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("tab", { name: "Timeline" }).click();
    await expect(page.getByRole("button", { name: new RegExp(`^${TITLES.story}, `) })).toBeVisible();
    await page.getByRole("tab", { name: "Capacity" }).click();
    const people = page.getByRole("table", { name: "People, Sprint 1" });
    await expect(people).toBeVisible({ timeout: 30_000 });
    const me = people.getByRole("row").filter({ has: page.getByRole("rowheader", { name: displayName, exact: true }) });
    await expect(me.getByRole("cell")).toHaveText(["3", "2", "5", "10", "Within capacity"]);

    // Nothing with these titles exists yet.
    expect(await countByTitle(page, planOrg.orgId, planOrg.projectId, titles)).toEqual([0, 0, 0]);

    // The warnings need a tick before Create.
    await page.getByRole("tab", { name: "List" }).click();
    const create = page.getByRole("button", { name: "Create 3 items" });
    await expect(create).toBeDisabled();
    await page.getByRole("checkbox", { name: /I've checked the \d+ warnings?/ }).check();
    await expect(create).toBeEnabled();
    await create.click();

    // Done: ticket links, one set of items.
    await expect(page.getByRole("heading", { name: "Done" })).toBeVisible({ timeout: 30_000 });
    const done = page.getByRole("list", { name: "Created items" });
    await expect(done.getByRole("link")).toHaveCount(3);
    expect(await countByTitle(page, planOrg.orgId, planOrg.projectId, titles)).toEqual([1, 1, 1]);

    // Open the Story: its parent is the Feature.
    const story = await planOrg.prisma.workItem.findFirstOrThrow({ where: { projectId: planOrg.projectId, title: TITLES.story } });
    const feature = await planOrg.prisma.workItem.findFirstOrThrow({ where: { projectId: planOrg.projectId, title: TITLES.feature } });
    expect(story.parentId).toBe(feature.id);
    await done.getByRole("listitem").filter({ hasText: TITLES.story }).getByRole("link").click();
    await page.waitForURL(new RegExp(`/work-items\\?item=${story.id}`), { timeout: 30_000 });
    await expect(page.getByRole("dialog").getByRole("textbox", { name: "Title" })).toHaveValue(TITLES.story, { timeout: 30_000 });
    const opened = await page.request.get(`/api/v1/orgs/${planOrg.orgId}/projects/${planOrg.projectId}/work-items/${story.id}`);
    expect(opened.status()).toBe(200);
    expect((await opened.json()).parent).toMatchObject({ id: feature.id, title: TITLES.feature });
  });
});

test.describe("double click", () => {
  test.use({ planOrgOptions: { withDraft: true } });

  test("a double click on Create makes exactly one set", async ({ page, signInAs, planOrg }) => {
    test.setTimeout(120_000);
    await signInAs(EMAIL);
    const titles = [PLAN_TITLES.epic, PLAN_TITLES.story];
    await page.goto(`/${planOrg.orgSlug}/projects/${planOrg.projectKey}/plan-items/${planOrg.batchId}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "3. Review" }).click({ timeout: 30_000 });
    const create = page.getByRole("button", { name: "Create 2 items" });
    await expect(create).toBeEnabled({ timeout: 30_000 });
    expect(await countByTitle(page, planOrg.orgId, planOrg.projectId, titles)).toEqual([0, 0]);
    await create.dblclick();
    await expect(page.getByRole("heading", { name: "Done" })).toBeVisible({ timeout: 30_000 });
    expect(await countByTitle(page, planOrg.orgId, planOrg.projectId, titles)).toEqual([1, 1]);

    // A second submit after the first answered: the stored result, nothing new.
    const plan = await planOrg.prisma.workItemBatch.findUniqueOrThrow({ where: { id: planOrg.batchId! } });
    const again = await page.request.post(`/api/v1/orgs/${planOrg.orgId}/projects/${planOrg.projectId}/work-item-batches/${planOrg.batchId}/commit`, {
      data: { revision: plan.revision, reviewHash: "any" },
      // A browser's own request carries its origin; the API refuses a write without one.
      headers: { origin: new URL(page.url()).origin },
    });
    expect(again.status()).toBe(200);
    expect((await again.json()).alreadyCommitted).toBe(true);
    expect(await countByTitle(page, planOrg.orgId, planOrg.projectId, titles)).toEqual([1, 1]);
  });
});
