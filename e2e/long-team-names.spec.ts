import { test, expect } from "./fixtures/auth";
import { setQueryLanguage, resetQueryLanguage, openIssues } from "./fixtures/work-items-query";
import { checkList, inside, type PopupKind, type Rect } from "./fixtures/long-names";
import type { Browser, Locator, Page } from "@playwright/test";

/**
 * USMCPO-96 — long team names in the team pickers other than the header one
 * (USMCPO-88 fixed that). An 80-character name with no spaces (80 is the
 * team-name limit) must not stretch a closed picker past its box, the closed
 * picker shows the full name in its tooltip, and an open list shows it in full,
 * wrapped, inside the screen.
 *
 * A fresh project per run (`LT<stamp>`, Team layout off) with teams Alpha and
 * LONG, a KANBAN board, a sprint and one item of team Alpha, seeded through the
 * v1 API as Alice (org ADMIN).
 *
 * Two blocks, NOT serial (a failing test must not skip the rest): the query
 * language off (A, B, D, E, F: the classic filter bar) and on (C, G: saved
 * filters and chips need it). Each test sets its own start state.
 * Mutating; runs in the CI e2e job.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const LONG = "W".repeat(80);
const SIZES = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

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

let alice: Page;
let STAMP = "";
let KEY = "";
let P = "";
const ids: Record<string, string> = {};
let boardSlug = "";
let reviewSlug = "";
let sprintName = "";

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  origin = baseURL ?? origin;
  // A fresh key on every run: Playwright re-runs beforeAll in a new worker after a failure.
  STAMP = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 10)}`;
  KEY = `LT${STAMP}`;
  alice = await signedIn(browser, baseURL, "alice@test.local");
  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  ids.org = orgs.find((o) => o.slug === ORG)!.id;
  const project = await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${ids.org}/projects`, { name: `Long teams ${STAMP}`, key: KEY });
  ids.project = project.id;
  P = `/api/v1/orgs/${ids.org}/projects/${project.id}`;
  ids.alpha = (await api<{ id: string }>(alice, "POST", `${P}/teams`, { name: "Alpha" })).id;
  ids.long = (await api<{ id: string }>(alice, "POST", `${P}/teams`, { name: LONG })).id;
  const board = await api<{ id: string; slug: string }>(alice, "POST", `${P}/boards`, { name: `Kanban ${STAMP}`, type: "KANBAN" });
  boardSlug = board.slug;
  // H: a Review board that belongs to team LONG (its header shows the team chip).
  const review = await api<{ id: string; slug: string }>(alice, "POST", `${P}/boards`, { name: `Review ${STAMP}`, type: "SPRINT_REVIEW" });
  reviewSlug = review.slug;
  await api(alice, "PUT", `${P}/boards/${review.id}`, { teamId: ids.long });
  const day = 24 * 3600 * 1000;
  sprintName = `Sprint ${STAMP}`;
  ids.sprint = (
    await api<{ id: string }>(alice, "POST", `${P}/intervals`, {
      name: sprintName,
      intervalKind: "SPRINT",
      startDate: new Date(Date.now() - 3 * day).toISOString(),
      endDate: new Date(Date.now() + 10 * day).toISOString(),
    })
  ).id;
  ids.item = (await api<{ id: string }>(alice, "POST", `${P}/work-items`, { title: `LT ${STAMP} item`, columnKey: "todo", teamId: ids.alpha })).id;
});

test.afterAll(async () => {
  await alice?.context().close();
});

/** Open a picker's list. Under a slow `next dev` a click can land before hydration; click again only while closed. */
async function openList(page: Page, trigger: Locator, name: string) {
  const option = page.getByRole("option", { name, exact: true });
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await expect(option).toBeAttached({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
/** Escape closes the list and puts focus back on the trigger. */
async function closeList(page: Page, trigger: Locator, at: string) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect.soft(trigger, `${at}: focus back on the trigger`).toBeFocused();
}
const rect = (l: Locator): Promise<Rect> =>
  l.evaluate((e) => {
    const b = e.getBoundingClientRect();
    return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  });
/**
 * No scrolling box from `el`'s parent up to `root` (inclusive) is wider inside
 * than out: the dialog or sheet does not scroll sideways. Boxes that do not
 * clip are skipped (a dialog footer's negative margins overflow its form by
 * design).
 */
async function noSidewaysOverflow(el: Locator, rootSelector: string): Promise<string[]> {
  return el.evaluate((node, rootSelector) => {
    const root = node.closest(rootSelector);
    const bad: string[] = [];
    for (let e = node.parentElement; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      const clips = cs.overflowX !== "visible" || cs.overflowY !== "visible";
      if ((clips || e === root) && e.scrollWidth > e.clientWidth + 1)
        bad.push(`${e.tagName}.${(e.getAttribute("class") ?? "").slice(0, 60)} ${e.scrollWidth}>${e.clientWidth}`);
      if (e === root) break;
    }
    return bad;
  }, rootSelector);
}
async function listChecks(page: Page, trigger: Locator, kind: PopupKind, at: string, selected: boolean, size: { width: number; height: number }) {
  await openList(page, trigger, LONG);
  await checkList(page, { name: LONG, kind, at, selected, size });
  await closeList(page, trigger, at);
}

test.describe("long team names, query language off", () => {
  test.beforeAll(async () => {
    await setQueryLanguage(alice.request, false);
  });

  test("A. card detail Team: cut with a tooltip, list wraps (#1)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    const sheet = page.getByRole("dialog");
    const trigger = sheet.getByRole("combobox", { name: "Team", exact: true });
    for (const selected of [false, true]) {
      for (const size of SIZES) {
        const at = `${selected ? "long team picked" : "Alpha picked"}, ${size.width}px`;
        await api(page, "PUT", `${P}/work-items/${ids.item}`, { teamId: selected ? ids.long : ids.alpha });
        await page.setViewportSize(size);
        await page.goto(`/${ORG}/work-items?item=${ids.item}`, { waitUntil: "domcontentloaded" });
        await expect(trigger).toContainText(selected ? LONG : "Alpha", { timeout: 30_000 });
        if (selected) {
          await expect.soft(trigger.locator("span[title]"), `${at}: value tooltip`).toHaveAttribute("title", LONG);
          const t = await rect(trigger);
          const field = await rect(trigger.locator("xpath=.."));
          expect.soft(inside(t, field), `${at}: trigger inside its field ${JSON.stringify(t)} ${JSON.stringify(field)}`).toBe(true);
          expect.soft(await noSidewaysOverflow(trigger, "[role=dialog]"), `${at}: sheet does not scroll sideways`).toEqual([]);
        }
        await listChecks(page, trigger, "select", at, selected, size);
        if (!selected && size.width === SIZES[0].width) {
          // Picking through the UI saves it; the next pass starts from the API state anyway.
          await openList(page, trigger, LONG);
          const saved = page.waitForResponse((r) => r.url().includes(`/work-items/${ids.item}`) && r.request().method() === "PUT");
          await page.getByRole("option", { name: LONG, exact: true }).click();
          expect((await saved).ok()).toBe(true);
          await expect(trigger).toContainText(LONG);
          await expect.soft(trigger.locator("span[title]"), `${at}: value tooltip after picking`).toHaveAttribute("title", LONG);
        }
      }
    }
  });

  test("B. create dialog Team: tooltip, stays in the dialog (#2)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    for (const size of SIZES) {
      const at = `${size.width}px`;
      await page.setViewportSize(size);
      await page.goto(`/${ORG}/projects/${KEY}/boards/${boardSlug}`, { waitUntil: "domcontentloaded" });
      await expect(async () => {
        await page.getByRole("button", { name: "New work item" }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      const dialog = page.getByRole("dialog");
      const team = dialog.getByRole("combobox", { name: "Team", exact: true });
      await expect(team.locator("option", { hasText: LONG })).toHaveCount(1, { timeout: 30_000 });
      await team.selectOption({ label: LONG });
      await expect.soft(team, `${at}: select tooltip`).toHaveAttribute("title", LONG);
      expect.soft(inside(await rect(team), await rect(dialog)), `${at}: select inside the dialog`).toBe(true);
      expect.soft(await noSidewaysOverflow(team, "[role=dialog]"), `${at}: dialog does not scroll sideways`).toEqual([]);
      await page.keyboard.press("Escape");
    }
  });

  test("D. board filter bar Team: capped at 192px, list wraps (#4)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    const trigger = page.getByRole("combobox", { name: "Filter by team" });
    for (const selected of [false, true]) {
      for (const size of SIZES) {
        const at = `${selected ? "long team picked" : "All teams"}, ${size.width}px`;
        await page.setViewportSize(size);
        await page.goto(`/${ORG}/projects/${KEY}/boards/${boardSlug}${selected ? `?team=${ids.long}` : ""}`, { waitUntil: "domcontentloaded" });
        if (!selected) {
          // With no team filter set, Team is in the collapsed row.
          await expect(async () => {
            if (!(await trigger.isVisible())) await page.getByRole("button", { name: /more filters/i }).click();
            await expect(trigger).toBeVisible({ timeout: 2_000 });
          }).toPass({ timeout: 30_000 });
        }
        await expect(trigger).toContainText(selected ? LONG : "All teams", { timeout: 30_000 });
        if (selected) {
          const t = await rect(trigger);
          expect.soft(t.right - t.left, `${at}: trigger width <= 193px`).toBeLessThanOrEqual(193);
          expect.soft(t.right, `${at}: trigger inside the screen`).toBeLessThanOrEqual(size.width);
          await expect.soft(trigger.locator("span[title]"), `${at}: value tooltip`).toHaveAttribute("title", LONG);
        }
        await listChecks(page, trigger, "select", at, selected, size);
        if (!selected && size.width === SIZES[0].width) {
          await openList(page, trigger, LONG);
          await page.getByRole("option", { name: LONG, exact: true }).click();
          await expect.poll(() => new URL(page.url()).searchParams.get("team")).toBe(ids.long);
          await expect(trigger).toContainText(LONG);
        }
      }
    }
  });

  test("E. sprint capacity dialog Team: stays in the dialog (#5)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    for (const size of SIZES) {
      const at = `${size.width}px`;
      await page.setViewportSize(size);
      await page.goto(`/${ORG}/projects/${KEY}/intervals`, { waitUntil: "domcontentloaded" });
      const dialog = page.getByRole("dialog", { name: `Capacity — ${sprintName}` });
      await expect(async () => {
        await page.getByRole("button", { name: "Plan capacity" }).first().click();
        await expect(dialog).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      const team = dialog.getByLabel("Team", { exact: true });
      await expect(team.locator("option", { hasText: LONG })).toHaveCount(1, { timeout: 30_000 });
      await team.selectOption({ label: LONG });
      await expect.soft(team, `${at}: select tooltip`).toHaveAttribute("title", LONG);
      expect.soft(inside(await rect(team), await rect(dialog)), `${at}: select inside the dialog ${JSON.stringify(await rect(team))}`).toBe(true);
      expect.soft(await noSidewaysOverflow(team, "[role=dialog]"), `${at}: dialog does not scroll sideways`).toEqual([]);
      await page.keyboard.press("Escape");
    }
  });

  test("F. Portfolio People Team: capped, inside the page (#7)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    for (const size of SIZES) {
      const at = `${size.width}px`;
      await page.setViewportSize(size);
      await page.goto(`/${ORG}/portfolio?project=${KEY}&view=people`, { waitUntil: "domcontentloaded" });
      const team = page.locator("#main").getByRole("combobox", { name: "Team", exact: true });
      await expect(team.locator("option", { hasText: LONG })).toHaveCount(1, { timeout: 30_000 });
      await team.selectOption(ids.long);
      await expect.soft(team, `${at}: select tooltip`).toHaveAttribute("title", `${LONG} (${KEY})`);
      const t = await rect(team);
      const main = await rect(page.locator("#main"));
      expect.soft(t.right, `${at}: select right edge inside the main area (${t.right} <= ${main.right})`).toBeLessThanOrEqual(main.right + 1);
    }
  });

  test("H. ceremony board team chip: capped, inside the header (USMCPO-107)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    for (const size of SIZES) {
      const at = `${size.width}px`;
      await page.setViewportSize(size);
      await page.goto(`/${ORG}/projects/${KEY}/boards/${reviewSlug}`, { waitUntil: "domcontentloaded" });
      const header = page.locator("#main header");
      await expect(header.getByText(LONG, { exact: true })).toBeVisible({ timeout: 30_000 });
      // The chip itself, not its text (after the fix the text is an inner span).
      const chip = header.locator("span.rounded-full").filter({ hasText: LONG });
      await expect(chip).toHaveCount(1);
      const c = await rect(chip);
      expect.soft(c.right - c.left, `${at}: chip width <= 193px`).toBeLessThanOrEqual(193);
      // The sprint select can still load and move the header: poll the edge.
      await expect
        .configure({ soft: true })
        .poll(async () => (await rect(chip)).right - (await rect(page.locator("#main"))).right, { message: `${at}: chip inside #main`, timeout: 10_000 })
        .toBeLessThanOrEqual(1);
      // Up to the ceremony header, not #main: at 390px the project header's
      // own buttons already make #main wider than the screen, on every board.
      expect.soft(await noSidewaysOverflow(chip, "header"), `${at}: no box up to the header scrolls sideways`).toEqual([]);
      await expect.soft(chip.locator("span[title]"), `${at}: chip tooltip`).toHaveAttribute("title", LONG);
    }
  });
});

