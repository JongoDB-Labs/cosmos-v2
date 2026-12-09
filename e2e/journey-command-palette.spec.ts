import { test, expect } from "./fixtures/auth";

/**
 * E2E journey — global command palette (⌘K / Ctrl+K). Open it, search a project
 * by name, and select the result to navigate to it. Read-only. Guards the
 * search fix (the API now returns the flat {id,type,name,url} shape the palette
 * consumes; previously it returned a grouped object → zero results).
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";
// The seeded project is named "Test Project" (key TEST); "Test" matches it.
const QUERY = process.env.E2E_SEARCH_QUERY ?? "Test";

test.describe("journey — command palette", () => {
  test("search a project and navigate to it from the palette", async ({
    page,
    signInAs,
  }) => {
    test.setTimeout(60_000);
    await signInAs(EMAIL);

    // Must be on an org-scoped route so the palette resolves the current org.
    await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("main", { timeout: 20_000 });

    // Open via the topbar "Search" button (the explicit control, visible at the
    // Desktop Chrome viewport) — avoids racing the ⌘K keydown listener's mount.
    await page
      .getByRole("button", { name: /search/i })
      .first()
      .click();
    const input = page.getByPlaceholder(/Search everything/i);
    await expect(input).toBeVisible({ timeout: 10_000 });

    await input.fill(QUERY);
    const result = page.getByRole("option").filter({ hasText: /Test Project/i }).first();
    await expect(result).toBeVisible({ timeout: 10_000 });
    await result.click();

    // Selecting a result router.pushes to its url (a project → its board).
    await expect(page).toHaveURL(/\/projects\//, { timeout: 10_000 });
  });

  test("reaches a Settings page by name and hides pages the role can't open", async ({
    page,
    signInAs,
  }) => {
    test.setTimeout(90_000);
    // bob is a MEMBER in the seed: he may open API Keys but not Finance.
    await signInAs("bob@test.local");
    await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("main", { timeout: 20_000 });

    const openPalette = async () => {
      await page.getByRole("button", { name: /search/i }).first().click();
      const input = page.getByPlaceholder(/Search everything/i);
      await expect(input).toBeVisible({ timeout: 10_000 });
      return input;
    };

    // Plain text, no ">": the Settings page is offered by name.
    let input = await openPalette();
    await input.fill("api keys");
    const apiKeys = page.getByRole("option", { name: /Settings › API Keys/ });
    await expect(apiKeys).toBeVisible({ timeout: 10_000 });
    await apiKeys.click();
    await expect(page).toHaveURL(new RegExp(`/${ORG}/settings/api-keys`), {
      timeout: 20_000,
    });
    // The page actually opened for this role (not the no-access screen).
    await expect(page.getByText("Your API keys")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("You don't have access")).toHaveCount(0);

    // Finance needs FINANCE_READ or ACCOUNTING_READ, which a MEMBER lacks.
    input = await openPalette();
    await input.fill(">fe");
    await expect(page.getByRole("option", { name: /Feedback/ })).toBeVisible({
      timeout: 10_000,
    });
    await input.fill(">finance");
    await expect(page.getByText(/No actions match/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("option").filter({ hasText: /Finance/ })).toHaveCount(0);
  });

  test("Enter on a short search opens the top search result, not a page", async ({
    page,
    signInAs,
  }) => {
    test.setTimeout(60_000);
    await signInAs(EMAIL);
    await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("main", { timeout: 20_000 });

    await page.getByRole("button", { name: /search/i }).first().click();
    const input = page.getByPlaceholder(/Search everything/i);
    await expect(input).toBeVisible({ timeout: 10_000 });

    // "roj" sits inside "Projects" but starts no page word, so no page may sit
    // above the search hits (on a substring match the Projects page would, and
    // Enter would open it).
    await input.fill("roj");
    await expect(page.getByRole("option").filter({ hasText: /Test Project/i }).first()).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("Pages", { exact: true })).toHaveCount(0);
    // The seeded project (key TEST) is the top row, so Enter must open it.
    await expect(page.getByRole("option").first()).toContainText(/Test Project/i);

    await input.press("Enter");
    await page.waitForURL((u) => u.pathname !== `/${ORG}`, { timeout: 10_000 });
    const path = new URL(page.url()).pathname;
    expect(path).not.toBe(`/${ORG}/projects`);
    expect(path).toMatch(new RegExp(`^/${ORG}/projects/TEST(/|$)`));
  });

  test("reaches Labels, Reports, Past timesheets and Time off by name", async ({
    page,
    signInAs,
  }) => {
    test.setTimeout(120_000);
    // bob is a MEMBER in the seed: ITEM_READ, ANALYTICS_READ and TIME_READ.
    await signInAs("bob@test.local");
    await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("main", { timeout: 20_000 });

    // The data calls each page makes on load, matched by exact path and query.
    const call = (tail: string, query: (q: URLSearchParams) => boolean) => (r: { url(): string; request(): { method(): string } }) => {
      const u = new URL(r.url());
      return (
        r.request().method() === "GET" &&
        u.pathname.startsWith("/api/v1/") &&
        u.pathname.endsWith(tail) &&
        query(u.searchParams)
      );
    };
    const pages = [
      {
        text: "labels",
        option: /Work Items › Labels/,
        path: "/work-items/labels",
        heading: "Labels",
        // No project picked: the org-wide list, no query.
        calls: [call("/labels", (q) => q.size === 0)],
      },
      { text: "reports", option: /Analytics › Reports/, path: "/analytics/reports", heading: "Reports", calls: [] },
      {
        text: "past timesheets",
        option: /Time Tracking › Past timesheets/,
        path: "/time-tracking/past",
        heading: "Past timesheets",
        calls: [call("/timesheets/periods", (q) => q.has("year"))],
      },
      {
        text: "time off",
        option: /Time Tracking › Time off/,
        path: "/time-tracking/time-off",
        heading: "Time off",
        calls: [
          call("/time-off", (q) => !q.has("scope")),
          call("/time-off/summary", (q) => q.has("year")),
        ],
      },
    ];

    for (const p of pages) {
      await page.getByRole("button", { name: /search/i }).first().click();
      const input = page.getByPlaceholder(/Search everything/i);
      await expect(input).toBeVisible({ timeout: 10_000 });
      await input.fill(p.text);
      // The exact page row, so a search hit with the same word can't stand in.
      const option = page.getByRole("option", { name: p.option });
      await expect(option, p.text).toBeVisible({ timeout: 10_000 });

      const responses = p.calls.map((m) => page.waitForResponse(m, { timeout: 30_000 }));
      await option.click();
      await expect(page).toHaveURL(new RegExp(`/${ORG}${p.path}$`), { timeout: 20_000 });
      await expect(page.getByRole("heading", { name: p.heading, exact: true })).toBeVisible({
        timeout: 20_000,
      });
      for (const r of await Promise.all(responses)) expect(r.status(), r.url()).toBe(200);
      await expect(page.getByText(/No access to/)).toHaveCount(0);
      await expect(page.getByText(/Couldn't load/)).toHaveCount(0);
    }
  });
});
