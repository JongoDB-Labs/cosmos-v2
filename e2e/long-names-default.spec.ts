import { test, expect } from "./fixtures/auth";
import { checkList, inside, listSettled, type Rect } from "./fixtures/long-names";
import type { Browser, Locator, Page } from "@playwright/test";

/**
 * USMCPO-106 — long names wrap in every shared picker list, not only in the
 * opt-in (`longLabels`) ones. Widths, animation and placement stay as they were.
 *
 * H: card detail Interval (shared Select, default path: the list is laid over
 *    the trigger and as wide as it).
 * I: "Merge into…" (SearchableSelect, default path: trigger-wide list).
 * J: a short window: the end of a long searchable list is still reachable.
 *
 * Fresh projects per run (`LD<stamp>` for H and I, `LJ<stamp>` for J), seeded
 * through the v1 API as Alice (org ADMIN). NOT serial; each test sets its own
 * start state. Mutating; runs in the CI e2e job.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
/** The interval name limit (intervals/route.contract.ts). */
const LONG_S = "S".repeat(100);
/** Long enough to wrap onto several lines, short enough to stay under the list's 18rem cap. */
const LONG_T = "T".repeat(100);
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

type Seeded = { key: string; p: string; boardSlug: string; itemA: string };
type Item = { id: string; ticketNumber?: number };

/** A project with a Kanban board, Item A and the given extra items. */
async function seedProject(page: Page, orgId: string, key: string, extra: string[]): Promise<Seeded & { items: Item[] }> {
  const project = await api<{ id: string }>(page, "POST", `/api/v1/orgs/${orgId}/projects`, { name: `Long names ${key}`, key });
  const p = `/api/v1/orgs/${orgId}/projects/${project.id}`;
  const board = await api<{ id: string; slug: string }>(page, "POST", `${p}/boards`, { name: `Kanban ${key}`, type: "KANBAN" });
  const itemA = (await api<Item>(page, "POST", `${p}/work-items`, { title: "Item A", columnKey: "todo" })).id;
  const items: Item[] = [];
  for (const title of extra) {
    const it = await api<Item>(page, "POST", `${p}/work-items`, { title, columnKey: "todo" });
    if (typeof it.ticketNumber !== "number") Object.assign(it, await api<Item>(page, "GET", `${p}/work-items/${it.id}`));
    items.push(it);
  }
  return { key, p, boardSlug: board.slug, itemA, items };
}

let alice: Page;
let ORG_ID = "";
let LD: Seeded;
let mergeLabel = "";

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  origin = baseURL ?? origin;
  // A fresh key on every run: Playwright re-runs beforeAll in a new worker after a failure.
  const stamp = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 10)}`;
  alice = await signedIn(browser, baseURL, "alice@test.local");
  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  ORG_ID = orgs.find((o) => o.slug === ORG)!.id;
  const seeded = await seedProject(alice, ORG_ID, `LD${stamp}`, [LONG_T, "Item C"]);
  LD = seeded;
  mergeLabel = `#${seeded.items[0].ticketNumber} ${LONG_T}`;
  const day = 24 * 3600 * 1000;
  for (const name of ["Short sprint", LONG_S]) {
    await api(alice, "POST", `${LD.p}/intervals`, {
      name,
      intervalKind: "SPRINT",
      startDate: new Date(Date.now() - 3 * day).toISOString(),
      endDate: new Date(Date.now() + 10 * day).toISOString(),
    });
  }
  // A team, so the sheet also shows its opt-in Team list (the margin guard).
  await api(alice, "POST", `${LD.p}/teams`, { name: "Alpha" });
});

test.afterAll(async () => {
  await alice?.context().close();
});

