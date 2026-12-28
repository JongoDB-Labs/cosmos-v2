import { test, expect, type Browser, type Page, type Locator } from "@playwright/test";
import { setQueryLanguage } from "./fixtures/work-items-query";

/**
 * USMCPO-109 B1: on a Team layout project every board runs to the window
 * bottom on desktop. `<main>` drops its bottom room for the floating Claude
 * button (it carries `data-team-board` while a board shows) and each view's
 * own scroll box carries that room at its end instead, so the last card or row
 * still scrolls clear of the button. Classic boards, non-board pages and
 * phones keep `<main>`'s room exactly as before.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const TEAM = `TH${STAMP}`;
const CLASSIC = `CH${STAMP}`;
const LAUNCHER = 88;

test.describe.configure({ mode: "serial", retries: process.env.CI ? 1 : 0 });

type Json = Record<string, unknown>;
const unwrap = <T>(body: unknown): T =>
  (body && typeof body === "object" && !Array.isArray(body) && "data" in body ? (body as { data: T }).data : body) as T;

let origin = "http://localhost:3000";
let alice: Page;
const slug: Record<string, string> = {};

async function api<T = Json>(page: Page, method: string, url: string, data?: unknown): Promise<T> {
  const r = await page.request.fetch(`${origin}${url}`, { method, data, headers: { Origin: origin } });
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
  return unwrap<T>(await r.json().catch(() => ({})));
}

async function signedIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const r = await page.request.post(`${origin}/api/testenv/sign-in`, { data: { email }, headers: { Origin: origin } });
  if (!r.ok()) throw new Error(`sign-in ${email}: ${r.status()}`);
  return page;
}

async function project(key: string, teamLayout: boolean, orgId: string) {
  const p = await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects`, { name: `Board height ${key}`, key });
  const P = `/api/v1/orgs/${orgId}/projects/${p.id}`;
  if (teamLayout) await api(alice, "PUT", P, { settings: { teamLayout: true } });
  return P;
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  origin = baseURL ?? origin;
  alice = await signedIn(browser, "alice@test.local");
  await setQueryLanguage(alice.request, false);
  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  const orgId = orgs.find((o) => o.slug === ORG)!.id;

  const T = await project(TEAM, true, orgId);
  for (const [k, name, type] of [["kanban", "Tall Kanban", "KANBAN"], ["table", "Tall Table", "TABLE"], ["dash", "Tall Dashboard", "DASHBOARD"]] as const) {
    slug[k] = (await api<{ slug: string }>(alice, "POST", `${T}/boards`, { name, type })).slug;
  }
  // More cards than fit in one column at 800px, over two priorities (swimlanes).
  for (let i = 0; i < 24; i++) {
    await api(alice, "POST", `${T}/work-items`, { title: `Tall ${STAMP} ${String(i).padStart(2, "0")}`, columnKey: "todo", priority: i % 2 ? "HIGH" : "LOW" });
  }
  const C = await project(CLASSIC, false, orgId);
  slug.classic = (await api<{ slug: string }>(alice, "POST", `${C}/boards`, { name: "Classic Kanban", type: "KANBAN" })).slug;
  await api(alice, "POST", `${C}/work-items`, { title: `Classic ${STAMP}`, columnKey: "todo" });
});

test.afterAll(async () => {
  await alice?.context().close();
});

const main = (p: Page) => p.locator("main#main");
const pad = (p: Page) =>
  main(p).evaluate((m) => {
    const cs = getComputedStyle(m);
    return { pb: cs.paddingBottom, spb: cs.scrollPaddingBottom, marked: m.hasAttribute("data-team-board") };
  });
const launcherVar = (p: Page) =>
  p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cosmos-launcher-clear").trim());
/** The floating Claude button (its fixed box, with the minimize control). */
const launcher = (p: Page) => p.locator("div.fixed:has(> button[aria-label^='Minimize '])");
const launcherTop = async (p: Page) => (await launcher(p).boundingBox())!.y;
/** The ::after spacer's height on a box, in px (0 when there is none). */
const spacer = (l: Locator) =>
  l.evaluate((e) => {
    const a = getComputedStyle(e, "::after");
    return a.content === "none" || a.content === "normal" ? 0 : parseFloat(a.height) || 0;
  });
const toEnd = (l: Locator) => l.evaluate((e) => e.scrollTo({ top: e.scrollHeight, behavior: "instant" }));

