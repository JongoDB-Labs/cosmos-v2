import { test, expect } from "./fixtures/auth";
import type { Browser, Locator, Page } from "@playwright/test";

/**
 * USMCPO-116 — changes made in the Sprint board's Manage sheet show on the
 * board without a reload: rename and new dates, delete, complete (the
 * unfinished card moves), start. And a failed re-read keeps the board under
 * the shared "Couldn't refresh" toast until the next good one.
 *
 * Runs twice, Classic and Team layout, each in its own project seeded through
 * the v1 API as Alice. Serial within a layout: each step builds on the last.
 * Mutating; runs in the CI e2e job. The org-wide query-mode switch is left
 * alone (other specs flip it): the board's own sprint list is checked where
 * the board shows it, the filter bar's interval choice with query mode off, the
 * scope line (`sprint = "…"`, or "Showing <sprint>" in Team layout) with it
 * on. Each run says which one it saw.
 *
 * Team layout's strip (USMCPO-109 B3) is one sprint button in the <h2> that
 * opens a "Sprints" popover holding the pills and "Manage"; it shows "Day X of
 * Y" and a bar instead of "N days left". The helpers below go through it.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const STALE_TOAST = "Couldn't refresh. Showing the last loaded data.";
/** The project's work-items LIST only: not `/work-items/:id`, not `/work-item-links`. */
const itemsListOf = (projectId: string) => (u: URL) => u.pathname.endsWith(`/projects/${projectId}/work-items`);

type Json = Record<string, unknown>;
const unwrap = <T>(body: unknown): T =>
  (body && typeof body === "object" && !Array.isArray(body) && "data" in body ? (body as { data: T }).data : body) as T;

let origin = "http://localhost:3000";
async function signedIn(browser: Browser, baseURL: string | undefined, email: string): Promise<Page> {
  const base = baseURL ?? origin;
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  const r = await page.request.post(`${base}/api/testenv/sign-in`, { data: { email }, headers: { Origin: base } });
  if (!r.ok()) throw new Error(`sign-in ${email}: ${r.status()}`);
  return page;
}
async function api<T = Json>(page: Page, method: string, url: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url, { method, data, headers: { Origin: origin } });
  if (!res.ok()) throw new Error(`${method} ${url}: ${res.status()} ${await res.text()}`);
  return unwrap<T>(await res.json().catch(() => null));
}

const DAY = 24 * 3600 * 1000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
const FMT = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const range = (a: string, b: string) => `${FMT.format(new Date(a))} – ${FMT.format(new Date(b))}`;

