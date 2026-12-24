import { test, expect } from "./fixtures/auth";
import { setQueryLanguage, resetQueryLanguage } from "./fixtures/work-items-query";
import { runAxe, blocking } from "./fixtures/axe";
import type { Browser, Locator, Page } from "@playwright/test";

/**
 * USMCPO-58 1b-i — Team layout navigation, end to end.
 *
 * A fresh project per run, seeded through the v1 API as Alice (org ADMIN, so
 * she can manage it): three teams A, B, C; Bob and Carol are plain project
 * MEMBERs on A and B only. Boards: SCRUM for A, B, C and a shared one, a
 * BACKLOG for A, a SPRINT_REVIEW for B, and a KANBAN for C. The project's own
 * default is C's KANBAN (a non-slot board, so skipping it is visible).
 *
 * Journey: Bob tailors the old strip; Alice turns Team layout on in settings
 * (Bob sees no toggle); Bob never sees C's boards, uses the picker and More;
 * Carol (no default) lands on the Sprint slot's board; Alice creates the
 * Dashboard board from its empty slot; Alice turns it off and Bob's old strip,
 * hidden tab and landing page are back exactly.
 *
 * 1b-ii adds: a sprint in a PI with items of team A, of nobody's team but
 * assigned to Alice (on A only), of team B, done, and in a custom CANCELLED
 * status. Backlog and Sprint narrow to the picked team, `?team=` adds no
 * second filter, the locked Review board keeps its team, and done/cancelled
 * are hidden on Backlog; run with the query language off and then on. Also
 * §16 fix 6: a team picked just before leaving the page is still saved.
 *
 * 1c adds its own describe block and project (the 1b seed has no Dashboard
 * board and turns the switch on in the UI): Combined / By team on a shared
 * Dashboard board, the desktop grid round trip, keyboard drill-down, and the
 * scope tags on Across time, with axe on each.
 *
 * Serial: each step builds on the last. Mutating; runs in the CI e2e job.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const KEY = `TL${STAMP}`;
const BASE = `/${ORG}/projects/${KEY}`;

// One retry, not the CI default two: the file is serial, so a retry reruns the
// whole file (about 7 min in CI), and two of them pass the shard's 35-min limit
// before the error is ever printed (USMCPO-98).
test.describe.configure({ mode: "serial", retries: process.env.CI ? 1 : 0 });

type Json = Record<string, unknown>;
const unwrap = <T>(body: unknown): T =>
  (body && typeof body === "object" && !Array.isArray(body) && "data" in body ? (body as { data: T }).data : body) as T;

async function signedIn(browser: Browser, baseURL: string | undefined, email: string): Promise<Page> {
  const base = baseURL ?? "http://localhost:3000";
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  const r = await page.request.post(`${base}/api/testenv/sign-in`, { data: { email }, headers: { Origin: base } });
  if (!r.ok()) throw new Error(`sign-in ${email}: ${r.status()}`);
  return page;
}

let origin = "http://localhost:3000";
async function api<T = Json>(page: Page, method: string, url: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url, { method, data, headers: { Origin: origin } });
  if (!res.ok()) throw new Error(`${method} ${url}: ${res.status()} ${await res.text()}`);
  return unwrap<T>(await res.json().catch(() => null));
}

let alice: Page;
let bob: Page;
let carol: Page;
const ids: Record<string, string> = {};
const slugs: Record<string, string> = {};
let oldStrip: string[] = [];
const TITLES = {
  alpha: `TLii ${STAMP} Alpha item`,
  alice: `TLii ${STAMP} Alice item`,
  bravo: `TLii ${STAMP} Bravo item`,
  done: `TLii ${STAMP} done item`,
  obe: `TLii ${STAMP} OBE item`,
};
let oldLanding = "";

const nav = (page: Page) => page.getByRole("navigation", { name: "Project tabs" });

/**
 * Flip the Team layout switch to `on`. The settings page is server-rendered, so
 * under a slow `next dev` a click can land before React hydrates the switch and
 * is dropped (seen on CI: no save request at all). The switch updates
 * optimistically once hydrated, so click again only while it still shows the
 * old value; a click that did land is never undone.
 */
