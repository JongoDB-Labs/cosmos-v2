import { test, expect } from "./fixtures/auth";
import { openIssues, resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * E2E journey — create a board. From the seeded project's board template
 * gallery (/projects/TEST/boards/new), pick the "Kanban Board" template; the
 * card click POSTs and redirects to the new board. Exercises auth + the
 * template gallery + the board create mutation + the redirect.
 *
 * Needs the seeded "TEST" project (prisma/seed/test-fixtures.ts). Mutating →
 * verified in CI; non-mutating selector path validated locally. Re-runs create
 * additional same-named boards, so the assertion is the redirect URL (a unique
 * board UUID), never the tab name.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";
const PROJECT_KEY = process.env.E2E_PROJECT_KEY ?? "test"; // seeded "TEST"

test.describe("journey — create board", () => {
  test("pick a Kanban template: redirects to the new board", async ({
    page,
    signInAs,
  }) => {
    test.setTimeout(60_000);
    await signInAs(EMAIL);

    await page.goto(`/${ORG}/projects/${PROJECT_KEY}/boards/new`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector("main", { timeout: 20_000 });

    // Template cards appear after the built-in templates fetch resolves.
    const kanban = page.getByRole("button", { name: /kanban board/i }).first();
    await expect(kanban).toBeVisible({ timeout: 20_000 });
    await kanban.click();

    // The click is the submit → router.push to the new board's human-readable
    // slug URL — the "Kanban Board" template slugifies to `kanban-board`
    // (with a -N suffix if one already exists), NOT a UUID and NOT /boards/new.
    await expect(page).toHaveURL(/\/projects\/[^/]+\/boards\/kanban-board(-\d+)?$/i, {
      timeout: 25_000,
    });
  });

  // USMCPO-102: `/boards/new` is the new-board page, a static route that wins
  // over `[boardId]`. A board named "New" used to get the slug `new`, so its
  // tab opened the template gallery, never the board. It now gets `new-2`.
  //
  // In a fresh project of its own: on broken code a leftover `new` board in a
  // shared project would make this one `new-2`, which opens, and the test
  // would pass anyway.
  test.describe(() => {
    test.afterAll(async ({ browser }) => {
      await resetQueryLanguage(browser);
    });

    test("a board named \"New\" opens from its tab, not the new-board page", async ({ page, signInAs, baseURL }) => {
      test.setTimeout(120_000);
      const headers = { Origin: baseURL ?? "http://localhost:3000" };
      await signInAs(EMAIL);
      await setQueryLanguage(page.request, true);
      const body = async <T,>(r: { json(): Promise<unknown> }) => {
        const j = (await r.json()) as { data?: T } & T;
        return (j.data ?? j) as T;
      };
      const org = (await body<{ id: string; slug: string }[]>(await page.request.get("/api/v1/orgs"))).find(
        (o) => o.slug === ORG,
      )!;
      const key = `NB${Date.now().toString().slice(-6)}`;
      const made = await page.request.post(`/api/v1/orgs/${org.id}/projects`, {
        data: { name: `New board slug ${key}`, key },
        headers,
      });
      expect(made.ok(), await made.text()).toBe(true);
      const projectId = (await body<{ id: string }>(made)).id;
      try {
        // A fresh project has no items; the Table board shows this one.
        const title = `Reserved slug item ${key}`;
        const item = await page.request.post(`/api/v1/orgs/${org.id}/projects/${projectId}/work-items`, {
          data: { title, columnKey: "todo" },
          headers,
        });
        expect(item.ok(), await item.text()).toBe(true);

        await openIssues(page, { cql: `project = ${key}`, mode: "advanced" });
        await expect(page.getByRole("cell", { name: title })).toBeVisible({ timeout: 20_000 });

        const save = page.getByRole("button", { name: "Save as board" });
        await expect(save).toBeEnabled({ timeout: 10_000 });
        await save.click();
        const dialog = page.getByRole("dialog", { name: "Save as board" });
        await dialog.getByLabel("Board name").fill("New");
        await dialog.getByRole("combobox", { name: "Target project" }).click();
        await page.getByRole("option", { name: new RegExp(`^${key} ·`) }).click();
        // A Table: a Kanban created this way has no columns yet.
        await dialog.getByRole("combobox", { name: "Board type" }).click();
        await page.getByRole("option", { name: /^Table/ }).click();
        const created = page.waitForResponse(
          (r) => r.request().method() === "POST" && r.url().endsWith(`/projects/${projectId}/boards`),
        );
        await dialog.getByRole("button", { name: "Create board" }).click();
        const createdRes = await created;
        expect(createdRes.ok()).toBe(true);
        const boardId = (await body<{ id: string }>(createdRes)).id;

        const boardUrl = new RegExp(`/projects/${key}/boards/new-2$`);
        const gallery = page.getByRole("heading", { name: "New Board", exact: true }); // the template gallery
        const row = page.getByRole("cell", { name: title });
        await expect(page).toHaveURL(boardUrl, { timeout: 20_000 });
        await expect(row).toBeVisible({ timeout: 20_000 });
        await expect(gallery).toHaveCount(0);

        // Open the project's other board first (it has no slug, so its URL is
        // its id), then come back through the "New" tab. Exact names: the tab
        // bar also has a "New Board" link to /boards/new.
        await page.getByRole("link", { name: "Board", exact: true }).click();
        await expect(page).toHaveURL(/\/boards\/[0-9a-f-]{36}$/i, { timeout: 20_000 });
        await expect(page.getByText(title).first()).toBeVisible({ timeout: 20_000 }); // its own view, with the item
        await expect(row).toHaveCount(0); // a Kanban card, not a Table cell
        await page.getByRole("link", { name: "New", exact: true }).click();
        await expect(page).toHaveURL(boardUrl, { timeout: 20_000 });
        await expect(row).toBeVisible({ timeout: 20_000 });
        await expect(gallery).toHaveCount(0);

        // The board's id redirects to the same address.
        await page.goto(`/${ORG}/projects/${key}/boards/${boardId}`);
        await expect(page).toHaveURL(boardUrl, { timeout: 20_000 });
        await expect(row).toBeVisible({ timeout: 20_000 });
      } finally {
        await page.request.delete(`/api/v1/orgs/${org.id}/projects/${projectId}`, { headers });
      }
    });
  });
});