/** Open Item A's sheet from the Kanban board. */
async function openItemA(page: Page, s: Seeded): Promise<Locator> {
  await page.goto(`/${ORG}/projects/${s.key}/boards/${s.boardSlug}`, { waitUntil: "domcontentloaded" });
  const card = page.getByTestId(`kanban-card-${s.itemA}`);
  await expect(card, "Item A is on the board").toBeVisible({ timeout: 30_000 });
  const sheet = page.getByRole("dialog");
  await expect(async () => {
    await card.click();
    await expect(sheet).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  return sheet;
}
/** Open a picker's list. Under a slow `next dev` a click can land before hydration; click again only while closed. */
async function openList(page: Page, trigger: Locator, name: string) {
  const option = page.getByRole("option", { name, exact: true });
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await expect(option).toBeAttached({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
async function closeList(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
}
const rect = (l: Locator): Promise<Rect> =>
  l.evaluate((e) => {
    const b = e.getBoundingClientRect();
    return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  });
const width = (r: Rect) => r.right - r.left;
const midY = (r: Rect) => (r.top + r.bottom) / 2;

/** The open Select popup, found from one of its options. */
const selectPopup = (page: Page, option: string) =>
  page.locator("[data-slot=select-content]").filter({ has: page.getByRole("option", { name: option, exact: true }) });

test("H. card detail Interval: a long sprint name wraps; placement and width as before", async () => {
  test.setTimeout(240_000);
  const page = alice;
  for (const size of SIZES) {
    await api(page, "PUT", `${LD.p}/work-items/${LD.itemA}`, { intervalId: null });
    await page.setViewportSize(size);
    const sheet = await openItemA(page, LD);
    const trigger = sheet.getByRole("combobox", { name: "Interval", exact: true });
    await expect(trigger).toContainText("None", { timeout: 30_000 });
    await trigger.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const t = await rect(trigger);
    expect(t.top, `${size.width}px: trigger away from the top edge`).toBeGreaterThan(40);
    expect(size.height - t.bottom, `${size.width}px: trigger away from the bottom edge`).toBeGreaterThan(40);

    for (const selected of [false, true]) {
      const at = `${selected ? "long sprint picked" : "no sprint"}, ${size.width}px`;
      const picked = selected ? LONG_S : "None";
      await openList(page, trigger, LONG_S);
      // Guards first, before checkList scrolls the list.
      await listSettled(page, LONG_S, "select");
      const popup = selectPopup(page, LONG_S);
      await expect.soft(popup, `${at}: list laid over the trigger`).toHaveAttribute("data-side", "none");
      // The row's text box (base-ui's ItemText, the option's first child), found
      // without the new data-slot so this guard also runs on the old code.
      const pickedText = popup.getByRole("option", { name: picked, exact: true }).locator(":scope > *").first();
      const value = trigger.locator("[data-slot=select-value]");
      const [pr, vr, tr, popr] = await Promise.all([rect(pickedText), rect(value), rect(trigger), rect(popup)]);
      expect.soft(Math.abs(midY(pr) - midY(vr)), `${at}: picked row centred on the value ${JSON.stringify(pr)} ${JSON.stringify(vr)}`).toBeLessThanOrEqual(2);
      expect.soft(Math.abs(width(popr) - Math.max(width(tr), 144)), `${at}: list as wide as the trigger (144px floor)`).toBeLessThanOrEqual(1);
      const longText = popup.getByRole("option", { name: LONG_S, exact: true }).locator("[data-slot=select-item-text]");
      await expect.soft(longText, `${at}: row text may use the check mark's space`).toHaveCSS("margin-right", "-28px");

      await checkList(page, { name: LONG_S, kind: "select", at, selected, size });

      if (!selected) {
        const saved = page.waitForResponse((r) => r.url().includes(`/work-items/${LD.itemA}`) && r.request().method() === "PUT");
        await page.getByRole("option", { name: LONG_S, exact: true }).click();
        expect((await saved).ok(), `${at}: pick saved`).toBe(true);
        await expect(trigger).toContainText(LONG_S);
      } else {
        await closeList(page);
      }
    }

    // The opt-in Team list (content-wide, below the trigger) keeps its text clear of the check mark.
    const team = sheet.getByRole("combobox", { name: "Team", exact: true });
    await openList(page, team, "Alpha");
    const teamPopup = selectPopup(page, "Alpha");
    await expect.soft(teamPopup, `${size.width}px: Team list is opt-in`).toHaveAttribute("data-align-trigger", "false");
    const texts = teamPopup.locator("[data-slot=select-item-text]");
    await expect.soft(texts, `${size.width}px: Team rows found`).toHaveCount(2);
    for (const el of await texts.all()) await expect.soft(el, `${size.width}px: Team row has no margin`).toHaveCSS("margin-right", "0px");
    await closeList(page);
  }
});

/** Open "Merge into…" from Item A's sheet and return the picker. */
async function openMerge(page: Page, s: Seeded): Promise<Locator> {
  const sheet = await openItemA(page, s);
  await sheet.getByRole("button", { name: "Merge into…" }).click();
  const dialog = page.getByRole("dialog", { name: /into another item/ });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  return dialog.getByRole("combobox", { name: "Merge into" });
}

test("I. Merge into: a long title wraps in a trigger-wide list; the value has its tooltip", async () => {
  test.setTimeout(240_000);
  const page = alice;
  for (const size of SIZES) {
    const at = `${size.width}px`;
    await page.setViewportSize(size);
    const picker = await openMerge(page, LD);
    await expect(picker, `${at}: nothing picked yet`).toContainText("Choose the item to keep…");
    await openList(page, picker, mergeLabel);
    const g = await checkList(page, { name: mergeLabel, kind: "search", at, selected: false, size });
    const tr = await rect(picker);
    expect.soft(Math.abs(width(g.popup) - Math.max(width(tr), 192)), `${at}: list as wide as the trigger (192px floor)`).toBeLessThanOrEqual(1);
    if (size === SIZES[SIZES.length - 1]) {
      await page.getByRole("option", { name: mergeLabel, exact: true }).click();
      await expect.soft(picker.locator("span[title]"), `${at}: value tooltip`).toHaveAttribute("title", mergeLabel);
    } else {
      await closeList(page);
    }
  }
});

test("J. short window: the end of a long searchable list is reachable", async () => {
  test.setTimeout(240_000);
  const page = alice;
  const stamp = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 10)}`;
  const extra = Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`);
  const LJ = await seedProject(page, ORG_ID, `LJ${stamp}`, extra);
  const last = LJ.items[LJ.items.length - 1];
  const lastLabel = `#${last.ticketNumber} ${extra[extra.length - 1]}`;
  await page.setViewportSize({ width: 390, height: 500 });
  const picker = await openMerge(page, LJ);
  await openList(page, picker, lastLabel);
  const list = page.getByRole("listbox");
  await list.evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  const g = await listSettled(page, lastLabel, "search");
  expect.soft(g.visible.bottom - g.visible.top, "the list has room on screen").toBeGreaterThan(0);
  expect(inside(g.option, g.visible), `last option inside the visible list ${JSON.stringify(g.option)} ${JSON.stringify(g.visible)}`).toBe(true);
  await closeList(page);
});