async function flipTeamLayout(toggle: Locator, on: boolean) {
  const want = String(on);
  await expect(async () => {
    if ((await toggle.getAttribute("aria-checked")) !== want) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", want, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
const teamPicker = (page: Page) => page.getByRole("combobox", { name: "Team" });
/**
 * Pick a team in the header. Like `flipTeamLayout`: under a slow `next dev` a
 * click can land before React hydrates the picker and is dropped (seen on CI:
 * the option never appears). Click again only while the list is still closed.
 */
async function pickTeam(page: Page, name: string) {
  const option = page.getByRole("option", { name, exact: true });
  await expect(async () => {
    if ((await teamPicker(page).getAttribute("aria-expanded")) !== "true") await teamPicker(page).click();
    await expect(option).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await option.click();
}
/** On a Sprint board: its page is open (with or without `?interval=` yet). */
async function onBoard(page: Page, slug: string) {
  await page.waitForURL((u) => u.pathname === `${BASE}/boards/${slug}`, { timeout: 30_000 });
}
async function openMore(page: Page) {
  await nav(page).getByRole("button", { name: /^More/ }).click();
  return page.getByRole("menu");
}
/** The old strip's tab labels, in order (each tab has a "Tab actions for <label>" kebab). */
async function oldStripLabels(page: Page): Promise<string[]> {
  const kebabs = page.getByRole("button", { name: /^Tab actions for / });
  await expect(kebabs.first()).toBeVisible({ timeout: 30_000 });
  return (await kebabs.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""))).map((l) =>
    l.replace(/^Tab actions for /, ""),
  );
}
async function landing(page: Page): Promise<string> {
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForURL((u) => u.pathname !== BASE, { timeout: 30_000 });
  return new URL(page.url()).pathname;
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  origin = baseURL ?? origin;
  alice = await signedIn(browser, baseURL, "alice@test.local");
  bob = await signedIn(browser, baseURL, "bob@test.local");
  carol = await signedIn(browser, baseURL, "carol@test.local");

  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  const orgId = orgs.find((o) => o.slug === ORG)!.id;
  const project = await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects`, { name: `Team layout ${STAMP}`, key: KEY });
  const P = `/api/v1/orgs/${orgId}/projects/${project.id}`;
  ids.org = orgId;
  // On by default, and it adds a Filters tab. Off from the start, as the
  // query-language test leaves it, so Bob's strip is the same at both ends.
  await setQueryLanguage(alice.request, false);
  ids.project = project.id;
  await api(alice, "PUT", P, { enabledFeatures: ["goal"] });

  const members = await api<{ id: string; user: { email: string } }[]>(alice, "GET", `/api/v1/orgs/${orgId}/members`);
  const om = (email: string) => members.find((m) => m.user.email === email)!.id;
  for (const email of ["bob@test.local", "carol@test.local"]) {
    await api(alice, "PUT", `${P}/members`, { orgMemberId: om(email), role: "MEMBER" });
  }
  const pms = await api<{ id: string; email?: string }[]>(alice, "GET", `${P}/members`);
  const pm = (email: string) => pms.find((m) => m.email === email)!.id;

  for (const [k, name] of [["A", "Alpha"], ["B", "Bravo"], ["C", "Charlie"]] as const) {
    ids[k] = (await api<{ id: string }>(alice, "POST", `${P}/teams`, { name })).id;
  }
  for (const t of ["A", "B"]) {
    for (const email of ["bob@test.local", "carol@test.local"]) {
      await api(alice, "POST", `${P}/teams/${ids[t]}`, { projectMemberId: pm(email) });
    }
  }

  // Boards first, then their team (board PUT).
  const boards: [string, string, string, string | null][] = [
    ["sprintA", "Sprint Alpha", "SCRUM", "A"],
    ["sprintB", "Sprint Bravo", "SCRUM", "B"],
    ["sprintShared", "Sprint Shared", "SCRUM", null],
    ["sprintC", "Sprint Charlie", "SCRUM", "C"],
    ["backlogA", "Backlog Alpha", "BACKLOG", "A"],
    ["reviewB", "Review Bravo", "SPRINT_REVIEW", "B"],
    ["kanbanC", "Kanban Charlie", "KANBAN", "C"],
  ];
  for (const [k, name, type, team] of boards) {
    const b = await api<{ id: string; slug: string }>(alice, "POST", `${P}/boards`, { name, type });
    ids[k] = b.id;
    slugs[k] = b.slug;
    if (team) await api(alice, "PUT", `${P}/boards/${b.id}`, { teamId: ids[team] });
  }
  await api(alice, "PUT", P, { settings: { defaultTab: `board:${ids.kanbanC}` } });

  // 1b-ii seeds. Alice joins A only, so an item assigned to her (with no team
  // of its own) is A's work and not B's.
  const aliceUser = members.find((m) => m.user.email === "alice@test.local")! as unknown as { id: string; user: { id: string } };
  let alicePm = (await api<{ id: string; email?: string }[]>(alice, "GET", `${P}/members`)).find((m) => m.email === "alice@test.local")?.id;
  if (!alicePm) {
    await api(alice, "PUT", `${P}/members`, { orgMemberId: aliceUser.id, role: "MANAGER" });
    alicePm = (await api<{ id: string; email?: string }[]>(alice, "GET", `${P}/members`)).find((m) => m.email === "alice@test.local")!.id;
  }
  await api(alice, "POST", `${P}/teams/${ids.A}`, { projectMemberId: alicePm });
  const day = 24 * 3600 * 1000;
  const pi = await api<{ id: string }>(alice, "POST", `${P}/intervals`, {
    name: `PI ${STAMP}`, intervalKind: "PROGRAM_INCREMENT",
    startDate: new Date(Date.now() - 30 * day).toISOString(), endDate: new Date(Date.now() + 60 * day).toISOString(),
  });
  const sprint = await api<{ id: string }>(alice, "POST", `${P}/intervals`, {
    name: `Sprint ${STAMP}`, intervalKind: "SPRINT", parentId: pi.id,
    startDate: new Date(Date.now() - 3 * day).toISOString(), endDate: new Date(Date.now() + 10 * day).toISOString(),
  });
  await api(alice, "POST", `${P}/statuses`, { key: "obe", name: "OBE", category: "CANCELLED" });
  const items: [string, Record<string, unknown>][] = [
    [TITLES.alpha, { teamId: ids.A }],
    [TITLES.alice, { assigneeId: aliceUser.user.id }],
    [TITLES.bravo, { teamId: ids.B }],
    [TITLES.done, { teamId: ids.A, columnKey: "done" }],
    [TITLES.obe, { teamId: ids.A, columnKey: "obe" }],
  ];
  for (const [title, extra] of items) {
    await api(alice, "POST", `${P}/work-items`, { title, columnKey: "todo", intervalId: sprint.id, ...extra });
  }

  // Bob tailors his old strip: one tab moved, one board hidden, his own default.
  await api(bob, "PUT", `${P}/tab-prefs`, {
    tabOrder: [`board:${ids.sprintB}`],
    hiddenBoardIds: [ids.backlogA],
    defaultTab: "feature:goal",
  });
});

test.afterAll(async () => {
  for (const p of [alice, bob, carol]) await p?.context().close();
});

test("switch off: Bob's tailored old strip is recorded", async () => {
  test.setTimeout(120_000);
  oldLanding = await landing(bob);
  expect(oldLanding).toBe(`${BASE}/goals`);
  oldStrip = await oldStripLabels(bob);
  expect(oldStrip[0]).toBe("Sprint Bravo");
  expect(oldStrip).not.toContain("Backlog Alpha");
  expect(oldStrip).not.toContain("Sprint Charlie");
  await expect(bob.getByText("Hidden (1)")).toBeVisible();
  // No Team layout header while the switch is off.
  await expect(nav(bob)).toHaveCount(0);
});

test("only the manager sees the toggle; turning it on shows the 7-tab header", async () => {
  test.setTimeout(120_000);
  await bob.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await expect(bob.getByRole("heading", { name: "Project Settings" })).toBeVisible({ timeout: 30_000 });
  await expect(bob.getByRole("switch", { name: "Use Team layout" })).toHaveCount(0);

  await alice.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  const toggle = alice.getByRole("switch", { name: "Use Team layout" });
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await flipTeamLayout(toggle, true);
  await expect(nav(alice)).toBeVisible({ timeout: 30_000 });
});

test("Bob: 7 tabs, C's boards nowhere, and a direct URL to C's board is not found", async () => {
  test.setTimeout(120_000);
  // His own default (Goals) still wins.
  expect(await landing(bob)).toBe(`${BASE}/goals`);
  const header = nav(bob);
  await expect(header).toBeVisible({ timeout: 30_000 });
  const TABS = ["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Roadmap & Goals", "More", "Members"];
  // Members shows only its icon (USMCPO-98): its name is its aria-label.
  const labels = (
    await header.locator("a, button").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()))
  ).filter((l) => TABS.includes(l));
  expect(labels).toEqual([
    "Backlog",
    "Sprint",
    "Planning",
    "Review & Retro",
    "Dashboard",
    "Roadmap & Goals",
    "More",
    "Members",
  ]);
  await expect(header).not.toContainText("Charlie");
  const more = await openMore(bob);
  await expect(more).toBeVisible();
  await expect(more).not.toContainText("Sprint Charlie");
  await expect(more).not.toContainText("Kanban Charlie");
  await expect(more.getByRole("menuitem", { name: /^Hidden/ })).toHaveCount(0);
  await bob.keyboard.press("Escape");

  await bob.goto(`${BASE}/boards/${slugs.sprintC}`, { waitUntil: "domcontentloaded" });
  await expect(bob.getByText("This page could not be found")).toBeVisible({ timeout: 30_000 });
  // No board content and no tab for it. (The breadcrumb echoes the URL's own
  // slug, which says nothing the viewer did not type.)
  const outsideBreadcrumb = await bob
    .getByText("Sprint Charlie")
    .evaluateAll((els) => els.filter((e) => !e.closest('nav[aria-label="Breadcrumb"]')).length);
  expect(outsideBreadcrumb).toBe(0);
});

test("Carol (no default) lands on the Sprint slot's board, never on C's KANBAN default", async () => {
  test.setTimeout(120_000);
  const at = await landing(carol);
  expect(at).toBe(`${BASE}/boards/${slugs.sprintShared}`);
  expect(at).not.toContain(slugs.kanbanC);
});

test("Bob: the picker chooses which boards the slots open", async () => {
  test.setTimeout(180_000);
  await bob.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
  const sprintTab = nav(bob).getByRole("link", { name: "Sprint", exact: true });
  await expect(sprintTab).toBeVisible({ timeout: 30_000 });

  // C: Bob may not see C's board, so the shared one, with no fallback note.
  await pickTeam(bob, "Charlie");
  await expect(sprintTab).toHaveAttribute("href", `${BASE}/boards/${slugs.sprintShared}`);
  await sprintTab.click();
  await onBoard(bob, slugs.sprintShared);
  // The lock and the notes are one button whose name is the text (USMCPO-98).
  await expect(bob.getByRole("button", { name: /No board for|No shared board/ })).toHaveCount(0);

  // A from the Sprint page: the page moves to A's board.
  await pickTeam(bob, "Alpha");
  await onBoard(bob, slugs.sprintA);
  await expect(sprintTab).toHaveAttribute("href", `${BASE}/boards/${slugs.sprintA}`);

  // B on the Sprint page: the page moves to B's board. Bravo's save is awaited
  // before the reload below (§16 fix 6: the reload test checks the saved value).
  const bravoSaved = bob.waitForResponse(
    (r) => r.url().endsWith("/tab-prefs") && r.request().method() === "PUT" && (r.request().postData() ?? "").includes(ids.B),
  );
  await pickTeam(bob, "Bravo");
  await onBoard(bob, slugs.sprintB);
  await expect(bob.getByRole("button", { name: "This board belongs to Bravo" })).toBeVisible();
  // The board still puts its auto-picked sprint in the address bar.
  await bob.waitForURL((u) => u.pathname === `${BASE}/boards/${slugs.sprintB}` && u.searchParams.has("interval"), { timeout: 30_000 });

  // Backlog with B: only A's board exists, so it shows with the fallback note.
  await nav(bob).getByRole("link", { name: "Backlog", exact: true }).click();
  await bob.waitForURL(`**${BASE}/boards/${slugs.backlogA}`, { timeout: 30_000 });
  await expect(bob.getByRole("button", { name: /No board for Bravo; showing Alpha's board/ })).toBeVisible({ timeout: 30_000 });

  // The choice is saved: a reload keeps B.
  expect((await bravoSaved).ok()).toBe(true);
  await bob.reload({ waitUntil: "domcontentloaded" });
  await expect(teamPicker(bob)).toContainText("Bravo", { timeout: 30_000 });
});

// USMCPO-73. The Sprint board adds `?interval=` to the address bar 200 ms after
// it mounts. With the sprint list held, the move is made first; with the move's
// response held, it is still pending when that write comes due.
for (const how of ["tab", "team"] as const) {
  test(`Bob: a ${how} picked while the Sprint board opens is not undone by its URL write`, async () => {
    test.setTimeout(120_000);
    const page = await bob.context().newPage();
    const from = `${BASE}/boards/${slugs.sprintA}`;
    const to = `${BASE}/boards/${how === "tab" ? slugs.backlogA : slugs.sprintB}`;
    let releaseSprints!: () => void;
    let releaseMove!: () => void;
    const sprints = new Promise<void>((r) => (releaseSprints = r));
    const move = new Promise<void>((r) => (releaseMove = r));
    const lateWrites: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (r.headers()["rsc"] && u.pathname === from && u.searchParams.has("interval")) lateWrites.push(r.url());
    });
    try {
      await page.route((u) => u.pathname.endsWith(`/projects/${ids.project}/intervals`), async (route) => {
        await sprints;
        await route.continue().catch(() => {});
      });
      await page.route((u) => u.pathname === to, async (route) => {
        const h = route.request().headers();
        if (h["rsc"] && !h["next-router-prefetch"]) await move;
        await route.continue().catch(() => {});
      });
      await page.goto(from, { waitUntil: "domcontentloaded" });
      await pickTeam(page, "Alpha");
      const asked = page.waitForRequest(
        (r) => new URL(r.url()).pathname === to && !!r.headers()["rsc"] && !r.headers()["next-router-prefetch"],
        { timeout: 30_000 },
      );
      if (how === "tab") await nav(page).getByRole("link", { name: "Backlog", exact: true }).click();
      else await pickTeam(page, "Bravo");
      await asked;
      releaseSprints();
      await expect(page.getByText(TITLES.alpha, { exact: true })).toBeVisible({ timeout: 30_000 });
      // Timers fire in order: when this one has, the board's 200 ms one has too.
      await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
      // Setup check only: the move's response is held, so this holds on main too.
      expect(new URL(page.url()).pathname).toBe(from);
      expect(lateWrites).toEqual([]);
      releaseMove();
      await page.waitForURL((u) => u.pathname === to, { timeout: 30_000 });
    } finally {
      releaseSprints();
      releaseMove();
      await page.close();
    }
  });
}

test("Bob: More hide and reorder survive a reload", async () => {
  test.setTimeout(120_000);
  await bob.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
  await expect(nav(bob)).toBeVisible({ timeout: 30_000 });
  const entries = async () => {
    const menu = await openMore(bob);
    await expect(menu.locator("a[role=menuitem]").first()).toBeVisible();
    const names = await menu.locator("a[role=menuitem]").allTextContents();
    await bob.keyboard.press("Escape");
    return names;
  };
  const before = await entries();
  expect(before.length).toBeGreaterThanOrEqual(3);

  const menu = await openMore(bob);
  await menu.getByRole("menuitem", { name: "Arrange More…" }).click();
  const dialog = bob.getByRole("dialog", { name: "Arrange More" });
  await expect(dialog).toBeVisible();
  const saved = (method: string) =>
    bob.waitForResponse((r) => r.url().endsWith("/tab-prefs") && r.request().method() === method && r.ok());
  let wait = saved("PUT");
  await dialog.getByRole("button", { name: `Move ${before[1]} up` }).click();
  await wait;
  wait = saved("PUT");
  await dialog.getByRole("button", { name: `Hide ${before[2]}` }).click();
  await wait;
  await bob.keyboard.press("Escape");

  await bob.reload({ waitUntil: "domcontentloaded" });
  await expect(nav(bob)).toBeVisible({ timeout: 30_000 });
  const after = await entries();
  expect(after.slice(0, 2)).toEqual([before[1], before[0]]);
  expect(after).not.toContain(before[2]);
  const m = await openMore(bob);
  await expect(m.getByRole("menuitem", { name: /^Hidden \(1\)/ })).toBeVisible();
  await bob.keyboard.press("Escape");
});

test("Alice: Create on the empty Dashboard slot lands on the new board and the tab links to it", async () => {
  test.setTimeout(120_000);
  await alice.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
  const dashTab = nav(alice).getByRole("link", { name: "Dashboard", exact: true });
  await expect(dashTab).toHaveAttribute("href", `${BASE}/slot/dashboard`, { timeout: 30_000 });
  await dashTab.click();
  await alice.waitForURL(`**${BASE}/slot/dashboard`, { timeout: 30_000 });
  await expect(alice.getByText("No board you can see for this tab.")).toBeVisible({ timeout: 30_000 });
  await alice.getByRole("button", { name: "Set up Dashboard" }).click();
  await alice.waitForURL(new RegExp(`${BASE}/boards/[^/]+$`), { timeout: 30_000 });
  const boardPath = new URL(alice.url()).pathname;
  await expect(dashTab).toHaveAttribute("href", boardPath, { timeout: 30_000 });
});

// §16 fix 6: a team picked just before leaving the page is still saved. The
// first save is held, so the last pick is still waiting in the queue when the
// page leaves; the page-leave flush must carry it.
test("Bob: two quick picks, then leaving the page, still saves the last one", async () => {
  test.setTimeout(120_000);
  const page = await bob.context().newPage();
  let held = 0;
  await page.route("**/tab-prefs", async (route) => {
    if (route.request().method() === "PUT" && held++ === 0) await new Promise((r) => setTimeout(r, 2_000));
    await route.continue().catch(() => {}); // the page may be gone by now
  });
  await page.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
  await expect(nav(page)).toBeVisible({ timeout: 30_000 });
  await pickTeam(page, "Alpha");
  await pickTeam(page, "Charlie");
  await page.goto("about:blank"); // pagehide: the flush goes out
  await page.close();
  // The flush lands a moment later: open fresh pages until one shows it.
  await expect(async () => {
    const check = await bob.context().newPage();
    try {
      await check.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
      await expect(teamPicker(check)).toContainText("Charlie", { timeout: 10_000 });
    } finally {
      await check.close();
    }
  }).toPass({ timeout: 60_000 });
});

/** 1b-ii: Backlog, Sprint and Review narrow to the picked team. */
async function teamViewsJourney(cql: boolean) {
  await setQueryLanguage(alice.request, cql);
  const filterSurface = (page: Page) =>
    cql ? page.getByRole("group", { name: "How to filter" }) : page.getByRole("button", { name: /More filters|Fewer filters/ });

  await bob.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
  await expect(nav(bob)).toBeVisible({ timeout: 30_000 });
  await pickTeam(bob, "Alpha");

  // Backlog (A's board): A's own and Alice's items; not B's; done and
  // cancelled hidden until asked for.
  await nav(bob).getByRole("link", { name: "Backlog", exact: true }).click();
  await bob.waitForURL(`**${BASE}/boards/${slugs.backlogA}`, { timeout: 30_000 });
  await expect(filterSurface(bob).first()).toBeVisible({ timeout: 30_000 });
  // Exactly one filter surface: the other one must not render.
  await expect(
    cql ? bob.getByRole("button", { name: /More filters|Fewer filters/ }) : bob.getByRole("group", { name: "How to filter" }),
  ).toHaveCount(0);
  await expect(bob.getByText(TITLES.alpha, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(bob.getByText(TITLES.alice, { exact: true })).toBeVisible();
  await expect(bob.getByText(TITLES.bravo, { exact: true })).toHaveCount(0);
  await expect(bob.getByText(TITLES.done, { exact: true })).toHaveCount(0);
  await expect(bob.getByText(TITLES.obe, { exact: true })).toHaveCount(0);
  await bob.getByLabel("Show done and cancelled").check();
  await expect(bob.getByText(TITLES.done, { exact: true })).toBeVisible();
  await expect(bob.getByText(TITLES.obe, { exact: true })).toBeVisible();

  // Sprint (A's board), and a URL that also names team B: still one filter.
  for (const url of [`${BASE}/boards/${slugs.sprintA}`, `${BASE}/boards/${slugs.sprintA}?team=${ids.B}`]) {
    await bob.goto(url, { waitUntil: "domcontentloaded" });
    await expect(filterSurface(bob).first()).toBeVisible({ timeout: 30_000 });
    await expect(bob.getByText(TITLES.alpha, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(bob.getByText(TITLES.alice, { exact: true })).toBeVisible();
    await expect(bob.getByText(TITLES.bravo, { exact: true })).toHaveCount(0);
  }

  // The Review board belongs to B: it keeps its team, and offers no team select.
  await bob.goto(`${BASE}/boards/${slugs.reviewB}`, { waitUntil: "domcontentloaded" });
  await expect(bob.getByRole("button", { name: "This board belongs to Bravo" })).toBeVisible({ timeout: 30_000 });
  await expect(bob.locator("#ceremony-team")).toHaveCount(0);
}

test("Bob: the board views follow the picked team (query language off)", async () => {
  test.setTimeout(180_000);
  await teamViewsJourney(false);
});

test("Bob: the board views follow the picked team (query language on)", async ({ browser }) => {
  test.setTimeout(180_000);
  try {
    await teamViewsJourney(true);
  } finally {
    await resetQueryLanguage(browser);
  }
});

// #1511 review fix 1: the picker, lock chip and fallback note truncate, so a
// long team name never pushes the tabs out of the header. toBeInViewport, not
// toBeVisible: a tab scrolled out of the strip's overflow is still "visible".
test("Alice: a long team name keeps the tabs in view", async () => {
  test.setTimeout(120_000);
  const P = `/api/v1/orgs/${ids.org}/projects/${ids.project}`;
  const long = `Long ${"Team Name ".repeat(7)}End`; // 80 is the team-name limit
  ids.long = (await api<{ id: string }>(alice, "POST", `${P}/teams`, { name: long })).id;
  // A's Backlog board: the long team has no Backlog board, so the trigger, the
  // lock chip (Alpha) and the fallback note all show at once.
  await alice.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "domcontentloaded" });
  await expect(nav(alice)).toBeVisible({ timeout: 30_000 });
  await pickTeam(alice, long);
  await expect(alice.getByRole("button", { name: `This board belongs to Alpha. No board for ${long}; showing Alpha's board` })).toBeVisible({
    timeout: 30_000,
  });
  // The picker is capped, so the tab strip keeps room for its tabs. (At the
  // 1280px test width the strip scrolls even with short names, so Members is
  // not the check: the first tab and the strip's own width are.)
  await expect(nav(alice).getByRole("link", { name: "Backlog", exact: true })).toBeInViewport();
  const picker = await alice.getByTestId("team-picker").boundingBox();
  const strip = await nav(alice).boundingBox();
  expect(picker!.width).toBeLessThanOrEqual(384);
  expect(strip!.width).toBeGreaterThanOrEqual(150);
  await pickTeam(alice, "All teams");
});

