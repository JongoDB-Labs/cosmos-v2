import { test, expect } from "./fixtures/auth";
import { openIssues, resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * Boards on the query language (query design §12.1, §14.3): save an Issues
 * query as a board, the board opens with that query as its scope, the bar
 * narrows within it, and Clear returns to the scope.
 *
 * The seeded FAL project has three items: "Falcon radar upgrade", "Falcon
 * telemetry pipeline" and "Falcon SSO integration", all MEDIUM.
 */
test.describe("Boards — query language", () => {
  test.afterAll(async ({ browser }) => {
    await resetQueryLanguage(browser);
  });

  test("save as board → the board's scope applies → narrow it → Clear returns to the scope", async ({ page, signInAs, baseURL }) => {
    test.setTimeout(120_000);
    const base = baseURL ?? "http://localhost:3000";
    const name = `Radar board ${Date.now()}`;
    await signInAs("alice@test.local");
    await setQueryLanguage(page.request, true);
    await openIssues(page, { cql: 'project = FAL AND summary ~ "radar"', mode: "advanced" });
    await expect(page.getByRole("cell", { name: "Falcon radar upgrade" })).toBeVisible({ timeout: 20_000 });

    // Save it as a board in FAL.
    const save = page.getByRole("button", { name: "Save as board" });
    await expect(save).toBeEnabled({ timeout: 10_000 });
    await save.click();
    const dialog = page.getByRole("dialog", { name: "Save as board" });
    await dialog.getByLabel("Board name").fill(name);
    await dialog.getByRole("combobox", { name: "Target project" }).click();
    await page.getByRole("option", { name: /^FAL/ }).click();
    // A Table: a Kanban created this way has no columns yet (POST /boards seeds none).
    await dialog.getByRole("combobox", { name: "Board type" }).click();
    await page.getByRole("option", { name: /^Table/ }).click();
    await dialog.getByRole("button", { name: "Create board" }).click();
    await expect(page).toHaveURL(/\/projects\/FAL\/boards\//, { timeout: 20_000 });
    const boardUrl = page.url();

    // The board's scope is the saved query (its project pin dropped), and only its card shows.
    await expect(page.getByText('This board shows summary ~ "radar"')).toBeVisible({ timeout: 20_000 });
    const card = (title: string) => page.getByRole("cell", { name: title });
    await expect(card("Falcon radar upgrade")).toBeVisible({ timeout: 20_000 });
    await expect(card("Falcon telemetry pipeline")).toBeHidden();

    // Narrow within it from the bar: nothing is HIGH.
    await page.goto(`${boardUrl}?cql=${encodeURIComponent("priority = HIGH")}&mode=advanced`);
    await expect(page.getByText('This board shows summary ~ "radar"')).toBeVisible({ timeout: 20_000 });
    await expect(card("Falcon radar upgrade")).toBeHidden({ timeout: 20_000 });

    // Clear (an icon in the query box, on a board) returns to the board's
    // scope, not to every item in the project.
    await page.getByRole("button", { name: "Clear search and filters" }).click();
    await expect(card("Falcon radar upgrade")).toBeVisible({ timeout: 20_000 });
    await expect(card("Falcon SSO integration")).toBeHidden();
    expect(new URL(page.url()).searchParams.get("cql")).toBeNull();

    // Tidy up: delete the board.
    const orgs = await (await page.request.get("/api/v1/orgs")).json();
    const org = ((orgs.data ?? orgs) as { id: string; slug: string }[]).find((o) => o.slug === "test-org")!;
    const projects = await (await page.request.get(`/api/v1/orgs/${org.id}/projects`)).json();
    const fal = ((projects.data ?? projects) as { id: string; key: string }[]).find((p) => p.key === "FAL")!;
    const boards = await (await page.request.get(`/api/v1/orgs/${org.id}/projects/${fal.id}/boards`)).json();
    const mine = ((boards.data ?? boards) as { id: string; name: string }[]).find((b) => b.name === name);
    if (mine) await page.request.delete(`/api/v1/orgs/${org.id}/projects/${fal.id}/boards/${mine.id}`, { headers: { Origin: base } });
  });

  // `blocked` is settled by the server from links, which change no work item:
  // the board hears of them only through the live link events (USMCPO-78). A
  // Table, because it has no live refresh of its own.
  test("blocked = true follows a link added and removed elsewhere, without a reload", async ({ page, signInAs, baseURL }) => {
    test.setTimeout(120_000);
    const headers = { Origin: baseURL ?? "http://localhost:3000" };
    await signInAs("alice@test.local");
    await setQueryLanguage(page.request, true);
    const list = async <T,>(path: string) => {
      const body = await (await page.request.get(path)).json();
      return (body.data ?? body) as T[];
    };
    const org = (await list<{ id: string; slug: string }>("/api/v1/orgs")).find((o) => o.slug === "test-org")!;
    const fal = (await list<{ id: string; key: string }>(`/api/v1/orgs/${org.id}/projects`)).find((p) => p.key === "FAL")!;
    const api = `/api/v1/orgs/${org.id}/projects/${fal.id}`;
    const items = await list<{ id: string; title: string }>(`${api}/work-items`);
    const idOf = (title: string) => items.find((i) => i.title === title)!.id;

    const made = await page.request.post(`${api}/boards`, { data: { name: `Blocked board ${Date.now()}`, type: "TABLE" }, headers });
    expect(made.ok(), await made.text()).toBe(true);
    const madeBody = await made.json();
    const board = (madeBody.data ?? madeBody) as { id: string; slug: string };
    let linkId: string | null = null;
    try {
      // Both before the link is added, or its event could be missed, or the
      // board's first answer could already hold it.
      const stream = page.waitForResponse((r) => /\/orgs\/[^/]+\/events(\?|$)/.test(r.url()), { timeout: 60_000 });
      const firstAnswer = page.waitForResponse((r) => r.url().endsWith("/work-items/query"), { timeout: 60_000 });
      await page.goto(`/test-org/projects/FAL/boards/${board.slug}?cql=${encodeURIComponent("blocked = true")}&mode=advanced`);
      await stream;
      await (await firstAnswer).finished();
      const card = page.getByRole("cell", { name: "Falcon radar upgrade" });
      await expect(card).toBeHidden();

      const linked = await page.request.post(`${api}/work-item-links`, {
        data: { sourceItemId: idOf("Falcon telemetry pipeline"), targetItemId: idOf("Falcon radar upgrade"), type: "BLOCKS" },
        headers,
      });
      expect(linked.ok(), await linked.text()).toBe(true);
      const linkedBody = await linked.json();
      linkId = (linkedBody.data ?? linkedBody).id as string;
      await expect(card).toBeVisible({ timeout: 15_000 });

      expect((await page.request.delete(`${api}/work-item-links/${linkId}`, { headers })).ok()).toBe(true);
      linkId = null;
      await expect(card).toBeHidden({ timeout: 15_000 });
    } finally {
      if (linkId) await page.request.delete(`${api}/work-item-links/${linkId}`, { headers });
      await page.request.delete(`${api}/boards/${board.id}`, { headers });
    }
  });
});
