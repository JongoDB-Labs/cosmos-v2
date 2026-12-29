import { test, expect } from "./fixtures/auth";
import type { Locator, Page } from "@playwright/test";

/**
 * The docked drawer narrows so the page keeps room (USMCPO-103).
 *
 * It used to take its whole stored width on any desktop window: with the
 * sidebar open, a 768-1024 window left the page 0-300px, and a 900 drawer at
 * 768 ran off the left of the window. Now the drawer shows min(stored, room),
 * room leaving the page 512px, never under 320. The stored width is not
 * changed by the layout; a resize drag saves only when the width really moved.
 *
 * Read-only against the shared test DB: nothing is saved but localStorage.
 */

const ORG = "test-org";
const EMAIL = "alice@test.local";
const PROJECT = `/${ORG}/projects/TEST`;
const TIMELINE = `/${ORG}/projects/GALLERY/boards/timeline`;
const REVIEW = `/${ORG}/projects/GALLERY/boards/sprint-review`;
const WIDTH_KEY = "cosmos:drawer-width";
const LAUNCHER = /^Open COSMOS/;

type Box = { x: number; y: number; width: number; height: number };

const drawerOf = (page: Page) => page.locator("#cosmos-drawer");
const sidebarOf = (page: Page) => page.locator("aside:not(#cosmos-drawer)").first();

/** Width of a box, or -1 while it is not laid out. */
async function w(loc: Locator) {
  const b = await loc.boundingBox();
  return b ? Math.round(b.width) : -1;
}

/** The page column: topbar + page, the parent of <main>. */
async function columnWidth(page: Page) {
  return page.evaluate(() =>
    Math.round(document.getElementById("main")!.parentElement!.getBoundingClientRect().width),
  );
}

/** Is the element at `loc`'s centre `loc` itself (or inside it)? */
async function isTopmost(page: Page, loc: Locator): Promise<boolean> {
  const box = await loc.boundingBox();
  if (!box) return false;
  const handle = await loc.elementHandle();
  return page.evaluate(
    ([x, y, el]) => {
      const hit = document.elementFromPoint(x as number, y as number);
      return !!hit && ((el as Element) === hit || (el as Element).contains(hit));
    },
    [box.x + box.width / 2, box.y + box.height / 2, handle] as const,
  );
}

/**
 * A fresh load at this size (hit-testing is unreliable after setViewportSize
 * on a loaded page), with the stored width set before the app reads it.
 */
async function load(
  page: Page,
  path: string,
  size: { width: number; height?: number },
  stored?: number,
) {
  await page.setViewportSize({ width: size.width, height: size.height ?? 800 });
  if (stored !== undefined) {
    await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [WIDTH_KEY, String(stored)]);
  }
  await page.goto(path);
  await page.waitForSelector("main", { timeout: 30_000 });
}

/** The sidebar is not saved, so collapse it after each load, by keyboard. */
async function collapseSidebar(page: Page) {
  // Retried as a whole: a press before hydration is dropped, and a dev-server
  // reload right after the first load brings the sidebar back open.
  await expect(async () => {
    const collapse = page.getByRole("button", { name: "Collapse sidebar" });
    if (await collapse.isVisible()) await collapse.press("Enter");
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible({ timeout: 2_000 });
    await expect.poll(() => w(sidebarOf(page)), { timeout: 3_000 }).toBe(56);
    await page.waitForTimeout(500);
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 30_000 });
}