// USMCPO-88: a very long team name (no spaces, at the 80-character limit) can
// be read in full in the header picker: the closed picker keeps its "…" (the
// header is one row) and shows the name in its tooltip; the open list wraps
// it. Each test sets up its own team, so either can run alone after the
// turn-on test (the file is serial).
const LONG_W = "W".repeat(80);
const PICKER_HELP = "Filters the five board tabs. It does not change who can see what.";
async function ensureLongTeam() {
  ids.longW ??= (
    await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${ids.org}/projects/${ids.project}/teams`, { name: LONG_W })
  ).id;
  return ids.longW;
}
/** Pick a team and wait until its save is back (no reload races a save). */
async function pickAndSave(page: Page, name: string, teamValue: string) {
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/tab-prefs") &&
      r.request().method() === "PUT" &&
      (r.request().postData() ?? "").includes(teamValue) &&
      r.ok(),
  );
  await pickTeam(page, name);
  await saved;
}
/** The picked team's label in the closed picker (the trigger's own text also holds the chevron). */
const pickerValue = (page: Page) => teamPicker(page).locator(".truncate").first();
/** Back to All teams, only if something else is picked (the same value sends no save). */
async function resetTeam(page: Page) {
  if ((await page.getByRole("listbox").count()) > 0) await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  if (((await pickerValue(page).textContent()) ?? "").trim() !== "All teams") {
    await pickAndSave(page, "All teams", "__all__");
  }
}
/** Open the team list from the keyboard (retry while a press lands before hydration). */
async function openListByKeyboard(page: Page) {
  await expect(async () => {
    if ((await teamPicker(page).getAttribute("aria-expanded")) !== "true") {
      await teamPicker(page).focus();
      await page.keyboard.press("Enter");
    }
    await expect(page.getByRole("listbox")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
type Rect = { left: number; top: number; right: number; bottom: number };
type ListGeom = {
  popup: Rect;
  visible: Rect;
  option: Rect;
  optScroll: { sw: number; cw: number; sh: number; ch: number };
  lines: Rect[];
};
/** One read of the open list: the popup, the visible area, the long option and its text lines. */
async function listGeom(page: Page, name: string): Promise<ListGeom> {
  return page.evaluate((name) => {
    const r = (e: Element): Rect => {
      const b = e.getBoundingClientRect();
      return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    };
    const popup = document.querySelector("[data-slot=select-content]")!;
    const list = document.querySelector("[role=listbox]")!;
    const option = [...document.querySelectorAll("[role=option]")].find((o) => o.textContent === name)!;
    // The visible area: the popup and the list both clip, so intersect them.
    const p = r(popup);
    const l = r(list);
    const visible = {
      left: Math.max(p.left, l.left),
      top: Math.max(p.top, l.top),
      right: Math.min(p.right, l.right),
      bottom: Math.min(p.bottom, l.bottom),
    };
    // The name's own text node only (not the check mark).
    const walker = document.createTreeWalker(option, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !(node.textContent ?? "").trim()) node = walker.nextNode();
    const range = document.createRange();
    range.selectNodeContents(node!);
    const lines = [...range.getClientRects()]
      .filter((b) => b.width > 0)
      .map((b) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom }));
    const o = option as HTMLElement;
    return {
      popup: p,
      visible,
      option: r(option),
      optScroll: { sw: o.scrollWidth, cw: o.clientWidth, sh: o.scrollHeight, ch: o.clientHeight },
      lines,
    };
  }, name);
}
/** The list's boxes once two spaced reads agree (covers the open animation). */
async function listSettled(page: Page, name: string): Promise<ListGeom> {
  let last = "";
  let geom = {} as ListGeom;
  await expect(async () => {
    geom = await listGeom(page, name);
    const now = JSON.stringify(geom);
    const same = geom.lines.length > 0 && now === last;
    last = now;
    expect(same).toBe(true);
  }).toPass({ timeout: 30_000, intervals: [250, 250, 500] });
  return geom;
}
const inside = (a: Rect, b: Rect) =>
  a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;

test("Alice: the header picker shows a long team name in full on hover (USMCPO-88)", async () => {
  test.setTimeout(120_000);
  const longId = await ensureLongTeam();
  try {
    await alice.setViewportSize({ width: 1280, height: 800 });
    await alice.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "domcontentloaded" });
    await expect(nav(alice)).toBeVisible({ timeout: 30_000 });
    const band = teamPicker(alice).locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' border-b ')][1]");
    const before = (await band.boundingBox())!.height;
    await pickAndSave(alice, LONG_W, longId);

    await expect(teamPicker(alice)).toHaveAccessibleName("Team");
    await expect(pickerValue(alice)).toHaveText(LONG_W);
    // The tooltip: the full name, then the picker's help (Q5).
    await expect(pickerValue(alice)).toHaveAttribute("title", `${LONG_W}\n${PICKER_HELP}`);
    await pickerValue(alice).hover();
    const value = (await pickerValue(alice).boundingBox())!;
    expect(value.width).toBeGreaterThan(0);

    // Still one header row, and the tabs keep their room (#1511).
    expect(Math.abs((await band.boundingBox())!.height - before)).toBeLessThanOrEqual(1);
    await expect(nav(alice).getByRole("link", { name: "Backlog", exact: true })).toBeInViewport();
  } finally {
    await resetTeam(alice);
  }
});

test("Alice: the team list wraps a long team name inside the list (USMCPO-88)", async () => {
  test.setTimeout(180_000);
  const longId = await ensureLongTeam();
  const sizes = [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ];
  try {
    await alice.setViewportSize(sizes[0]);
    await alice.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "domcontentloaded" });
    await expect(nav(alice)).toBeVisible({ timeout: 30_000 });
    // Alice is on Alpha only, so with no saved pick the header shows Alpha.
    if (((await pickerValue(alice).textContent()) ?? "").trim() !== "All teams") {
      await pickAndSave(alice, "All teams", "__all__");
    }
    for (const selected of [false, true]) {
      if (selected) {
        await alice.setViewportSize(sizes[0]);
        await pickAndSave(alice, LONG_W, longId);
      }
      for (const size of sizes) {
        const at = `${selected ? "long team picked" : "All teams picked"}, ${size.width}px`;
        await alice.setViewportSize(size);
        await alice.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "domcontentloaded" });
        await expect(pickerValue(alice)).toHaveText(selected ? LONG_W : "All teams", { timeout: 30_000 });
        // At phone width the picker may sit on its own line under the name;
        // it is at least partly in view either way.
        if (size.width === 390) await expect(teamPicker(alice)).toBeInViewport();
        await openListByKeyboard(alice);
        const option = alice.getByRole("option", { name: LONG_W, exact: true });
        await expect(option).toHaveAttribute("aria-selected", String(selected));
        let g = await listSettled(alice, LONG_W);
        if (selected) {
          // The picked team is in view on open, with no scrolling by the test.
          expect.soft(inside(g.option, g.visible), `${at}: picked option in view on open`).toBe(true);
        } else {
          await option.scrollIntoViewIfNeeded();
          g = await listSettled(alice, LONG_W);
        }
        expect.soft(g.optScroll.sw, `${at}: option scrollWidth <= clientWidth`).toBeLessThanOrEqual(g.optScroll.cw + 1);
        expect.soft(g.optScroll.sh, `${at}: option scrollHeight <= clientHeight`).toBeLessThanOrEqual(g.optScroll.ch + 1);
        const tops = new Set(g.lines.map((b) => Math.round(b.top)));
        expect.soft(tops.size, `${at}: the name wraps onto more than one line`).toBeGreaterThan(1);
        for (const line of g.lines) {
          expect.soft(inside(line, g.option), `${at}: text line inside its option ${JSON.stringify(line)} ${JSON.stringify(g.option)}`).toBe(true);
          expect.soft(inside(line, g.visible), `${at}: text line inside the visible list ${JSON.stringify(line)} ${JSON.stringify(g.visible)}`).toBe(true);
        }
        const viewport = { left: 0, top: 0, right: size.width, bottom: size.height };
        expect.soft(inside(g.popup, viewport), `${at}: list inside the screen ${JSON.stringify(g.popup)}`).toBe(true);
        await alice.keyboard.press("Escape");
        await expect(alice.getByRole("listbox")).toHaveCount(0);
        await expect(teamPicker(alice)).toBeFocused();
      }
    }
  } finally {
    await resetTeam(alice);
  }
});

// ─── USMCPO-98 Phase A: the header row fits and never moves on a tab click ───

/** Start recording, every animation frame, the left edge of the nav and of each
 *  header control, and the nav's scrollLeft; keep the largest change. */
async function startHeaderSampler(page: Page) {
  await page.evaluate(() => {
    type Geo = Record<string, number>;
    const w = window as unknown as { __tl98?: { on: boolean; base: Geo | null; max: number; worst: string } };
    const read = (): Geo => {
      const n = document.querySelector('nav[aria-label="Project tabs"]') as HTMLElement;
      const left = (el: Element | null | undefined) => (el ? Math.round(el.getBoundingClientRect().left) : -1);
      const buttons = [...n.querySelectorAll("button")];
      const g: Geo = {
        navLeft: left(n),
        navTop: Math.round(n.getBoundingClientRect().top),
        scroll: Math.round(n.scrollLeft),
        spot: left(n.querySelector('[data-testid="slot-actions"]')),
        rg: left(buttons.find((b) => /Roadmap & Goals/.test(b.textContent ?? ""))),
        more: left(buttons.find((b) => /^More/.test((b.textContent ?? "").trim()))),
      };
      n.querySelectorAll(":scope > div > a, :scope > a").forEach((a, i) => (g[`link${i}`] = left(a)));
      return g;
    };
    const s = { on: true, base: null as Geo | null, max: 0, worst: "", events: [] as string[] };
    w.__tl98 = s;
    // Diagnostics for a failure (USMCPO-98, CI only): what scrolled or focused
    // during the click, and whether the nav element was replaced.
    const t0 = performance.now();
    const label = (e: Element | null) => (e ? `${e.tagName}:${e.getAttribute("aria-label") ?? (e.textContent ?? "").trim().slice(0, 18)}` : "none");
    const nav0 = document.querySelector('nav[aria-label="Project tabs"]') as HTMLElement;
    let lastShell = "";
    const log = (m: string) => s.events.length < 25 && s.events.push(`${Math.round(performance.now() - t0)}ms ${m}`);
    const onScroll = (e: Event) => {
      const n = e.target as HTMLElement;
      if (n.matches?.('nav[aria-label="Project tabs"]')) log(`scroll ${Math.round(n.scrollLeft)} active=${label(document.activeElement)}`);
    };
    const onFocus = (e: FocusEvent) => log(`focus ${label(e.target as Element)}`);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("focusin", onFocus, true);
    const tick = () => {
      if (!s.on) {
        document.removeEventListener("scroll", onScroll, true);
        document.removeEventListener("focusin", onFocus, true);
        return;
      }
      if (document.querySelector('nav[aria-label="Project tabs"]') !== nav0) log("nav element replaced");
      // What sits left of the header: the sidebar's width and <main>'s left edge.
      const aside = document.querySelector("aside")?.getBoundingClientRect();
      const mainL = document.querySelector("main")?.getBoundingClientRect().left;
      const shell = `aside=${aside ? `${Math.round(aside.left)}+${Math.round(aside.width)}` : "-"} main=${mainL === undefined ? "-" : Math.round(mainL)}`;
      if (shell !== lastShell) log(shell);
      lastShell = shell;
      const g = read();
      if (!s.base) s.base = g;
      for (const k of Object.keys(g)) {
        const d = Math.abs(g[k] - (s.base[k] ?? g[k]));
        if (d > s.max) {
          s.max = d;
          s.worst = `${k}: ${s.base[k]} -> ${g[k]}`;
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
async function stopHeaderSampler(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as { __tl98: { on: boolean; max: number; worst: string; events: string[] } }).__tl98;
    s.on = false;
    return { max: s.max, worst: s.worst, events: s.events };
  });
}
/**
 * Wait until the page's stylesheets and fonts are in, then until the nav's
 * scroll, position and size and the header block's size read the same for 20
 * frames in a row (5s at most). The CI dev server builds CSS on demand, so a
 * fresh page can lay out once without the header's rules and then again with
 * them (USMCPO-98: a 97px tab row that was 262px a moment later).
 */
async function headerSettled(page: Page) {
  await page.waitForFunction(
    () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every((l) => l.sheet !== null),
    undefined,
    { timeout: 30_000 },
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const ok = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        let last = "";
        let same = 0;
        const t0 = performance.now();
        const tick = () => {
          const n = document.querySelector('nav[aria-label="Project tabs"]') as HTMLElement;
          const r = n.getBoundingClientRect();
          const p = n.parentElement!.getBoundingClientRect();
          const now = `${n.scrollLeft}|${r.left}|${r.top}|${r.width}|${p.width}|${p.height}`;
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 20) return resolve(true);
          if (performance.now() - t0 > 5000) return resolve(false);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  expect(ok, "the header settled").toBe(true);
}
/**
 * Scroll a tab fully into the tab row before a test clicks it. Playwright's
 * own pre-click scroll (and scrollIntoViewIfNeeded) leaves a partly visible
 * tab alone or scrolls it later, which would read as the header moving.
 * Test-only: the app has no scroll code (USMCPO-98).
 */
async function intoRow(l: Locator) {
  await l.evaluate((e) => e.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" }));
}
/** Click each slot, then Members; nothing in the header may move, not even for a frame. */
async function clickEveryTabWithoutMoving(page: Page, at: string) {
  for (const name of ["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Members"]) {
    const link = nav(page).getByRole("link", { name, exact: true });
    await intoRow(link);
    await headerSettled(page);
    await startHeaderSampler(page);
    const href = (await link.getAttribute("href"))!;
    // A plain mouse click at the tab, as a person clicks: Playwright's own
    // click scrolls and retries first, which would read as the header moving.
    const box = (await link.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // Wait until the tab itself is what a click at its centre would hit: the
    // app animates page changes, and while that runs a click lands on the
    // page snapshot instead (Playwright's own click then scrolls and retries).
    const onTop = () => page.evaluate(
      ([px, py, h]) => {
        const e = document.elementFromPoint(px, py);
        const a = e?.closest("a");
        if (a && a.getAttribute("href") === h) return "ok";
        let n: Element | null | undefined = e;
        const path: string[] = [];
        for (let i = 0; n && i < 5; i++, n = n.parentElement) path.push(`${n.tagName.toLowerCase()}.${String(n.className).slice(0, 60)}${n.getAttribute("role") ? `[role=${n.getAttribute("role")}]` : ""}`);
        const nav = document.querySelector('nav[aria-label="Project tabs"]')!;
        const pe = (q: Element | null) => (q ? getComputedStyle(q).pointerEvents : "-");
        const open = [...document.querySelectorAll('[role="dialog"],[role="menu"],[role="listbox"],[data-open],[inert]')]
          .map((q) => `${q.tagName.toLowerCase()}[${q.getAttribute("role") ?? ""}]${q.hasAttribute("inert") ? "[inert]" : ""}`)
          .slice(0, 6);
        const nb = nav.getBoundingClientRect();
        return `${path.join(" < ")} | point ${Math.round(px)},${Math.round(py)} nav ${Math.round(nb.left)},${Math.round(nb.top)} ${Math.round(nb.width)}x${Math.round(nb.height)} | pointer-events body=${pe(document.body)} main=${pe(document.querySelector("main"))} nav=${pe(nav)} | open: ${open.join(", ") || "none"} | scrollY=${scrollY} main.scrollTop=${document.querySelector("main")?.scrollTop}`;
      },
      [x, y, href] as const,
    );
    await expect.poll(onTop, { message: `${at}, ${name}: something covers the tab`, timeout: 15_000 }).toBe("ok");
    await page.mouse.click(x, y);
    await page.waitForURL((u) => u.pathname === href, { timeout: 30_000 });
    await expect(link).toHaveAttribute("aria-current", "page", { timeout: 30_000 });
    await headerSettled(page);
    await page.waitForTimeout(500);
    await headerSettled(page);
    const { max, worst, events } = await stopHeaderSampler(page);
    const extra = max > 1 ? ` | events: ${events.join("; ")} | ${await headerDiag(page)}` : "";
    expect(max, `${at}, ${name}: the header moved (${worst})${extra}`).toBeLessThanOrEqual(1);
  }
}
const boxOf = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error(`no box (hidden or missing): ${l}`);
  return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height };
};
const overlaps = (a: Rect, b: Rect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;

/** One line of facts about the header for a failure message (CI-only failures, USMCPO-98). */
async function headerDiag(page: Page): Promise<string> {
  return page.evaluate(() => {
    const n = document.querySelector('nav[aria-label="Project tabs"]') as HTMLElement | null;
    if (!n) return "diag: no nav";
    const r = (e: Element) => {
      const b = e.getBoundingClientRect();
      return `${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)}`;
    };
    const cs = getComputedStyle(n);
    const block = n.parentElement!;
    const kids = [...block.children].map((c) => `<${c.tagName.toLowerCase()} class="${c.className}"> ${r(c)}`);
    const rule = [...document.styleSheets].some((sh) => {
      try {
        return [...sh.cssRules].some((x) => x.cssText.includes("240px"));
      } catch {
        return false;
      }
    });
    return `diag: viewport ${innerWidth}x${innerHeight}; nav ${r(n)} minWidth=${cs.minWidth} flex=${cs.flex} scroll=${Math.round(n.scrollLeft)}/${n.scrollWidth - n.clientWidth} class="${n.className}"; block <${block.tagName.toLowerCase()} class="${block.className}"> ${r(block)}; kids: ${kids.join(" || ")}; 240px rule in CSS: ${rule}; active=${document.activeElement?.tagName}:${document.activeElement?.getAttribute("aria-label") ?? (document.activeElement?.textContent ?? "").trim().slice(0, 18)}`;
  });
}

/**
 * The header at one width (USMCPO-98): the actions sit on the first line, the
 * tab row is at least 240px wide or has its own full line, no two controls
 * overlap, and the last slot and Members can be scrolled into view. Returns
 * whether the header is one line.
 */
async function headerAt(page: Page, width: number, at: string): Promise<boolean> {
  await page.setViewportSize({ width, height: 900 });
  await headerSettled(page);
  const main = page.getByRole("main");
  const keyChip = main.getByText(KEY, { exact: true }).first();
  const key = await boxOf(keyChip);
  const row = await boxOf(nav(page));
  const line = await boxOf(nav(page).locator("xpath=.."));
  const settings = await boxOf(page.getByRole("link", { name: "Project settings" }));
  expect(settings.top < key.bottom && key.top < settings.bottom, `${at}: the actions are on the first line`).toBe(true);
  const rowW = row.right - row.left;
  const lineW = line.right - line.left;
  const diag = await headerDiag(page);
  expect(rowW >= 239 || Math.abs(rowW - lineW) <= 1, `${at}: tab row ${rowW}px wide (its line ${lineW}px) | ${diag}`).toBe(true);
  const oneLine = row.top < key.bottom - 1;
  if (!oneLine) expect(row.top, `${at}: the tabs sit below the identity`).toBeGreaterThanOrEqual(key.bottom - 1);
  const controls = [
    keyChip,
    main.getByRole("heading", { level: 1 }).first(),
    teamPicker(page),
    page.getByTestId("team-picker-status"),
    nav(page),
    page.getByRole("link", { name: "Import" }),
    page.getByRole("link", { name: "Project settings" }),
  ];
  if (await page.getByRole("link", { name: "Intervals" }).count()) controls.push(page.getByRole("link", { name: "Intervals" }));
  const boxes = await Promise.all(controls.map(boxOf));
  for (let a = 0; a < boxes.length; a++)
    for (let b = a + 1; b < boxes.length; b++)
      expect(overlaps(boxes[a], boxes[b]), `${at}: ${controls[a]} ${JSON.stringify(boxes[a])} and ${controls[b]} ${JSON.stringify(boxes[b])} overlap | ${diag}`).toBe(false);
  // Nothing is squeezed unusable, and the header stays inside the screen.
  expect(boxes[1].right - boxes[1].left, `${at}: the project name keeps some width`).toBeGreaterThanOrEqual(60);
  expect(boxes[2].right - boxes[2].left, `${at}: the team picker stays readable`).toBeGreaterThanOrEqual(95);
  const vw = page.viewportSize()!.width;
  for (let a = 0; a < boxes.length; a++) expect(boxes[a].right, `${at}: ${controls[a]} inside the screen`).toBeLessThanOrEqual(vw + 1);
  for (const name of ["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Members"]) {
    const l = nav(page).getByRole("link", { name, exact: true });
    await intoRow(l);
    await headerSettled(page);
    expect(inside(await boxOf(l), await boxOf(nav(page))), `${at}: ${name} can be scrolled into view`).toBe(true);
  }
  await nav(page).evaluate((n) => n.scrollTo({ left: 0, behavior: "instant" }));
  return oneLine;
}

test("Alice: at every width the tabs keep at least 240px or get their own line, the actions stay on line 1, and no tab click moves the header (USMCPO-98)", async () => {
  test.setTimeout(480_000);
  const P = `/api/v1/orgs/${ids.org}/projects/${ids.project}`;
  const widths = [768, 1024, 1280, 1440, 1512, 1920];
  const open = async () => {
    await alice.setViewportSize({ width: 1920, height: 900 });
    await alice.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "load" });
    await expect(nav(alice)).toBeVisible({ timeout: 30_000 });
    await expect(alice.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
  };
  try {
    await open();
    expect(await headerAt(alice, 1920, "1920"), "1920: one line").toBe(true);
    expect(await headerAt(alice, 768, "768"), "768 with the sidebar open: two lines").toBe(false);
    for (const w of widths) await headerAt(alice, w, `${w}`);
    await api(alice, "PUT", P, { enabledFeatures: ["goal", "interval"] });
    await open();
    await expect(alice.getByRole("link", { name: "Intervals" })).toBeVisible();
    for (const w of widths) await headerAt(alice, w, `${w} with Intervals`);
    // A long team name: the switch to two lines comes sooner; at 1280 it is
    // still one line and the tab row scrolls.
    const longId = await ensureLongTeam();
    await pickAndSave(alice, LONG_W, longId);
    for (const w of widths) await headerAt(alice, w, `${w} with a long team name`);
    expect(await headerAt(alice, 1280, "1280 long team"), "1280 with a long team name: one line").toBe(true);
    const fit = await nav(alice).evaluate((n) => ({ scroll: n.scrollWidth, client: n.clientWidth }));
    expect(fit.scroll, `1280 with a long team name, the tab row scrolls: ${JSON.stringify(fit)}`).toBeGreaterThan(fit.client);
    // The assistant drawer docked open takes room from the page: at 1024 with
    // the sidebar open, the team picker moves under the name, nothing overlaps.
    await alice.setViewportSize({ width: 1024, height: 900 });
    await alice.getByRole("button", { name: "Open assistant" }).click();
    try {
      await expect(alice.getByRole("button", { name: "Close drawer" })).toBeVisible({ timeout: 15_000 });
      await headerAt(alice, 1024, "1024 with the assistant open and a long team name");
    } finally {
      await alice.getByRole("button", { name: "Close drawer" }).click();
      await expect(alice.getByRole("button", { name: "Close drawer" })).toHaveCount(0);
    }
  } finally {
    try {
      await api(alice, "PUT", P, { enabledFeatures: ["goal"] });
    } finally {
      await resetTeam(alice);
    }
  }
  await open();
  for (const width of [768, 1024, 1280, 1440, 1512]) {
    await alice.setViewportSize({ width, height: 900 });
    await clickEveryTabWithoutMoving(alice, `Alice ${width}`);
  }
});

test("Bob (plain member: Sprint with no actions, Dashboard with his own layout, Planning empty): no tab click moves the header (USMCPO-98)", async () => {
  test.setTimeout(180_000);
  await bob.setViewportSize({ width: 1512, height: 900 });
  await bob.goto(`${BASE}/goals`, { waitUntil: "load" });
  await expect(nav(bob)).toBeVisible({ timeout: 30_000 });
  const spot = nav(bob).getByTestId("slot-actions");
  const spotState = async (name: string) => {
    const link = nav(bob).getByRole("link", { name, exact: true });
    const href = (await link.getAttribute("href"))!;
    await link.click();
    await bob.waitForURL((u) => u.pathname === href, { timeout: 30_000 });
    return spot.getByRole("button").count();
  };
  expect(await spotState("Sprint"), "Sprint: no actions for Bob").toBe(0);
  expect(await spotState("Dashboard"), "Dashboard: Edit my layout").toBe(1);
  expect(await spotState("Planning"), "Planning: empty slot").toBe(0);
  await clickEveryTabWithoutMoving(bob, "Bob 1512");
});

test("Alice on a phone (touch): tabs on their own line, nothing overlaps, 36px status button and \"⋯\" spot, the lock opens on tap (USMCPO-98)", async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ baseURL: origin, hasTouch: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const r = await page.request.post(`${origin}/api/testenv/sign-in`, { data: { email: "alice@test.local" }, headers: { Origin: origin } });
  expect(r.ok()).toBe(true);
  const P = `/api/v1/orgs/${ids.org}/projects/${ids.project}`;
  try {
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const check = async (at: string, width = 390) => {
      await page.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "load" });
      await expect(nav(page)).toBeVisible({ timeout: 30_000 });
      // The full header check (actions on line 1, tab row width, no overlaps,
      // every tab reachable, inside the screen) at this phone width too.
      expect(await headerAt(page, width, at), `${at}: the tabs are on their own line`).toBe(false);
      const controls = [
        page.getByRole("main").getByText(KEY, { exact: true }).first(),
        page.getByRole("main").getByRole("heading", { level: 1 }).first(),
        teamPicker(page),
        page.getByTestId("team-picker-status"),
        page.getByRole("link", { name: "Import" }),
        page.getByRole("link", { name: "Project settings" }),
      ];
      if (await page.getByRole("link", { name: "Intervals" }).count()) controls.push(page.getByRole("link", { name: "Intervals" }));
      const boxes = await Promise.all(controls.map(boxOf));
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++)
          expect(overlaps(boxes[i], boxes[j]), `${at}: header controls ${i} and ${j} overlap`).toBe(false);
      const navWidth = (await nav(page).boundingBox())!.width;
      for (const name of ["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard"]) {
        expect(navWidth, `${at}: the nav holds ${name}`).toBeGreaterThanOrEqual((await nav(page).getByRole("link", { name, exact: true }).boundingBox())!.width);
      }
    };
    await check("390");
    // The status button itself is 36px; the "⋯" is 32px inside a fixed 36px spot (plan).
    expect((await page.getByTestId("team-picker-status").getByRole("button").boundingBox())!.width).toBeCloseTo(36, 0);
    expect((await nav(page).getByTestId("slot-actions").boundingBox())!.width).toBeCloseTo(36, 0);
    const members = (await nav(page).getByRole("link", { name: "Members" }).boundingBox())!;
    expect(Math.min(members.width, members.height), `Members touch target ${JSON.stringify(members)}`).toBeGreaterThanOrEqual(36);
    await page.getByRole("button", { name: /^This board belongs to / }).tap();
    await expect(page.getByRole("dialog", { name: "Board team" })).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    // Tab brings a fully off-screen control into view. (Chrome leaves a
    // partly visible one where it is, so each case starts fully hidden.)
    const inRow = async (l: Locator, what: string) => {
      const box = await boxOf(l);
      const row = await boxOf(nav(page));
      const scrollLeft = await nav(page).evaluate((n) => n.scrollLeft);
      expect(inside(box, row), `${what} ${JSON.stringify(box)} inside the tab row ${JSON.stringify(row)} (scrollLeft ${scrollLeft})`).toBe(true);
    };
    const hidden = async (l: Locator) => {
      const box = await boxOf(l);
      const row = await boxOf(nav(page));
      return box.right <= row.left + 1 || box.left >= row.right - 1;
    };
    const tabUntil = async (l: Locator, key: "Tab" | "Shift+Tab") => {
      for (let i = 0; i < 12; i++) {
        if (await l.evaluate((e) => e === document.activeElement)) break;
        await page.keyboard.press(key);
      }
      await expect(l).toBeFocused();
      await headerSettled(page);
    };
    // Forward: the row at its start, More is out of view on the right.
    const more = nav(page).getByRole("button", { name: "More" });
    await nav(page).evaluate((n) => n.scrollTo({ left: 0, behavior: "instant" }));
    expect(await hidden(more), "More starts out of view").toBe(true);
    await nav(page).getByRole("link", { name: "Backlog", exact: true }).focus();
    await tabUntil(more, "Tab");
    await inRow(more, "More");
    // Backward: the row at its end, the Backlog slot is out of view on the left.
    const backlog = nav(page).getByRole("link", { name: "Backlog", exact: true });
    await nav(page).evaluate((n) => n.scrollTo({ left: n.scrollWidth, behavior: "instant" }));
    expect(await hidden(backlog), "Backlog starts out of view").toBe(true);
    await tabUntil(backlog, "Shift+Tab");
    await inRow(backlog, "Backlog");
    await clickEveryTabWithoutMoving(page, "390 touch");
    // Once more with Intervals on (the seed has it off): still nothing overlaps.
    try {
      await api(alice, "PUT", P, { enabledFeatures: ["goal", "interval"] });
      await page.goto(`${BASE}/boards/${slugs.backlogA}`, { waitUntil: "load" });
      await expect(page.getByRole("link", { name: "Intervals" })).toBeVisible({ timeout: 30_000 });
      await check("390 with Intervals");
      await check("320 with Intervals", 320);
    } finally {
      await api(alice, "PUT", P, { enabledFeatures: ["goal"] });
    }
  } finally {
    await context.close();
  }
});

test("Alice: Rename from Arrange More keeps focus in the rename box; Escape returns to More; the slot \"⋯\" gets focus back (USMCPO-98)", async () => {
  test.setTimeout(120_000);
  await alice.setViewportSize({ width: 1512, height: 900 });
  await alice.goto(`${BASE}/goals`, { waitUntil: "domcontentloaded" });
  await expect(nav(alice)).toBeVisible({ timeout: 30_000 });
  const more = nav(alice).getByRole("button", { name: /^More/ });
  // By keyboard, so focus is on More when Arrange opens: a late focus return
  // from Arrange would then have a live target to pull focus to.
  await openMore(alice);
  await alice.getByRole("menuitem", { name: "Arrange More…" }).press("Enter");
  const arrange = alice.getByRole("dialog", { name: "Arrange More" });
  const rowMenu = arrange.getByRole("button", { name: /^Board actions for / }).first();
  await rowMenu.focus();
  await alice.keyboard.press("Enter");
  // Record every focus move from here: the rename dialog traps focus, so a
  // late return from Arrange would be pulled back and only show up here.
  await alice.evaluate(() => {
    const w = window as unknown as { __focusLog: string[] };
    w.__focusLog = [];
    document.addEventListener("focusin", (e) => {
      const t = e.target as HTMLElement;
      w.__focusLog.push(t.getAttribute("placeholder") === "Board name" ? "input" : `${t.tagName}:${t.getAttribute("aria-label") ?? t.textContent?.trim().slice(0, 20)}`);
    });
  });
  await alice.getByRole("menuitem", { name: "Rename board" }).press("Enter");
  await expect(arrange).toHaveCount(0);
  await alice.waitForTimeout(300);
  const input = alice.getByPlaceholder("Board name");
  await expect(input).toBeFocused();
  const log = await alice.evaluate(() => (window as unknown as { __focusLog: string[] }).__focusLog);
  expect(log.slice(log.indexOf("input")), "once in the rename box, focus never left it").toEqual(["input"]);
  const before = await input.inputValue();
  await alice.keyboard.type("x");
  await expect(input).toHaveValue(`${before}x`);
  await alice.keyboard.press("Escape");
  await expect(more).toBeFocused();

  const sprint = nav(alice).getByRole("link", { name: "Sprint", exact: true });
  const href = (await sprint.getAttribute("href"))!;
  await sprint.click();
  await alice.waitForURL((u) => u.pathname === href, { timeout: 30_000 });
  const dots = nav(alice).getByRole("button", { name: "Board actions for Sprint" });
  await dots.focus();
  await alice.keyboard.press("Enter");
  await alice.getByRole("menuitem", { name: "Rename board" }).press("Enter");
  await expect(alice.getByPlaceholder("Board name")).toBeFocused();
  await alice.keyboard.press("Escape");
  await expect(dots).toBeFocused();
});

test("switch off: Bob's old strip, hidden tab and landing page are back exactly", async () => {
  test.setTimeout(120_000);
  await alice.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  const toggle = alice.getByRole("switch", { name: "Use Team layout" });
  await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
  await flipTeamLayout(toggle, false);
  await expect(nav(alice)).toHaveCount(0, { timeout: 30_000 });

  expect(await landing(bob)).toBe(oldLanding);
  // The Dashboard board made during the test is the only difference allowed.
  const now = (await oldStripLabels(bob)).filter((l) => l !== "Dashboard");
  expect(now).toEqual(oldStrip);
  await expect(bob.getByText("Hidden (1)")).toBeVisible();
  await expect(nav(bob)).toHaveCount(0);
});

/**
 * USMCPO-58 1c — Dashboard "Combined / By team" and the scope tags.
 *
 * Its own project, seeded like 1b's (teams A, B, C; Bob and Carol plain
 * members on A and B; Alice on A), with Team layout switched on through the
 * API, a shared DASHBOARD board and an ACTIVE sprint (created, then started
 * through the API) holding an A item assigned to Alice, a B item (done), a
 * no-team item assigned to Alice, and a no-team item assigned to Bob (on A and
 * B, so it counts in both). Nothing has a due date. So Alpha has 3 items
 * (workload peak 2: Alice; burn-down scope 3), Bravo 2 (1 done; peak 1, scope
 * 2), Charlie and No team none. The viewer is Bob, at desktop width.
 */
test.describe("1c: Dashboard By team", () => {
  const KEY_1C = `TD${STAMP}`;
  const BASE_1C = `/${ORG}/projects/${KEY_1C}`;
  let dashSlug = "";
  /** The project's v1 API path, for tests that add to the seed. */
  let P = "";

  async function seedDashboardProject() {
    const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
    const orgId = orgs.find((o) => o.slug === ORG)!.id;
    const project = await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects`, {
      name: `Team dashboard ${STAMP}`,
      key: KEY_1C,
    });
    P = `/api/v1/orgs/${orgId}/projects/${project.id}`;
    const members = await api<{ id: string; user: { id: string; email: string } }[]>(alice, "GET", `/api/v1/orgs/${orgId}/members`);
    const om = (email: string) => members.find((m) => m.user.email === email)!;
    for (const email of ["bob@test.local", "carol@test.local"]) {
      await api(alice, "PUT", `${P}/members`, { orgMemberId: om(email).id, role: "MEMBER" });
    }
    let pms = await api<{ id: string; email?: string }[]>(alice, "GET", `${P}/members`);
    if (!pms.some((m) => m.email === "alice@test.local")) {
      await api(alice, "PUT", `${P}/members`, { orgMemberId: om("alice@test.local").id, role: "MANAGER" });
      pms = await api<{ id: string; email?: string }[]>(alice, "GET", `${P}/members`);
    }
    const pm = (email: string) => pms.find((m) => m.email === email)!.id;
    const team: Record<string, string> = {};
    for (const [k, name] of [["A", "Alpha"], ["B", "Bravo"], ["C", "Charlie"]] as const) {
      team[k] = (await api<{ id: string }>(alice, "POST", `${P}/teams`, { name })).id;
    }
    for (const t of ["A", "B"]) {
      for (const email of ["bob@test.local", "carol@test.local"]) {
        await api(alice, "POST", `${P}/teams/${team[t]}`, { projectMemberId: pm(email) });
      }
    }
    await api(alice, "POST", `${P}/teams/${team.A}`, { projectMemberId: pm("alice@test.local") });
    await api(alice, "PUT", P, { settings: { teamLayout: true } });

    const dash = await api<{ id: string; slug: string }>(alice, "POST", `${P}/boards`, { name: "Team Dashboard", type: "DASHBOARD" });
    dashSlug = dash.slug;
    const day = 24 * 3600 * 1000;
    // createInterval has no `status`: both are created PLANNED. Starting the
    // sprint (PUT status ACTIVE) also starts its Program Increment.
    const pi = await api<{ id: string }>(alice, "POST", `${P}/intervals`, {
      name: `PI ${STAMP}`, intervalKind: "PROGRAM_INCREMENT",
      startDate: new Date(Date.now() - 30 * day).toISOString(), endDate: new Date(Date.now() + 60 * day).toISOString(),
    });
    const sprint = await api<{ id: string }>(alice, "POST", `${P}/intervals`, {
      name: `Sprint ${STAMP}`, intervalKind: "SPRINT", parentId: pi.id,
      startDate: new Date(Date.now() - 3 * day).toISOString(), endDate: new Date(Date.now() + 10 * day).toISOString(),
    });
    const started = await api<{ status: string }>(alice, "PUT", `${P}/intervals/${sprint.id}`, { status: "ACTIVE" });
    if (started.status !== "ACTIVE") throw new Error(`sprint did not start: ${started.status}`);
    const items: [string, Record<string, unknown>][] = [
      [`TD ${STAMP} Alpha item`, { teamId: team.A, assigneeId: om("alice@test.local").user.id }],
      [`TD ${STAMP} Bravo item`, { teamId: team.B, columnKey: "done" }],
      [`TD ${STAMP} Alice item`, { assigneeId: om("alice@test.local").user.id }],
      [`TD ${STAMP} Bob item`, { assigneeId: om("bob@test.local").user.id }],
    ];
    for (const [title, extra] of items) {
      await api(alice, "POST", `${P}/work-items`, { title, columnKey: "todo", intervalId: sprint.id, ...extra });
    }
  }

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    await seedDashboardProject();
    // Scan the settled UI (as a11y.spec.ts does): with motion reduced, tab
    // colour fades finish at once, so axe never reads a tab mid-fade.
    await bob.emulateMedia({ reducedMotion: "reduce" });
  });

  const grid = (page: Page) => page.locator(".react-grid-layout").first();
  type Boxes = Record<string, { x: number; y: number; w: number; h: number }>;
  /**
   * The cell boxes once two spaced reads agree. Not just the grid's width
   * (FitWidth measures after paint): rows and cells can still move after it.
   */
  async function boxesSettled(page: Page): Promise<Boxes> {
    let last = "";
    let boxes: Boxes = {};
    await expect(async () => {
      boxes = await cellBoxes(page);
      const now = JSON.stringify(boxes);
      const same = Object.keys(boxes).length > 0 && now === last;
      last = now;
      expect(same).toBe(true);
    }).toPass({ timeout: 30_000, intervals: [250, 250, 500] });
    return boxes;
  }
  /** Each grid cell's box relative to the grid, by its title. */
  async function cellBoxes(page: Page): Promise<Boxes> {
    const g = (await grid(page).boundingBox())!;
    const out: Boxes = {};
    for (const cell of await grid(page).locator(".react-grid-item").all()) {
      const title = (await cell.locator("h3").first().textContent())?.trim() ?? "";
      const b = (await cell.boundingBox())!;
      out[title] = { x: Math.round(b.x - g.x), y: Math.round(b.y - g.y), w: Math.round(b.width), h: Math.round(b.height) };
    }
    return out;
  }
  const COMBINED_CELLS = [
    "Overview", "Status Distribution", "Priority Distribution", "Assignee Workload",
    "Interval Burndown", "Recent Activity", "Blocked Work", "Work Type Mix",
  ];

  test("Bob: By team panels, a hole-free grid, and Combined comes back exactly", async () => {
    test.setTimeout(180_000);
    await bob.goto(`${BASE_1C}/boards/${dashSlug}`, { waitUntil: "domcontentloaded" });
    const group = bob.getByRole("group", { name: "Team view" });
    await expect(group).toBeVisible({ timeout: 30_000 });
    const before = await boxesSettled(bob);
    expect(Object.keys(before).sort()).toEqual([...COMBINED_CELLS].sort());

    await group.getByRole("button", { name: "By team" }).click();
    await expect(group.getByRole("button", { name: "By team" })).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Alpha", "Bravo", "Charlie", "No team"]) {
      await expect(bob.getByRole("region", { name, exact: true })).toBeVisible();
    }
    await expect(bob.getByText("An item can count in more than one team.")).toBeVisible();
    const alpha = bob.getByRole("region", { name: "Alpha", exact: true });
    await alpha.scrollIntoViewIfNeeded();
    await expect(alpha.locator(".recharts-surface")).toHaveCount(2, { timeout: 30_000 });

    // Each panel's four counts (seed comment above).
    const COUNTS: Record<string, string[]> = {
      Alpha: ["3", "0", "0", "0"],
      Bravo: ["2", "1", "0", "0"],
      Charlie: ["0", "0", "0", "0"],
      "No team": ["0", "0", "0", "0"],
    };
    for (const [name, want] of Object.entries(COUNTS)) {
      const r = bob.getByRole("region", { name, exact: true });
      const got = ["total-items", "completed", "in-progress", "schedule-slippage"].map((k) =>
        r.getByTestId(`metric-${k}`).textContent(),
      );
      expect(await Promise.all(got), name).toEqual(want);
    }

    // One scale per chart kind, as a person sees it: the top tick of Alpha's
    // and Bravo's workload (X) and burn-down (Y) axes. Shared maxima are 2 and
    // 3; with no fixed domain recharts would put 4 on top for either panel.
    const topTick = async (r: Locator, chartIndex: number, axis: "x" | "y") => {
      const ticks = r
        .locator(".recharts-wrapper")
        .nth(chartIndex)
        .locator(`.recharts-${axis}Axis-tick-labels .recharts-cartesian-axis-tick-value`);
      await expect(ticks.first()).toBeVisible({ timeout: 30_000 });
      return (await ticks.allTextContents()).at(-1);
    };
    for (const name of ["Alpha", "Bravo"]) {
      const r = bob.getByRole("region", { name, exact: true });
      await r.scrollIntoViewIfNeeded();
      await expect(r.locator(".recharts-surface")).toHaveCount(2, { timeout: 30_000 });
      expect(await topTick(r, 0, "x"), `${name} workload`).toBe("2");
      expect(await topTick(r, 1, "y"), `${name} burn-down`).toBe("3");
    }

    const byTeam = await boxesSettled(bob);
    expect(Object.keys(byTeam).sort()).toEqual(
      ["Status Distribution", "Priority Distribution", "Work Type Mix", "Recent Activity", "Blocked Work"].sort(),
    );
    // BY_TEAM_LAYOUT_LG: three across, then two across, no hole.
    const [st, pr, wt, ac, bl] = ["Status Distribution", "Priority Distribution", "Work Type Mix", "Recent Activity", "Blocked Work"].map((k) => byTeam[k]);
    expect(st.y).toBe(pr.y);
    expect(pr.y).toBe(wt.y);
    expect(st.x).toBeLessThan(pr.x);
    expect(pr.x).toBeLessThan(wt.x);
    expect(ac.y).toBe(bl.y);
    expect(ac.y).toBeGreaterThan(st.y);
    expect(ac.x).toBe(st.x);
    expect(ac.x).toBeLessThan(bl.x);
    expect(Math.abs(ac.w - bl.w)).toBeLessThanOrEqual(1);
    expect(ac.w).toBeGreaterThan(st.w);

    expect(blocking(await runAxe(bob))).toEqual([]);

    await group.getByRole("button", { name: "Combined" }).click();
    await expect(group.getByRole("button", { name: "Combined" })).toHaveAttribute("aria-pressed", "true");
    const after = await boxesSettled(bob);
    expect(after).toEqual(before);
  });

  test("Bob: skip link, keyboard drill-down and focus return", async () => {
    test.setTimeout(120_000);
    await bob.goto(`${BASE_1C}/boards/${dashSlug}`, { waitUntil: "domcontentloaded" });
    const group = bob.getByRole("group", { name: "Team view" });
    await expect(group).toBeVisible({ timeout: 30_000 });
    await group.getByRole("button", { name: "By team" }).click();
    await expect(bob.getByRole("region", { name: "Bravo", exact: true })).toBeVisible();

    const skip = bob.getByRole("link", { name: "Skip to other charts" });
    await skip.focus();
    await bob.keyboard.press("Enter");
    await expect(bob.getByText(/^Item charts below show/)).toBeFocused();
    // Focus moved in place: the browser did not also follow `#<id>`.
    await expect(bob).not.toHaveURL(/#/);

    const bravo = bob.getByRole("region", { name: "Bravo", exact: true });
    await bravo.getByRole("button", { name: /^Bravo: Total Items/ }).focus();
    await bob.keyboard.press("Tab");
    const completed = bravo.getByRole("button", { name: /^Bravo: Completed/ });
    await expect(completed).toBeFocused();
    await bob.keyboard.press("Enter");
    const dialog = bob.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading").first()).toContainText("Bravo: Completed");
    await bob.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(completed).toBeFocused();
  });

  test("Bob: Across time tags the team-blind panels, and axe passes on both scopes", async () => {
    test.setTimeout(120_000);
    await bob.goto(`${BASE_1C}/boards/${dashSlug}`, { waitUntil: "domcontentloaded" });
    await expect(bob.getByRole("group", { name: "Team view" })).toBeVisible({ timeout: 30_000 });
    await bob.getByRole("tab", { name: "Across time" }).click();
    await expect(bob.getByRole("heading", { name: "Commitment and scope change" })).toBeVisible({ timeout: 30_000 });
    await expect(bob.getByText("Reading the interval history…")).toHaveCount(0, { timeout: 30_000 });
    await expect(bob.getByTestId("scope-tag").filter({ hasText: /all teams/i })).toHaveCount(2);
    await expect(bob.getByTestId("scope-tag").filter({ hasText: /whole project/i })).toHaveCount(1);
    expect(blocking(await runAxe(bob))).toEqual([]);

    await bob.getByRole("tab", { name: "By increment" }).click();
    await expect(bob.getByRole("heading", { name: `PI ${STAMP} objectives` })).toBeVisible({ timeout: 30_000 });
    await expect(bob.getByText("Reading objectives…")).toHaveCount(0, { timeout: 30_000 });
    // One tag per section, beside its heading: the PI's rollup (one per PI)
    // and its objectives panel.
    for (const heading of [`PI ${STAMP}`, `PI ${STAMP} objectives`]) {
      const row = bob.getByRole("heading", { name: heading, exact: true }).locator("xpath=..");
      await expect(row.getByTestId("scope-tag"), heading).toHaveCount(1);
      await expect(row.getByTestId("scope-tag"), heading).toHaveText(/whole project/i);
    }
    expect(blocking(await runAxe(bob))).toEqual([]);
  });

  /**
   * USMCPO-77: a team name with no spaces, at the 80-character limit, wraps
   * inside its panel heading, the drill title and the caption. Last in the
   * block, so the extra team does not change the other tests' counts. The
   * shell clips sideways overflow, so the page never scrolls: the checks
   * compare boxes, not page scroll.
   */
  test("Bob: a long team name wraps in its panel, its drill title and the caption", async () => {
    test.setTimeout(180_000);
    const LONG = "W".repeat(80);
    const longTeam = await api<{ id: string }>(alice, "POST", `${P}/teams`, { name: LONG });
    const size = bob.viewportSize()!;
    const inside = (a: { x: number; width: number }, b: { x: number; width: number }) => {
      expect(a.x).toBeGreaterThanOrEqual(b.x - 1);
      expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 1);
    };
    const noOverflow = async (el: Locator) => {
      const { sw, cw } = await el.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
      expect(sw).toBeLessThanOrEqual(cw);
    };
    try {
      for (const width of [1280, 390]) {
        await bob.setViewportSize({ width, height: width === 390 ? 844 : 800 });
        await bob.goto(`${BASE_1C}/boards/${dashSlug}`, { waitUntil: "domcontentloaded" });
        const group = bob.getByRole("group", { name: "Team view" });
        await expect(group).toBeVisible({ timeout: 30_000 });
        await group.getByRole("button", { name: "By team" }).click();
        const region = bob.getByRole("region", { name: LONG, exact: true });
        await expect(region).toBeVisible({ timeout: 30_000 });
        await region.scrollIntoViewIfNeeded();
        const heading = region.getByRole("heading", { name: LONG, exact: true });
        await noOverflow(heading);
        const r = (await region.boundingBox())!;
        inside((await heading.boundingBox())!, r);
        inside(r, (await region.locator("xpath=..").boundingBox())!);
        expect(r.x + r.width).toBeLessThanOrEqual(width);

        // The drill title holds the name too. The heading grows with an
        // unbroken word (its scroll and client widths stay equal), so the
        // check is its box against the dialog's.
        await region.getByRole("button", { name: new RegExp(`^${LONG}: Completed`) }).click();
        const dialog = bob.getByRole("dialog");
        await expect(dialog).toBeVisible();
        const title = dialog.getByRole("heading").first();
        await expect(title).toContainText(`${LONG}: Completed`);
        await noOverflow(title);
        inside((await title.boundingBox())!, (await dialog.boundingBox())!);
        await bob.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }

      // The caption under the panels names the header's team.
      // The pick is saved before the reloads below read it back.
      await bob.setViewportSize({ width: 1280, height: 800 });
      const longSaved = bob.waitForResponse(
        (r) =>
          r.url().endsWith("/tab-prefs") &&
          r.request().method() === "PUT" &&
          (r.request().postData() ?? "").includes(longTeam.id) &&
          r.ok(),
      );
      await pickTeam(bob, LONG);
      await longSaved;
      for (const width of [1280, 390]) {
        await bob.setViewportSize({ width, height: width === 390 ? 844 : 800 });
        await bob.goto(`${BASE_1C}/boards/${dashSlug}`, { waitUntil: "domcontentloaded" });
        const group = bob.getByRole("group", { name: "Team view" });
        await expect(group).toBeVisible({ timeout: 30_000 });
        await group.getByRole("button", { name: "By team" }).click();
        const caption = bob.getByText(`Item charts below show ${LONG} only.`);
        await expect(caption).toBeVisible({ timeout: 30_000 });
        await caption.scrollIntoViewIfNeeded();
        await noOverflow(caption);
        const c = (await caption.boundingBox())!;
        expect(c.x + c.width).toBeLessThanOrEqual(width);
      }
    } finally {
      await bob.setViewportSize(size);
    }
    await pickTeam(bob, "All teams");
  });
});