test.describe("long team names, query language on", () => {
  test.beforeAll(async () => {
    await setQueryLanguage(alice.request, true);
  });
  test.afterAll(async ({ browser }) => {
    await resetQueryLanguage(browser);
  });

  test("C. save filter, A team: stays in the dialog, list wraps (#3)", async () => {
    test.setTimeout(180_000);
    const page = alice;
    const dialog = page.getByRole("dialog", { name: "Save filter" });
    const team = dialog.getByRole("combobox", { name: "Team", exact: true });
    for (const selected of [false, true]) {
      for (const size of SIZES) {
        const at = `${selected ? "long team picked" : "nothing picked"}, ${size.width}px`;
        await page.setViewportSize(size);
        await openIssues(page, { cql: `project = ${KEY}`, mode: "advanced" });
        await expect(async () => {
          await page.getByRole("button", { name: "Save filter" }).click();
          await expect(dialog).toBeVisible({ timeout: 2_000 });
        }).toPass({ timeout: 30_000 });
        await dialog.getByRole("radio", { name: /A team/ }).check();
        const project = dialog.getByRole("combobox", { name: "Project", exact: true });
        await openList(page, project, `${KEY} · Long teams ${STAMP}`);
        await page.getByRole("option", { name: `${KEY} · Long teams ${STAMP}`, exact: true }).click();
        await expect(team).toBeVisible({ timeout: 30_000 });
        if (selected) {
          await openList(page, team, LONG);
          await page.getByRole("option", { name: LONG, exact: true }).click();
          await expect(team).toContainText(LONG);
          await expect.soft(team.locator("span[title]"), `${at}: value tooltip`).toHaveAttribute("title", LONG);
          expect.soft(inside(await rect(team), await rect(dialog)), `${at}: trigger inside the dialog ${JSON.stringify(await rect(team))}`).toBe(true);
          expect.soft(await noSidewaysOverflow(team, "[role=dialog]"), `${at}: dialog does not scroll sideways`).toEqual([]);
        }
        await listChecks(page, team, "search", at, selected, size);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }
    }
  });

  test("G. query chip Team values: capped, list wraps; CQL suggestions wrap (#14, #15)", async () => {
    test.setTimeout(240_000);
    const page = alice;
    // Team suggestions are org-wide, sorted by name and capped at 100, and the
    // shared e2e DB keeps teams from earlier runs: answer them here.
    await page.route("**/cql/suggest?**", async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("field") !== "team") return route.continue();
      await route.fulfill({
        json: {
          items: [
            { label: "Alpha", insert: "Alpha", detail: KEY, kind: "team" },
            { label: LONG, insert: LONG, detail: KEY, kind: "team" },
          ],
        },
      });
    });
    try {
      const values = page.getByRole("combobox", { name: "Team values" });
      for (const selected of [false, true]) {
        for (const size of SIZES) {
          const at = `${selected ? "long team picked" : "draft chip"}, ${size.width}px`;
          await page.setViewportSize(size);
          if (!selected) {
            await openIssues(page, { mode: "basic" });
            const add = page.getByRole("combobox", { name: "Add filter" });
            await openList(page, add, "Team");
            await page.getByRole("option", { name: "Team", exact: true }).click();
            await expect(values).toBeVisible({ timeout: 30_000 });
            await listChecks(page, values, "search", at, false, size);
            continue;
          }
          await openIssues(page, { mode: "basic" });
          const add = page.getByRole("combobox", { name: "Add filter" });
          await openList(page, add, "Team");
          await page.getByRole("option", { name: "Team", exact: true }).click();
          await openList(page, values, LONG);
          await page.getByRole("option", { name: LONG, exact: true }).click();
          // The first pick commits the draft and remounts the chip: its popup closes.
          await expect.poll(() => new URL(page.url()).searchParams.get("cql") ?? "", { timeout: 30_000 }).toContain(LONG);
          await expect(page.getByRole("listbox")).toHaveCount(0);
          await expect(values).toContainText(LONG, { timeout: 30_000 });
          // One read of every box, once two spaced reads agree (the page
          // still moves while the results load).
          const read = () =>
            page.evaluate(() => {
              const r = (e: Element | null) => {
                const b = e!.getBoundingClientRect();
                return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
              };
              const chip = document.querySelector('[role=group][aria-label="Filter: Team"]')!;
              const trigger = chip.querySelector('[aria-label="Team values"]')!;
              const clear = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear") ?? null;
              const main = document.querySelector("#main")!;
              return {
                chip: r(chip),
                row: r(document.querySelector("[data-testid=query-chips]")!.parentElement),
                trigger: r(trigger),
                value: r(trigger.querySelector("span[title]") ?? trigger.querySelector("span")),
                chevron: r(trigger.querySelector("svg")),
                remove: r(chip.querySelector('[aria-label="Remove filter: Team"]')),
                clear: clear ? r(clear) : null,
                main: { sw: main.scrollWidth, cw: main.clientWidth },
              };
            });
          let geo = await read();
          await expect(async () => {
            const now = await read();
            const same = JSON.stringify(now) === JSON.stringify(geo);
            geo = now;
            expect(same).toBe(true);
          }).toPass({ timeout: 30_000, intervals: [250, 250, 500] });
          const { chip: c, row, trigger: t, value, chevron, remove, clear: k, main } = geo;
          expect.soft(c.right, `${at}: chip inside the query bar row (${c.right} <= ${row.right})`).toBeLessThanOrEqual(row.right + 1);
          expect.soft(main.sw, `${at}: #main does not overflow sideways`).toBeLessThanOrEqual(main.cw + 1);
          expect.soft(inside(t, c), `${at}: trigger inside the chip ${JSON.stringify(t)} ${JSON.stringify(c)}`).toBe(true);
          expect.soft(inside(remove, c), `${at}: remove button inside the chip ${JSON.stringify(remove)}`).toBe(true);
          if (k) {
            const overlap = !(k.right <= c.left || k.left >= c.right || k.bottom <= c.top || k.top >= c.bottom);
            expect.soft(overlap, `${at}: chip does not overlap Clear ${JSON.stringify(k)}`).toBe(false);
          }
          expect.soft(value.right - value.left, `${at}: value visible width >= 48px`).toBeGreaterThanOrEqual(48);
          expect.soft(inside(chevron, t), `${at}: chevron inside the trigger`).toBe(true);
          expect.soft(t.right - t.left, `${at}: trigger width <= 193px`).toBeLessThanOrEqual(193);
          await expect.soft(values.locator("span[title]"), `${at}: value tooltip`).toHaveAttribute("title", LONG);
          // Case 2: reopen the committed chip's list.
          await listChecks(page, values, "search", at, true, size);
        }
      }

      // #15: the CQL editor's suggestions (at 390 the editor is a plain textarea).
      for (const size of [{ width: 700, height: 800 }, { width: 1280, height: 800 }]) {
        const at = `CQL suggestions, ${size.width}px`;
        await page.setViewportSize(size);
        await openIssues(page, { mode: "advanced" });
        const ed = page.getByRole("textbox", { name: "Query" });
        await ed.click();
        await ed.pressSequentially("team = W", { delay: 20 });
        const label = page.locator(".cm-completionLabel").filter({ hasText: new RegExp(`^${LONG}$`) });
        await expect(label).toHaveCount(1, { timeout: 30_000 });
        const g = await label.evaluate((el) => {
          const list = el.closest(".cm-tooltip-autocomplete")!.querySelector("ul")!;
          const lb = list.getBoundingClientRect();
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const lines: { left: number; top: number; right: number; bottom: number }[] = [];
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(n);
            for (const b of range.getClientRects()) if (b.width > 0) lines.push({ left: b.left, top: b.top, right: b.right, bottom: b.bottom });
          }
          return { list: { left: lb.left, top: lb.top, right: lb.right, bottom: lb.bottom }, lines };
        });
        if (size.width === 700) {
          const tops = new Set(g.lines.map((b) => Math.round(b.top)));
          expect.soft(tops.size, `${at}: the label wraps onto more than one line`).toBeGreaterThan(1);
        }
        for (const line of g.lines) {
          expect.soft(inside(line, g.list), `${at}: label line inside the list ${JSON.stringify(line)} ${JSON.stringify(g.list)}`).toBe(true);
        }
        await page.keyboard.press("Escape");
      }
    } finally {
      await page.unroute("**/cql/suggest?**");
    }
  });
});
