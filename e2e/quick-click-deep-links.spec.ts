import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Page, Request } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * USMCPO-85 (the USMCPO-73 fault on other pages). While a click to another
 * page waits for the server, the old page is still on screen. A late address
 * write made then (`router.replace`, or `history.replaceState`, which Next
 * turns into a navigation too) counts as the newer navigation, and Next throws
 * the click away: the user stays where they were.
 *
 * Each case opens a deep link whose late write waits on a response, holds that
 * response, clicks Inbox, holds Inbox's page request, then lets the late write
 * happen. Every response that matters is held; the only fixed wait is a
 * 500 ms pause for the 200 ms retry to run, and it can only hide a fault,
 * never fail a fixed page.
 */

const ORG = "test-org";
const EMAIL = "alice@test.local";
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const INBOX = `/${ORG}/inbox`;
const FALCON = "Falcon radar upgrade";
const stamp = Date.now().toString().slice(-6);
const FEEDBACK_TITLE = `E2E quick click ${stamp}`;

const prisma = new PrismaClient<Prisma.PrismaClientOptions>({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

let orgId = "";
let itemId = "";
let feedbackId = "";
let filterId = "";

test.beforeAll(async () => {
  const org = await prisma.organization.findUnique({ where: { slug: ORG }, select: { id: true } });
  if (!org) throw new Error(`seed missing: org "${ORG}"`);
  orgId = org.id;
  const item = await prisma.workItem.findFirst({ where: { orgId, title: FALCON }, select: { id: true } });
  if (!item) throw new Error(`seed missing: "${FALCON}"`);
  itemId = item.id;
});

test.afterAll(async ({ browser }) => {
  if (feedbackId) await prisma.feedbackItem.deleteMany({ where: { id: feedbackId } }).catch(() => undefined);
  if (filterId) await prisma.savedView.deleteMany({ where: { id: filterId } }).catch(() => undefined);
  await resetQueryLanguage(browser);
  await prisma.$disconnect();
});

const isPage = (r: Request) => !!r.headers()["rsc"] && !r.headers()["next-router-prefetch"];

/**
 * The shared steps. `slow` matches the response the late write waits on;
 * `ran` resolves once the late code has had its chance to run; `param` is the
 * address param the late write would remove.
 */
async function quickClick(
  page: Page,
  opts: { from: string; slow: (u: URL) => boolean; ran: () => Promise<unknown>; param: string; noCql?: boolean },
) {
  const fromPath = new URL(opts.from, BASE).pathname;
  let releaseSlow!: () => void;
  let releaseMove!: () => void;
  const slow = new Promise<void>((r) => (releaseSlow = r));
  const move = new Promise<void>((r) => (releaseMove = r));
  const lateWrites: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (isPage(r) && u.pathname === fromPath && !u.searchParams.has(opts.param)) lateWrites.push(r.url());
  });
  try {
    await page.route((u) => opts.slow(u), async (route) => {
      await slow;
      await route.continue().catch(() => {});
    });
    await page.route((u) => u.pathname === INBOX, async (route) => {
      if (isPage(route.request())) await move;
      await route.continue().catch(() => {});
    });

    // 1-2. Open the link; the late code is in flight once its request is sent,
    // which also proves the page has hydrated.
    const slowAsked = page.waitForRequest((r) => opts.slow(new URL(r.url())), { timeout: 60_000 });
    await page.goto(opts.from, { waitUntil: "domcontentloaded" });
    await slowAsked;

    // 3. Click to another page, and wait until it has asked the server.
    const moveAsked = page.waitForRequest((r) => new URL(r.url()).pathname === INBOX && isPage(r), { timeout: 30_000 });
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox", exact: true }).click();
    await moveAsked;

    // 4. Let the late code run, then give any 200 ms retry time to run too.
    releaseSlow();
    await opts.ran();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
    const now = new URL(page.url());
    expect(now.pathname).toBe(fromPath); // setup check: the move is still held
    // The old address still carries its param: nothing wrote it while the
    // move was pending (this also catches a shallow history write).
    expect(now.searchParams.has(opts.param)).toBe(true);
    if (opts.noCql) expect(now.searchParams.has("cql")).toBe(false);

    // 5. Let the move finish: it must arrive.
    releaseMove();
    await page.waitForURL((u) => u.pathname === INBOX, { timeout: 30_000 });
    expect(lateWrites).toEqual([]);
  } finally {
    releaseSlow();
    releaseMove();
  }
}