async function openBoard(p: Page, key: string, s: string) {
  await p.goto(`/${ORG}/projects/${key}/boards/${s}`, { waitUntil: "load" });
  await expect(p.getByText(`Tall ${STAMP} 00`).or(p.getByText(`Classic ${STAMP}`)).first()).toBeVisible({ timeout: 60_000 });
  await expect(launcher(p)).toBeVisible();
  expect(await launcherVar(p), "the Claude button is showing, so its room is 88px").toBe(`${LAUNCHER}px`);
}

test("Team Kanban: <main> has no bottom room, the columns reach the window bottom, the last card scrolls clear of the button", async () => {
  test.setTimeout(180_000);
  await openBoard(alice, TEAM, slug.kanban);
  await expect.poll(() => pad(alice)).toEqual({ pb: "0px", spb: "0px", marked: true });
  const vh = alice.viewportSize()!.height;
  const row = alice.locator('[aria-label="Board columns"]');
  const rowBox = (await row.boundingBox())!;
  expect(Math.abs(rowBox.y + rowBox.height - vh), `the columns end at the window bottom (${JSON.stringify(rowBox)})`).toBeLessThanOrEqual(2);

  const list = alice.getByTestId("kanban-column-todo");
  expect(await list.evaluate((e) => e.scrollHeight > e.clientHeight), "the To Do column overflows").toBe(true);
  expect(await spacer(list)).toBe(LAUNCHER);
  expect(await list.evaluate((e) => getComputedStyle(e).paddingBottom), "the column keeps its own pb-2").toBe("8px");
  await toEnd(list);
  const last = list.getByText(`Tall ${STAMP} 23`);
  await expect.poll(async () => (await last.boundingBox())!.y + (await last.boundingBox())!.height).toBeLessThan(await launcherTop(alice));

  // Keyboard: focusing the last card brings it clear of the button too.
  await list.evaluate((e) => e.scrollTo({ top: 0, behavior: "instant" }));
  const lastCard = list.locator('[data-testid^="kanban-card-"]').filter({ hasText: `Tall ${STAMP} 23` });
  await lastCard.focus();
  await expect.poll(async () => { const b = (await lastCard.boundingBox())!; return b.y + b.height; }).toBeLessThan(await launcherTop(alice));
});

test("Team Kanban in swimlanes: the lanes box ends with one spacer, no extra gap, and the last lane's card scrolls clear; lane columns get none", async () => {
  test.setTimeout(180_000);
  await openBoard(alice, TEAM, slug.kanban);
  await alice.getByRole("combobox", { name: "Group into swimlanes" }).click();
  await alice.getByRole("option", { name: "Priority" }).click();
  try {
    const lanesBox = alice.locator("div.board-end-room.flex-col.gap-4");
    await expect(lanesBox).toHaveCount(1, { timeout: 30_000 });
    expect(await lanesBox.evaluate((e) => e.scrollHeight > e.clientHeight), "the lanes overflow").toBe(true);
    expect(await spacer(lanesBox)).toBe(LAUNCHER);
    // The spacer's negative margin cancels the box's gap-4 before it.
    expect(await lanesBox.evaluate((e) => getComputedStyle(e, "::after").marginTop)).toBe("-16px");
    for (const col of await alice.locator('[data-testid^="kanban-column-"]').all()) expect(await spacer(col)).toBe(0);
    await toEnd(lanesBox);
    // Every card is in the lanes, so the lowest one is the last lane's last card.
    const cards = lanesBox.locator('[data-testid^="kanban-card-"]');
    await expect(cards).toHaveCount(24);
    const lastBottom = await cards.evaluateAll((els) => Math.max(...els.map((e) => e.getBoundingClientRect().bottom)));
    expect(lastBottom).toBeLessThan(await launcherTop(alice));
  } finally {
    await alice.getByRole("combobox", { name: "Group into swimlanes" }).click();
    await alice.getByRole("option", { name: "None" }).click();
  }
});

