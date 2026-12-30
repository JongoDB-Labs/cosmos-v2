import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";

/**
 * E2E journey — ⌘K, Enter, type, then Enter (a to-do) or ⌘Enter (logged as
 * done), with the keyboard only and without leaving the page. What was saved is
 * read back from the API. alice is an ADMIN in the seed, so she may Undo.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";

interface Item {
  id: string;
  title: string;
  columnKey: string;
  completedAt: string | null;
  actualStart: string | null;
  assigneeId: string | null;
  tags: string[];
  closeEvidenceNote: string | null;
}

/** ⌘K until the listener is mounted, then Enter on the first action. */
async function openForm(page: Page) {
  const search = page.getByPlaceholder(/Search everything/i);
  await expect(async () => {
    await page.keyboard.press("Control+k");
    await expect(search).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 30_000 });
  await page.keyboard.press("Enter");
  await expect(page.getByPlaceholder("Work item title…")).toBeFocused();
}

/** The item the create answered with, read back through the API. */
async function saveWith(page: Page, key: string, mash = 0): Promise<{ item: Item; url: string }> {
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/work-items")),
    page.keyboard.press(key),
  ]);
  // Pressed again and again while the palette is still closing.
  for (let i = 0; i < mash; i++) await page.keyboard.press("Enter", { delay: 10 });
  expect(res.status(), await res.text()).toBe(201);
  const url = `${res.url()}/${(await res.json()).id}`;
  return { item: await (await page.request.get(url)).json(), url };
}

test.describe("journey — quick log", () => {
  test("⌘Enter logs work as done now; Undo removes it", async ({ page, signInAs }) => {
    test.setTimeout(90_000);
    await signInAs(EMAIL);
    await page.goto(`/${ORG}/projects/TEST`, { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/boards\//, { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Done" }).or(page.getByText("Done", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    const before = page.url();
    const title = `Quick log ${Date.now()}`;

    await openForm(page);
    await page.keyboard.type(title);
    const pressed = Date.now();
    const { item, url } = await saveWith(page, "Control+Enter");
    const me = await (await page.request.get("/api/v1/me")).json();

    expect(item).toMatchObject({
      title,
      columnKey: "done",
      actualStart: null,
      assigneeId: me.id,
      tags: ["unplanned"],
      closeEvidenceNote: "Logged after the fact",
    });
    expect(Math.abs(Date.parse(item.completedAt!) - pressed)).toBeLessThan(5_000);

    // The page stayed, and the board on it shows the new card.
    await expect(page.getByText(/^Logged/)).toBeVisible();
    await expect(page.getByPlaceholder("Work item title…")).toBeHidden();
    expect(page.url()).toBe(before);
    await expect(page.getByText(title).first()).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText(/^Removed TEST-/)).toBeVisible();
    expect((await page.request.get(url)).status()).toBe(404);
    await expect(page.getByText(title)).toHaveCount(0, { timeout: 15_000 });
  });

  test("time at the end goes on the timesheet, and Undo takes it off again", async ({ page, signInAs }) => {
    test.setTimeout(90_000);
    await signInAs(EMAIL);
    await page.goto(`/${ORG}/projects/TEST`, { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/boards\//, { timeout: 30_000 });
    const title = `Quick log with time ${Date.now()}`;

    await openForm(page);
    await page.keyboard.type(`${title} 45m`);
    await expect(page.getByText("0.75 h today, billable")).toBeVisible();
    const { item, url } = await saveWith(page, "Control+Enter");
    expect(item.title).toBe(title);
    await expect(page.getByText(/^Logged/)).toContainText("with 0.75 h");

    const entries = async () => {
      const list = await (await page.request.get(url.replace(/projects\/.*/, "time-entries"))).json();
      return (list.data as { workItemId: string | null }[]).filter((e) => e.workItemId === item.id);
    };
    expect(await entries()).toMatchObject([{ hours: 0.75, billableType: "BILLABLE", description: title }]);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText(/^Removed TEST-\d+ and its time/)).toBeVisible();
    expect(await entries()).toHaveLength(0);
    expect((await page.request.get(url)).status()).toBe(404);
  });

  test("Enter creates a to-do, and pressing it repeatedly makes only one", async ({ page, signInAs }) => {
    test.setTimeout(90_000);
    await signInAs(EMAIL);
    await page.goto(`/${ORG}/projects/TEST`, { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/boards\//, { timeout: 30_000 });
    const title = `Quick to-do ${Date.now()}`;

    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/work-items")) posts.push(r.url());
    });
    await openForm(page);
    await page.keyboard.type(title);
    const { item, url } = await saveWith(page, "Enter", 15);
    expect(item).toMatchObject({ title, columnKey: "backlog", completedAt: null, tags: [], closeEvidenceNote: null });
    await expect(page.getByText(/^Created/)).toBeVisible();
    await expect(page.getByPlaceholder("Work item title…")).toBeHidden();

    // The next ⌘K starts from the list, not from a form the stray press opened.
    await page.keyboard.press("Control+k");
    await expect(page.getByPlaceholder(/Search everything/i)).toBeVisible();
    expect(posts).toHaveLength(1);
    await page.request.delete(url, { headers: { Origin: new URL(page.url()).origin } });
  });
});
