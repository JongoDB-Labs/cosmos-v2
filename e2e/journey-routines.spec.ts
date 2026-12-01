import { test, expect } from "./fixtures/auth";
import { resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * Assistant routines: create a "Possible duplicates" routine for one project,
 * press Run now, see the near-identical pair it found, and mark it "Not a
 * duplicate" so it leaves the list at once (filtered on display, no new run).
 *
 * e2e sets JOBS_DISABLED, so the schedule never fires here: Run now drives the
 * same run. The bell notification, the stale check, the schedule, and who a
 * run acts as are covered against a real database in
 * src/lib/routines/routines.db.test.ts.
 *
 * Routines run on the query language, and the query-language specs leave it
 * off for test-org when they finish, so this spec turns it on and back off.
 */
test.describe("Assistant routines", () => {
  test.afterAll(async ({ browser }) => {
    await resetQueryLanguage(browser);
  });

  test("create a duplicates routine, run it, see the pair, dismiss it", async ({ page, signInAs, baseURL }) => {
    test.setTimeout(120_000);
    const base = baseURL ?? "http://localhost:3000";
    await signInAs("alice@test.local");
    await setQueryLanguage(page.request, true);

    const orgs = await (await page.request.get("/api/v1/orgs")).json();
    const org = ((orgs.data ?? orgs) as { id: string; slug: string }[]).find((o) => o.slug === "test-org")!;
    const projects = await (await page.request.get(`/api/v1/orgs/${org.id}/projects`)).json();
    const project = ((projects.data ?? projects) as { id: string; key: string }[]).find((p) => p.key === "TEST")!;

    const tag = `Zq${Date.now().toString(36)}`;
    const titleA = `${tag} checkout totals ignore coupon codes`;
    const titleB = `${tag} checkout totals ignore the coupon codes`;
    for (const title of [titleA, titleB]) {
      const r = await page.request.post(`/api/v1/orgs/${org.id}/projects/${project.id}/work-items`, {
        data: { title, columnKey: "todo" },
        headers: { Origin: base },
      });
      expect(r.ok(), await r.text()).toBe(true);
    }

    await page.goto(`/${org.slug}/assistant/routines`);
    await page.getByRole("button", { name: "New routine" }).click();
    const dialog = page.getByRole("dialog", { name: "New routine" });
    await expect(dialog).toBeVisible();
    const name = `Duplicates ${tag}`;
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("combobox", { name: "Projects" }).click();
    await page.getByRole("option", { name: /^TEST · / }).click();
    await dialog.getByRole("heading", { name: "New routine" }).click();
    await expect(dialog.getByText(/^Next: /)).toBeVisible();
    await dialog.getByRole("button", { name: "Create routine" }).click();
    await expect(dialog).toBeHidden({ timeout: 10_000 });

    const card = page.getByRole("list", { name: "Routines" }).getByRole("listitem", { name });
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card.getByText(/1 project/)).toBeVisible();
    await card.getByRole("button", { name: "Run now" }).click();

    const findings = card.getByRole("region", { name: `Findings for ${name}` });
    const pair = findings.getByRole("listitem").filter({ hasText: titleA });
    await expect(pair).toBeVisible({ timeout: 20_000 });
    await expect(pair).toContainText(titleB);
    await pair.getByRole("button", { name: /^Not a duplicate:/ }).click();
    await expect(pair).toBeHidden({ timeout: 10_000 });

    // Tidy up: the routine (the items stay, like other specs' items).
    const list = await (await page.request.get(`/api/v1/orgs/${org.id}/routines`)).json();
    for (const r of list.routines as { id: string; name: string }[]) {
      if (r.name === name) await page.request.delete(`/api/v1/orgs/${org.id}/routines/${r.id}`, { headers: { Origin: base } });
    }
  });
});