test.describe("USMCPO-85: a click made while a deep link loads is not undone", () => {
  test.beforeEach(async ({ signInAs }) => {
    test.setTimeout(150_000);
    await signInAs(EMAIL);
  });

  test("Work Items ?item=", async ({ page }) => {
    await quickClick(page, {
      from: `/${ORG}/work-items?item=${itemId}`,
      slow: (u) => u.pathname.endsWith(`/work-items/${itemId}/row`),
      ran: () => expect(page.getByRole("dialog").getByText(FALCON).first()).toBeVisible({ timeout: 30_000 }),
      param: "item",
    });
  });

  test("Work Items ?watching=1, query language off", async ({ page }) => {
    await setQueryLanguage(page.request, false);
    await quickClick(page, {
      from: `/${ORG}/work-items?watching=1`,
      slow: (u) => u.pathname.endsWith(`/orgs/${orgId}/query-language`),
      ran: () => expect(page.getByRole("combobox", { name: "Project" })).toBeVisible({ timeout: 30_000 }),
      param: "watching",
    });
  });

  test("Work Items ?watching=1, query language on", async ({ page }) => {
    await setQueryLanguage(page.request, true);
    await quickClick(page, {
      from: `/${ORG}/work-items?watching=1`,
      slow: (u) => u.pathname.endsWith(`/orgs/${orgId}/query-language`),
      ran: () => expect(page.getByRole("group", { name: "How to filter" })).toBeVisible({ timeout: 30_000 }),
      param: "watching",
      noCql: true,
    });
  });

  test("Work Items ?filter=&saveBoard=1", async ({ page }) => {
    await setQueryLanguage(page.request, true);
    if (!filterId) {
      const r = await page.request.post(`${BASE}/api/v1/orgs/${orgId}/saved-views`, {
        data: { name: `E2E quick click ${stamp}`, cql: "project = FAL" },
        headers: { Origin: BASE },
      });
      expect(r.ok(), await r.text()).toBe(true);
      const j = await r.json();
      filterId = (j.data ?? j).id;
    }
    // Sent only once the saved filter has been read into the page.
    const validated = page.waitForRequest(
      (r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith("/cql/validate"),
      { timeout: 60_000 },
    );
    await quickClick(page, {
      from: `/${ORG}/work-items?filter=${filterId}&saveBoard=1`,
      slow: (u) => u.pathname.endsWith(`/saved-views/${filterId}`),
      ran: () => validated,
      param: "saveBoard",
    });
  });

  test("Feedback ?item=", async ({ page }) => {
    if (!feedbackId) {
      const r = await page.request.post(`${BASE}/api/v1/orgs/${orgId}/feedback`, {
        data: { title: FEEDBACK_TITLE, description: "Made by quick-click-deep-links.spec.ts" },
        headers: { Origin: BASE },
      });
      expect(r.ok(), await r.text()).toBe(true);
      const j = await r.json();
      feedbackId = (j.data ?? j).id;
    }
    await quickClick(page, {
      from: `/${ORG}/feedback?item=${feedbackId}`,
      slow: (u) => u.pathname.endsWith(`/feedback/${feedbackId}`),
      ran: () => expect(page.getByRole("dialog").getByText(FEEDBACK_TITLE).first()).toBeVisible({ timeout: 30_000 }),
      param: "item",
    });
  });
});
