import type { Page } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { test, expect, PLAN_DATES } from "./fixtures/plan-org";

/**
 * A plan Cosmo drafted, reviewed and created by the user. In a fresh org with
 * a PI and two sprints, an assistant draft, a conversation, and the
 * assistant message whose tool call holds the draft's result are seeded
 * straight into the database (no model is needed), as Cosmo would leave them.
 * The real card renders in the chat; Review plan opens the draft; nothing
 * exists until the warning is ticked and Create is clicked.
 */

const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";
const TITLES = { epic: "Cosmo onboarding epic", story: "Cosmo welcome story" } as const;

function drawer(page: Page) {
  return page.getByRole("complementary", { name: "assistant drawer" });
}

async function openAssistant(page: Page) {
  await expect(async () => {
    await page.getByRole("button", { name: "Open assistant" }).click();
    await expect(drawer(page)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

test.use({ planOrgOptions: { withSprints: true } });

test("Cosmo's draft: the chat card opens it, and nothing is created until the user clicks Create", async ({ page, signInAs, planOrg }) => {
  test.setTimeout(180_000);
  const db = planOrg.prisma;
  const conversation = await db.assistantConversation.create({
    data: { orgId: planOrg.orgId, userId: planOrg.userId, title: "Draft the onboarding plan" },
  });
  // The Story has no estimate, so there is one warning to tick.
  const rows = [
    { tempId: "e1", workItemTypeId: planOrg.types.epic, title: TITLES.epic },
    {
      tempId: "s1", workItemTypeId: planOrg.types.story, title: TITLES.story, parent: { tempId: "e1" },
      intervalId: planOrg.sprint1Id, startDate: PLAN_DATES.sprint1.start, dueDate: PLAN_DATES.sprint1.end,
    },
  ];
  const batch = await db.workItemBatch.create({
    data: {
      orgId: planOrg.orgId, projectId: planOrg.projectId, createdById: planOrg.userId, source: "ASSISTANT",
      conversationId: conversation.id, piIntervalId: planOrg.piId, rows: rows as Prisma.InputJsonValue,
    },
  });
  await db.assistantMessage.create({ data: { conversationId: conversation.id, role: "USER", content: "draft the onboarding plan" } });
  const result = {
    batchId: batch.id, revision: batch.revision, rowCount: 2, problemCount: 1,
    card: { projectKey: planOrg.projectKey, groups: [{ type: "Epic", titles: [TITLES.epic] }, { type: "Story", titles: [TITLES.story] }] },
  };
  await db.assistantMessage.create({
    data: {
      conversationId: conversation.id, role: "ASSISTANT", content: "I drafted 2 items. Review them before anything is created.",
      toolCalls: [{ id: "tc-draft", name: "draft_work_item_batch", arguments: { projectId: planOrg.projectId }, result }] as unknown as Prisma.InputJsonValue,
    },
  });
  const before = await planOrg.countItems();

  await signInAs(EMAIL);
  await page.goto(`/${planOrg.orgSlug}`, { waitUntil: "domcontentloaded" });
  await openAssistant(page);
  const show = drawer(page).getByRole("button", { name: "Show conversation list" });
  if (await show.isVisible()) await show.click();
  await drawer(page).getByText("Draft the onboarding plan").click();

  // The card: the size, the titles, and the link.
  const card = drawer(page).getByTestId("draft-card");
  await expect(card).toContainText("2 items", { timeout: 20_000 });
  await expect(card).toContainText(TITLES.epic);
  await expect(card).toContainText(TITLES.story);
  await card.getByRole("link", { name: "Review plan" }).click();
  await page.waitForURL(new RegExp(`/projects/${planOrg.projectKey}/plan-items/${batch.id}$`), { timeout: 30_000 });

  // It opens on Setup; Review lists the rows, and Create waits for the tick.
  await expect(page.getByRole("button", { name: "Next: items" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "3. Review" }).click();
  await expect(page.getByText(TITLES.epic).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(TITLES.story).first()).toBeVisible();
  const create = page.getByRole("button", { name: "Create 2 items" });
  await expect(create).toBeDisabled();
  expect(await db.workItem.count({ where: { projectId: planOrg.projectId, title: { in: Object.values(TITLES) } } })).toBe(0);
  expect(await planOrg.countItems()).toBe(before);

  await page.getByRole("checkbox", { name: /I've checked the \d+ warnings?/ }).check();
  await expect(create).toBeEnabled();
  await create.click();

  await expect(page.getByRole("heading", { name: "Done" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("list", { name: "Created items" }).getByRole("link")).toHaveCount(2);
  expect(await planOrg.countItems()).toBe(before + 2);
});
