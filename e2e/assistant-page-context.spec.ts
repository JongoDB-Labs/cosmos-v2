import { test, expect } from "./fixtures/auth";
import type { Page, Request } from "@playwright/test";
import { resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * The assistant knows what page the user has open: the project, the board, the
 * card they opened last on this page and the board's filters, sent as ids with
 * each message and shown on a chip above the composer.
 *
 * No model is needed: every send is intercepted and answered with a canned SSE
 * reply, and the test reads the request body. Read-only against the shared test
 * DB apart from the conversation the panel creates.
 */

const ORG = "test-org";
const EMAIL = "alice@test.local";
const BOARDS = `/${ORG}/projects/GALLERY/boards`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_TITLE = "Gallery item in to do";

type Sent = { content: string; context?: Record<string, unknown> & { filters?: Record<string, unknown> } };

/** Answer every assistant send with a canned reply; return the bodies sent. */
async function interceptSends(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route("**/assistant/conversations/*/messages", async (route) => {
    const req: Request = route.request();
    if (req.method() !== "POST") return route.continue();
    sent.push(req.postDataJSON() as Sent);
    const events = [
      { type: "text", text: "ok" },
      { type: "done", messageId: `m-${sent.length}`, content: "ok", toolCalls: [] },
    ];
    await route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
    });
  });
  return sent;
}

function drawer(page: Page) {
  return page.getByRole("complementary", { name: "assistant drawer" });
}