test("Team Table and Dashboard: <main> has no bottom room and the last row or block scrolls clear of the button", async () => {
  test.setTimeout(180_000);
  await openBoard(alice, TEAM, slug.table);
  await expect.poll(() => pad(alice)).toEqual({ pb: "0px", spb: "0px", marked: true });
  const box = alice.locator(".board-end-room.overflow-auto").first();
  const rows = box.locator("tbody tr");
  await expect(rows).toHaveCount(24);
  expect(await box.evaluate((e) => e.scrollHeight > e.clientHeight), "the table overflows").toBe(true);
  expect(await spacer(box)).toBe(LAUNCHER);
  await toEnd(box);
  const lastRow = rows.last();
  await expect.poll(async () => { const b = (await lastRow.boundingBox())!; return b.y + b.height; }).toBeLessThan(await launcherTop(alice));

  await alice.goto(`/${ORG}/projects/${TEAM}/boards/${slug.dash}`, { waitUntil: "load" });
  await expect.poll(() => pad(alice), { timeout: 60_000 }).toEqual({ pb: "0px", spb: "0px", marked: true });
  const content = alice.locator(".board-scroll-room");
  await expect(content).toHaveCount(1);
  expect(await content.evaluate((e) => getComputedStyle(e).scrollPaddingBottom)).toBe(`${LAUNCHER}px`);
  const grid = alice.locator(".board-end-room.md\\:block").first();
  await expect(grid).toBeVisible({ timeout: 60_000 });
  expect(await spacer(grid)).toBe(LAUNCHER);
  await toEnd(content);
  const gridBottom = await grid.evaluate((e) => {
    const kids = [...e.querySelectorAll(".react-grid-item")];
    return kids.length ? Math.max(...kids.map((k) => k.getBoundingClientRect().bottom)) : e.getBoundingClientRect().bottom;
  });
  expect(gridBottom).toBeLessThan(await launcherTop(alice));
});

test("the room comes back where it belongs: a classic board, a Team non-board page, after Back, Team board to Team board, with a drawer open, and on a phone", async () => {
  test.setTimeout(180_000);
  await openBoard(alice, CLASSIC, slug.classic);
  await expect.poll(() => pad(alice)).toEqual({ pb: `${LAUNCHER}px`, spb: `${LAUNCHER}px`, marked: false });
  expect(await spacer(alice.getByTestId("kanban-column-todo")), "no inner spacer on a classic board").toBe(0);

  // Team board → Members (client navigation) → Back.
  await openBoard(alice, TEAM, slug.kanban);
  await expect.poll(() => pad(alice)).toMatchObject({ pb: "0px", marked: true });
  await alice.getByRole("navigation", { name: "Project tabs" }).getByRole("link", { name: "Members" }).click();
  await alice.waitForURL(`**/projects/${TEAM}/members`);
  await expect.poll(() => pad(alice)).toEqual({ pb: `${LAUNCHER}px`, spb: `${LAUNCHER}px`, marked: false });
  await alice.goBack();
  await alice.waitForURL(`**/boards/${slug.kanban}`);
  await expect.poll(() => pad(alice)).toEqual({ pb: "0px", spb: "0px", marked: true });

  // Team board → another Team board (client navigation) → Back: the kept-alive
  // page's cleanup must not take the mark off the board on screen.
  await alice.getByRole("navigation", { name: "Project tabs" }).getByRole("link", { name: "Dashboard" }).click();
  await alice.waitForURL(`**/boards/${slug.dash}`);
  await expect(alice.locator(".board-end-room.md\\:block").first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => pad(alice)).toEqual({ pb: "0px", spb: "0px", marked: true });
  await alice.goBack();
  await alice.waitForURL(`**/boards/${slug.kanban}`);
  await expect(alice.getByTestId("kanban-column-todo")).toBeVisible();
  await expect.poll(() => pad(alice)).toEqual({ pb: "0px", spb: "0px", marked: true });

  // A drawer open hides the button: the room is 0 and the column keeps its own pb-2.
  await launcher(alice).locator("> button").first().click();
  await expect(alice.getByRole("button", { name: "Close drawer" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => launcherVar(alice)).toBe("0px");
  const list = alice.getByTestId("kanban-column-todo");
  expect(await spacer(list)).toBe(0);
  expect(await list.evaluate((e) => getComputedStyle(e).paddingBottom)).toBe("8px");
  await alice.getByRole("button", { name: "Close drawer" }).click();
  await expect.poll(() => launcherVar(alice)).toBe(`${LAUNCHER}px`);

  // Phone: <main> keeps its phone room, no inner spacer.
  await alice.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => parseFloat((await pad(alice)).pb)).toBeGreaterThan(LAUNCHER);
  expect(await spacer(list)).toBe(0);
  await alice.setViewportSize({ width: 1280, height: 800 });
});