/** Clicks before hydration are dropped, so retry until the drawer is there. */
async function openDrawer(page: Page) {
  const drawer = drawerOf(page);
  await expect(async () => {
    await page.getByRole("button", { name: LAUNCHER }).click();
    await expect(drawer).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return drawer;
}

const storedWidth = (page: Page) =>
  page.evaluate((k) => localStorage.getItem(k), WIDTH_KEY);

test.describe("docked drawer fits the window", () => {
  test.beforeEach(async ({ signInAs, page }) => {
    await signInAs(EMAIL);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  // [window, sidebar, drawer, page column] with a stored 900.
  const MATRIX: [number, 256 | 56, number, number][] = [
    [768, 256, 320, 192],
    [920, 256, 320, 344],
    [1024, 256, 320, 448],
    [1280, 256, 512, 512],
    [1440, 256, 672, 512],
    [768, 56, 320, 392],
    [920, 56, 352, 512],
    [1024, 56, 456, 512],
    [1280, 56, 712, 512],
    [1440, 56, 872, 512],
  ];

  test("widths matrix, stored 900", async ({ page }) => {
    test.setTimeout(300_000);
    for (const [vw, sidebar, drawerW, pageW] of MATRIX) {
      await test.step(`${vw}, sidebar ${sidebar}`, async () => {
        await load(page, PROJECT, { width: vw }, 900);
        if (sidebar === 56) await collapseSidebar(page);
        const drawer = await openDrawer(page);
        await expect.poll(() => w(drawer)).toBe(drawerW);
        await expect.poll(() => columnWidth(page)).toBe(pageW);
        await expect.poll(() => w(sidebarOf(page))).toBe(sidebar);
        const box = (await drawer.boundingBox()) as Box;
        expect(box.x).toBeGreaterThanOrEqual(48);
        expect(Math.round(box.x + box.width)).toBe(vw);
        // The document never scrolls sideways.
        const sideways = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(sideways).toBe(0);
      });
    }
  });

  test("the default drawer at 920 fits, header and all", async ({ page }) => {
    await load(page, PROJECT, { width: 920 });
    const drawer = await openDrawer(page);
    await expect.poll(() => w(drawer)).toBe(320);
    await expect.poll(() => w(page.locator("main"))).toBe(344);
    const box = (await drawer.boundingBox()) as Box;
    const header = drawer.locator("> div").nth(1);
    const buttons = header.getByRole("button");
    const n = await buttons.count();
    expect(n).toBeGreaterThanOrEqual(7); // the tools, Expand, Minimize, Close
    for (let i = 0; i < n; i++) {
      const b = (await buttons.nth(i).boundingBox()) as Box;
      expect(b.x).toBeGreaterThanOrEqual(box.x);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
  });

  test("a drag that cannot move saves nothing; a real drag saves", async ({ page }) => {
    await load(page, PROJECT, { width: 1024 }, 460);
    await collapseSidebar(page);
    const drawer = await openDrawer(page);
    await expect.poll(() => w(drawer)).toBe(456);

    const handle = drawer.getByRole("separator", { name: "Resize drawer" });
    const hb = (await handle.boundingBox()) as Box;
    const x = hb.x + hb.width / 2;
    const y = hb.y + hb.height / 2;

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 468, y, { steps: 8 });
    await expect.poll(() => w(drawer)).toBe(456);
    await page.mouse.up();
    await expect.poll(() => w(page.locator("main"))).toBe(512);
    await page.waitForTimeout(500);
    expect(await storedWidth(page)).toBe("460");

    const hb2 = (await handle.boundingBox()) as Box;
    const x2 = hb2.x + hb2.width / 2;
    await page.mouse.move(x2, y);
    await page.mouse.down();
    await page.mouse.move(x2 + 132, y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => w(drawer)).toBe(324);
    await expect.poll(() => storedWidth(page)).toBe("324");
  });

  test("the stored width comes back when the window widens", async ({ page }) => {
    await load(page, PROJECT, { width: 1440 }, 600);
    const drawer = await openDrawer(page);
    await expect.poll(() => w(drawer)).toBe(600);
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect.poll(() => w(drawer)).toBe(320);
    await page.waitForTimeout(500);
    expect(await storedWidth(page)).toBe("600");
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect.poll(() => w(drawer)).toBe(600);
  });

  test("Expand is aria-disabled with no room", async ({ page }) => {
    await load(page, PROJECT, { width: 1024 });
    const drawer = await openDrawer(page);
    await expect(drawer.getByRole("button", { name: "Expand drawer" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("full-screen views at 768 keep room beside the drawer", async ({ page }) => {
    test.setTimeout(120_000);
    const views = [
      {
        path: TIMELINE,
        enter: "Enter fullscreen",
        exit: "Exit fullscreen",
        root: (p: Page) => p.getByTestId("gantt-root"),
      },
      {
        path: REVIEW,
        enter: "Present",
        exit: "Exit presentation",
        root: (p: Page) =>
          p
            .getByRole("button", { name: "Exit presentation" })
            .locator("xpath=ancestor::div[contains(@class,'inset-y-0')][1]"),
      },
    ];
    for (const v of views) {
      await test.step(v.path, async () => {
        await load(page, v.path, { width: 768, height: 800 }, 900);
        const enter = page.getByRole("button", { name: v.enter });
        const exit = page.getByRole("button", { name: v.exit });
        await expect(async () => {
          await enter.click();
          await expect(exit).toBeVisible({ timeout: 2_000 });
        }).toPass({ timeout: 30_000 });
        await openDrawer(page);
        const root = v.root(page);
        await expect
          .poll(async () => {
            const b = await root.boundingBox();
            return b ? Math.round(b.x + b.width) : -1;
          })
          .toBe(448);
        await expect.poll(() => isTopmost(page, exit)).toBe(true);
      });
    }
  });
});