/** Clicks before hydration are dropped, so retry until the drawer is there. */
async function openAssistant(page: Page) {
  await expect(async () => {
    await page.getByRole("button", { name: "Open assistant" }).click();
    await expect(drawer(page)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

async function closeAssistant(page: Page) {
  await drawer(page).getByRole("button", { name: "Close drawer" }).click();
  await expect(drawer(page)).toBeHidden();
}

async function send(page: Page, sent: Sent[], text: string): Promise<Sent> {
  const box = drawer(page).getByPlaceholder(/type a message/i);
  await expect(box).toBeEnabled({ timeout: 20_000 });
  const before = sent.length;
  await box.fill(text);
  await box.press("Enter");
  await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(before + 1);
  // Let the canned reply settle so the next send isn't refused as "busy".
  await expect(drawer(page).getByText("ok", { exact: true }).last()).toBeVisible();
  return sent[before];
}

/** Open the seeded card on the Kanban board, return its id, close it. */
async function openAndCloseCard(page: Page): Promise<string> {
  const card = page.locator('[data-testid^="kanban-card-"]', { hasText: CARD_TITLE }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  const id = (await card.getAttribute("data-testid"))!.replace("kanban-card-", "");
  await expect(async () => {
    await card.click();
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  return id;
}

/** In-app navigation (a reload would wipe the client store), by the board tab. */
async function clickBoardTab(page: Page, slug: string) {
  const href = `${BOARDS}/${slug}`;
  await expect(async () => {
    await page.locator(`a[href="${href}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`${href}(\\?|$)`), { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await page.waitForSelector("main");
}

test.describe("assistant: page context", () => {
  test.beforeEach(async ({ signInAs }) => {
    await signInAs(EMAIL);
  });
  // Specs that switch the query language leave it off (`resetQueryLanguage`),
  // so each test that depends on it says which it wants; put it back after.
  test.afterAll(async ({ browser }) => {
    await resetQueryLanguage(browser);
  });

  test("sends the open project, board, last-opened card and board filters as ids; navigation clears the card", async ({ page }) => {
    test.setTimeout(120_000);
    const sent = await interceptSends(page);
    // With the query language on (the default for an org), the board's filter is a query.
    await setQueryLanguage(page.request, true);
    // The chip's "1 filter" comes from the board's query check (query-language,
    // then schema, then validate, one after another). On a slow dev server that
    // chain can outlast a 5 s expect, so wait for the check before going on.
    const validated = page.waitForResponse((r) => r.url().includes("/cql/validate") && r.ok(), { timeout: 60_000 });
    await page.goto(`${BOARDS}/kanban?cql=${encodeURIComponent('status = "To Do"')}`);
    await page.waitForSelector("main", { timeout: 30_000 });
    await validated;
    const itemId = await openAndCloseCard(page);
    expect(itemId).toMatch(UUID);

    await openAssistant(page);
    const chip = drawer(page).getByTestId("page-context-chip");
    await expect(chip).toContainText("Board Gallery");
    await expect(chip).toContainText("Kanban");
    await expect(chip).toContainText("(last opened)");
    await expect(chip).toContainText("1 filter");

    const first = await send(page, sent, "move this to done");
    const ctx = first.context!;
    expect(ctx.projectId).toMatch(UUID);
    expect(ctx.boardId).toMatch(UUID);
    expect(ctx.workItemId).toBe(itemId);
    expect(ctx.page).toBe("board");
    expect(ctx.filters).toEqual({ statusKeys: ["todo"] });
    // Ids only: no names, titles or query text in what is sent.
    const raw = JSON.stringify(ctx);
    for (const text of ["Board Gallery", "Kanban", CARD_TITLE, "To Do", "status ="]) expect(raw).not.toContain(text);

    // Leave the board and come back: the card opened earlier is no longer "this".
    await clickBoardTab(page, "table");
    await clickBoardTab(page, "kanban");
    await expect(drawer(page).getByTestId("page-context-chip")).not.toContainText("(last opened)");
    const second = await send(page, sent, "and this?");
    expect(second.context!.projectId).toBe(ctx.projectId);
    expect(second.context!.workItemId).toBeUndefined();
  });

  test("the × drops one part; the off switch survives closing the drawer", async ({ page }) => {
    test.setTimeout(120_000);
    const sent = await interceptSends(page);
    await page.goto(`${BOARDS}/kanban`);
    await page.waitForSelector("main", { timeout: 30_000 });
    await openAndCloseCard(page);
    await openAssistant(page);

    await drawer(page).getByRole("button", { name: /^Don't use #\d+ \(last opened\)$/ }).click();
    const one = await send(page, sent, "hello");
    expect(one.context!.workItemId).toBeUndefined();
    expect(one.context!.projectId).toMatch(UUID);

    await drawer(page).getByRole("button", { name: "Turn page context off" }).click();
    await closeAssistant(page);
    await openAssistant(page);
    await expect(drawer(page).getByTestId("page-context-chip")).toContainText("Page context off");
    const two = await send(page, sent, "hello again");
    expect(two.context).toBeUndefined();

    // Leave it on for the next test (the switch is remembered in the browser).
    await drawer(page).getByRole("button", { name: "Turn page context on" }).click();
    await expect(drawer(page).getByTestId("page-context-chip")).toContainText("Using:");
  });

  test("with the drawer closed while browsing, the project is sent and a card from another page is not", async ({ page }) => {
    test.setTimeout(120_000);
    const sent = await interceptSends(page);
    await page.goto(`${BOARDS}/kanban`);
    await page.waitForSelector("main", { timeout: 30_000 });
    await openAndCloseCard(page);
    await clickBoardTab(page, "table");

    await openAssistant(page);
    const msg = await send(page, sent, "what is here?");
    expect(msg.context!.projectId).toMatch(UUID);
    expect(msg.context!.boardId).toMatch(UUID);
    expect(msg.context!.workItemId).toBeUndefined();
  });

  test("with the query language off, the classic filter bar's filters are sent as ids", async ({ page }) => {
    test.setTimeout(120_000);
    const sent = await interceptSends(page);
    await setQueryLanguage(page.request, false);
    await page.goto(`${BOARDS}/kanban?status=todo`);
    await page.waitForSelector("main", { timeout: 30_000 });
    await openAssistant(page);
    await expect(drawer(page).getByTestId("page-context-chip")).toContainText("1 filter");
    const msg = await send(page, sent, "what are these?");
    expect(msg.context!.filters).toEqual({ statusKeys: ["todo"] });
  });
});