for (const layout of ["Classic", "Team layout"] as const) {
  test.describe(`Sprint board: Manage changes show without a reload (${layout})`, () => {
    test.describe.configure({ mode: "serial" });

    const KEY = `MR${layout === "Classic" ? "C" : "T"}${STAMP}`;
    let page: Page;
    let P = "";
    let projectId = "";
    let boardUrl = "";
    const ids: Record<string, string> = {};
    const S1 = { start: iso(-3), end: iso(10) };
    const S1_NEW = { start: iso(-2), end: iso(12) };
    // Sprint 2 starts after Sprint 1 and ends in the future, so once started
    // it shows "N days left".
    const S2 = { start: iso(11), end: iso(25) };
    const S3 = { start: iso(26), end: iso(40) };
    const DONE_TITLE = `MR ${STAMP} done`;
    const OPEN_TITLE = `MR ${STAMP} unfinished`;

    test.beforeAll(async ({ browser, baseURL }) => {
      test.setTimeout(180_000);
      origin = baseURL ?? origin;
      page = await signedIn(browser, baseURL, "alice@test.local");
      const orgs = await api<{ id: string; slug: string }[]>(page, "GET", "/api/v1/orgs");
      const orgId = orgs.find((o) => o.slug === ORG)!.id;
      const project = await api<{ id: string }>(page, "POST", `/api/v1/orgs/${orgId}/projects`, {
        name: `Manage refresh ${layout} ${STAMP}`,
        key: KEY,
      });
      projectId = project.id;
      P = `/api/v1/orgs/${orgId}/projects/${project.id}`;
      if (layout === "Team layout") await api(page, "PUT", P, { settings: { teamLayout: true } });
      const board = await api<{ id: string; slug: string; columns?: { key: string; category: string }[] }>(
        page, "POST", `${P}/boards`, { name: "Sprint board", type: "SCRUM" },
      );
      const full = await api<{ columns: { key: string; category: string }[] }>(page, "GET", `${P}/boards/${board.id}`);
      const doneKey = full.columns.find((c) => c.category === "DONE")!.key;
      const todoKey = full.columns.find((c) => c.category === "TODO")!.key;
      boardUrl = `/${ORG}/projects/${KEY}/boards/${board.slug}`;
      const sprint = async (name: string, d: { start: string; end: string }) =>
        (await api<{ id: string }>(page, "POST", `${P}/intervals`, {
          name, intervalKind: "SPRINT", startDate: new Date(d.start).toISOString(), endDate: new Date(d.end).toISOString(),
        })).id;
      ids.s1 = await sprint("Sprint 1", S1);
      ids.s2 = await sprint("Sprint 2", S2);
      ids.s3 = await sprint("Sprint 3", S3);
      const started = await api<{ status: string }>(page, "PUT", `${P}/intervals/${ids.s1}`, { status: "ACTIVE" });
      if (started.status !== "ACTIVE") throw new Error(`Sprint 1 did not start: ${started.status}`);
      ids.done = (await api<{ id: string }>(page, "POST", `${P}/work-items`, { title: DONE_TITLE, intervalId: ids.s1, columnKey: doneKey })).id;
      ids.open = (await api<{ id: string }>(page, "POST", `${P}/work-items`, { title: OPEN_TITLE, intervalId: ids.s1, columnKey: todoKey })).id;
    });

    test.afterAll(async () => {
      if (P && layout === "Team layout") await api(page, "PUT", P, { settings: { teamLayout: false } }).catch(() => undefined);
      await page?.context().close();
    });

    const team = layout === "Team layout";
    const card = (id: string) => page.getByTestId(`kanban-card-${id}`);
    /** The strip's sprint heading (a CSS locator: the open sheet makes the board inert).
     *  Team layout: the <h2> holding the sprint button with that title. */
    const stripHeading = (name: string) =>
      team
        ? page.locator("h2").filter({ has: page.locator(`button[title="${name}"]`) })
        : page.locator(`h2[title="${name}"]`);
    /** Team layout: the strip's sprint button and its popover. */
    const stripButton = () => page.locator("h2 > button[title]").first();
    const stripPopup = () => page.getByRole("dialog", { name: "Sprints" });
    /** Where the pills are: the page (classic) or the opened popover (Team layout). */
    async function pills(): Promise<Page | Locator> {
      if (!team) return page;
      await expect(async () => {
        if (!(await stripPopup().isVisible())) await stripButton().click();
        await expect(stripPopup()).toBeVisible({ timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
      return stripPopup();
    }
    /** An interval's card in the Manage sheet. */
    const manageCard = (name: string) =>
      page.locator("div.bg-card").filter({ has: page.locator("h4", { hasText: new RegExp(`^${name}$`) }) });
    /** Any open dialog: the Manage sheet, or one opened from it. */
    const anyDialog = () => page.getByRole("dialog");
    async function openManage() {
      const sheetCard = page.locator("h4", { hasText: /^Sprint/ }).first();
      if (team) {
        // Manage sits in the strip's popover; picking it closes the popover.
        await expect(async () => {
          if (!(await sheetCard.isVisible())) {
            if (!(await stripPopup().isVisible())) await stripButton().click();
            await stripPopup().getByRole("button", { name: /Manage/ }).click({ timeout: 5_000 });
          }
          await expect(sheetCard).toBeVisible({ timeout: 5_000 });
        }).toPass({ timeout: 30_000 });
        return;
      }
      // Under a slow `next dev` a click can land before hydration and be
      // dropped: click again only while no sheet is open (a second click on an
      // open sheet would hit its overlay and close it).
      await expect(async () => {
        if ((await anyDialog().count()) === 0) await page.getByRole("button", { name: /Manage/ }).click();
        await expect(anyDialog().first()).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 30_000 });
      await expect(page.locator("h4", { hasText: /^Sprint/ }).first()).toBeVisible({ timeout: 30_000 });
    }
    async function closeManage() {
      await expect(async () => {
        if ((await anyDialog().count()) > 0) await page.keyboard.press("Escape");
        await expect(anyDialog()).toHaveCount(0, { timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
    }
    async function rename(from: string, to: string, dates?: { start: string; end: string }) {
      await manageCard(from).getByRole("button", { name: "Edit interval" }).click();
      const name = page.getByLabel(/^Name$/);
      await name.fill(to);
      if (dates) {
        await page.getByLabel(/start date/i).fill(dates.start);
        await page.getByLabel(/end date/i).fill(dates.end);
      }
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0, { timeout: 15_000 });
    }
    let queryMode = false;
    /** Query mode's scope line. Team layout names a sprint-only scope
     *  ("Showing <sprint>", USMCPO-109 B2); classic shows the raw query. */
    const scopeLineFor = (name: string) =>
      page.getByText(team ? `Showing ${name}` : `sprint = "${name}"`, { exact: true });
    /** The board's own sprint list names this sprint as its scope. */
    async function boardScopeSays(name: string) {
      if (queryMode) {
        await expect(scopeLineFor(name)).toBeVisible({ timeout: 30_000 });
        return;
      }
      const more = page.getByRole("button", { name: /More filters/ });
      if (await more.isVisible()) await more.click();
      await expect(page.getByLabel("Filter by interval")).toContainText(name, { timeout: 30_000 });
    }

    test("open the board: the filter bar shows, and the page is never reloaded", async () => {
      test.setTimeout(120_000);
      await page.goto(boardUrl, { waitUntil: "domcontentloaded" });
      await expect(card(ids.open)).toBeVisible({ timeout: 60_000 });
      await expect(stripHeading("Sprint 1")).toBeVisible();
      // Which surface shows the board's sprint scope: the filter bar or (query mode) the scope line.
      const filterBar = page.getByRole("button", { name: /More filters|Fewer filters/ });
      const scopeLine = scopeLineFor("Sprint 1");
      await expect(filterBar.or(scopeLine).first()).toBeVisible({ timeout: 30_000 });
      queryMode = !(await filterBar.isVisible());
      test.info().annotations.push({ type: "board scope surface", description: queryMode ? "query mode: scope line" : "filter bar" });
      await boardScopeSays("Sprint 1");
      await page.evaluate(() => ((window as unknown as { __noReload?: boolean }).__noReload = true));
    });

    test("1. rename Sprint 1 and move its dates: the strip updates while the sheet is open, and the filter bar after", async () => {
      test.setTimeout(120_000);
      await openManage();
      const reread = page.waitForRequest((r) => r.method() === "GET" && itemsListOf(projectId)(new URL(r.url())), { timeout: 30_000 });
      await rename("Sprint 1", "Sprint One", S1_NEW);
      await reread;
      await expect(stripHeading("Sprint One")).toHaveCount(1, { timeout: 30_000 });
      await closeManage();
      await expect(stripHeading("Sprint One")).toBeVisible();
      await expect(page.getByRole("button", { name: "Sprint One", exact: true })).toBeVisible();
      await expect(page.getByText(range(S1_NEW.start, S1_NEW.end))).toBeVisible();
      await expect(page.getByText(range(S1.start, S1.end))).toHaveCount(0);
      await boardScopeSays("Sprint One");
    });

    test("2. delete Sprint 3: its pill leaves the strip", async () => {
      test.setTimeout(120_000);
      await expect((await pills()).getByRole("button", { name: "Sprint 3", exact: true })).toBeVisible();
      await openManage();
      await manageCard("Sprint 3").getByRole("button", { name: "Delete interval" }).click();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(manageCard("Sprint 3")).toHaveCount(0, { timeout: 15_000 });
      await closeManage();
      await expect((await pills()).getByRole("button", { name: "Sprint 2", exact: true })).toBeVisible();
      await expect((await pills()).getByRole("button", { name: "Sprint 3", exact: true })).toHaveCount(0, { timeout: 30_000 });
      if (team) await closeManage(); // the popover
    });

    test("3. complete Sprint One into Sprint 2: it shows Completed, and the unfinished card moves", async () => {
      test.setTimeout(120_000);
      await openManage();
      await manageCard("Sprint One").getByRole("button", { name: /^Complete$/ }).click();
      await page.getByRole("button", { name: /^Continue$/ }).click();
      await page.getByRole("button", { name: /Complete interval/ }).click();
      // Decline the roll-over: the board stays on the sprint it shows (Q1).
      await page.getByRole("button", { name: "Not now" }).click({ timeout: 25_000 });
      await closeManage();
      await expect(stripHeading("Sprint One")).toBeVisible();
      await expect(stripHeading("Sprint One").locator("xpath=..").getByText("Completed", { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(card(ids.open)).toHaveCount(0, { timeout: 30_000 });
      await (await pills()).getByRole("button", { name: "Sprint 2", exact: true }).click();
      await expect(card(ids.open)).toBeVisible({ timeout: 30_000 });
    });

    test("4. start Sprint 2: Active, with days left (Team layout: the progress bar)", async () => {
      test.setTimeout(120_000);
      await openManage();
      await manageCard("Sprint 2").getByRole("button", { name: /^Start$/ }).click();
      await page.getByRole("button", { name: /^Start sprint$/ }).click();
      await expect(page.getByRole("button", { name: /^Start sprint$/ })).toHaveCount(0, { timeout: 25_000 });
      await closeManage();
      await expect(stripHeading("Sprint 2").locator("xpath=..").getByText("Active", { exact: true })).toBeVisible({ timeout: 30_000 });
      // Sprint 2 starts in the future, so Team layout shows the bar (0%) and
      // no "Day X of Y" yet; both appear only for an ACTIVE sprint.
      if (team) await expect(page.getByTestId("sprint-progress")).toBeVisible();
      else await expect(page.getByText(/\d+ days? left/)).toBeVisible();
    });

    test("a failed re-read keeps the board under the toast; the next good one clears it", async () => {
      test.setTimeout(120_000);
      let hits = 0;
      const match = itemsListOf(projectId);
      const fail = async (route: import("@playwright/test").Route) => {
        if (route.request().method() !== "GET") return route.fallback();
        hits += 1;
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated outage" }) });
      };
      await page.route(match, fail);
      try {
        await openManage();
        // A rename: the interval routes publish no realtime event, so only
        // the Manage re-read can raise this.
        await rename("Sprint 2", "Sprint Two");
        await expect(page.getByText(STALE_TOAST)).toBeVisible({ timeout: 30_000 });
        expect(hits).toBeGreaterThanOrEqual(1);
        // Wait out the app's one retry.
        let last = -1;
        await expect(async () => {
          const now = hits;
          const stable = now === last;
          last = now;
          expect(stable).toBe(true);
        }).toPass({ intervals: [2_000], timeout: 30_000 });
      } finally {
        await page.unroute(match, fail);
      }
      await expect(page.getByText(STALE_TOAST)).toBeVisible();
      await rename("Sprint Two", "Sprint Deux");
      await expect(page.getByText(STALE_TOAST)).toHaveCount(0, { timeout: 30_000 });
      await closeManage();
      await expect(stripHeading("Sprint Deux")).toBeVisible({ timeout: 30_000 });
      expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    });
  });
}
