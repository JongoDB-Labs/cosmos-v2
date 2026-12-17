import { test, expect } from "./fixtures/auth";
import type { Browser, Page } from "@playwright/test";

/**
 * USMCPO-58 1d — the Sprint tab's Stand-up switch, end to end.
 *
 * Its own file, project and seed (not part of 1b's serial journey in
 * team-layout.spec.ts, so a failure there cannot skip this). Seeded through
 * the v1 API as Alice (org ADMIN): a Team-layout project, Bob as a plain
 * MEMBER, a shared SCRUM board, a PI with a started sprint, two sprint items assigned to
 * Bob (one In Progress) and a third item that BLOCKS one of them.
 *
 * Bob opens the Sprint board grouped by priority, turns Stand-up on: person
 * lanes with counts, a "Blocked" chip; a reload keeps it on. Alice turns Team
 * layout off; Bob reloads: no toggle, his priority lanes, and no stand-up
 * request. Serial: each step builds on the last. Mutating; runs in the CI e2e
 * job.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const KEY = `SU${STAMP}`;
const BASE = `/${ORG}/projects/${KEY}`;

test.describe.configure({ mode: "serial" });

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
let P = "";
let boardSlug = "";
const TITLES = {
  doing: `SU ${STAMP} Bob doing`,
  blocked: `SU ${STAMP} Bob blocked`,
  blocker: `SU ${STAMP} Blocker`,
};
const ids: Record<string, string> = {};

async function seed() {
  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  const orgId = orgs.find((o) => o.slug === ORG)!.id;
  const project = await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects`, { name: `Stand-up ${STAMP}`, key: KEY });
  P = `/api/v1/orgs/${orgId}/projects/${project.id}`;
  const members = await api<{ id: string; user: { id: string; email: string } }[]>(alice, "GET", `/api/v1/orgs/${orgId}/members`);
  const om = (email: string) => members.find((m) => m.user.email === email)!;
  await api(alice, "PUT", `${P}/members`, { orgMemberId: om("bob@test.local").id, role: "MEMBER" });
  await api(alice, "PUT", P, { settings: { teamLayout: true } });

  // A SCRUM board starts with the workflow's columns; "in-progress" is IN_PROGRESS.
  const board = await api<{ id: string; slug: string }>(alice, "POST", `${P}/boards`, {
    name: "Sprint board",
    type: "SCRUM",
  });
  boardSlug = board.slug;
  const day = 24 * 3600 * 1000;
  // As 1c: both are created PLANNED; starting the sprint starts its PI.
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
  const bobId = om("bob@test.local").user.id;
  const make = async (title: string, extra: Json) =>
    (await api<{ id: string }>(alice, "POST", `${P}/work-items`, { title, intervalId: sprint.id, ...extra })).id;
  ids.doing = await make(TITLES.doing, { columnKey: "in-progress", assigneeId: bobId });
  ids.blocked = await make(TITLES.blocked, { columnKey: "todo", assigneeId: bobId });
  ids.blocker = await make(TITLES.blocker, { columnKey: "todo" });
  await api(alice, "POST", `${P}/work-item-links`, { sourceItemId: ids.blocker, targetItemId: ids.blocked, type: "BLOCKS" });
}

const standupToggle = (page: Page) => page.getByRole("button", { name: "Stand-up", exact: true });
const cardOf = (page: Page, id: string) => page.getByTestId(`kanban-card-${id}`);
/** The swimlane section holding a card. */
const laneOf = (page: Page, id: string) => page.locator("section").filter({ has: cardOf(page, id) });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  origin = baseURL ?? origin;
  alice = await signedIn(browser, baseURL, "alice@test.local");
  bob = await signedIn(browser, baseURL, "bob@test.local");
  await seed();
});

test.afterAll(async () => {
  // Leave the switch off, whatever happened above.
  if (P) await api(alice, "PUT", P, { settings: { teamLayout: false } }).catch(() => undefined);
  await alice?.context().close();
  await bob?.context().close();
});

test("Bob turns Stand-up on: person lanes, counts and a Blocked chip; a reload keeps it", async () => {
  test.setTimeout(180_000);
  await bob.goto(`${BASE}/boards/${boardSlug}?lane=priority`, { waitUntil: "domcontentloaded" });
  await expect(cardOf(bob, ids.doing)).toBeVisible({ timeout: 60_000 });
  // Grouped by priority before stand-up.
  await expect(bob.getByRole("heading", { name: "Medium", level: 2 })).toBeVisible();

  const toggle = standupToggle(bob);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // Under a slow `next dev` a click can land before hydration and be dropped:
  // click again only while the toggle still shows the old value.
  await expect(async () => {
    const saved = bob.waitForResponse(
      (r) => r.url().endsWith("/tab-prefs") && r.request().method() === "PUT",
      { timeout: 5_000 },
    );
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    expect((await saved).status()).toBe(200);
  }).toPass({ timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  // Person lanes: Bob's two items share one lane, with its counts.
  const bobLane = laneOf(bob, ids.doing);
  await expect(bobLane.locator(`[data-testid="kanban-card-${ids.blocked}"]`)).toBeVisible();
  await expect(bobLane.getByTestId("standup-row-counts")).toContainText("1 in progress", { timeout: 30_000 });
  await expect(bobLane.getByTestId("standup-row-counts")).toContainText("1 blocked");
  await expect(cardOf(bob, ids.blocked).getByText("Blocked", { exact: true })).toBeVisible();
  await expect(bob.getByText("Grouped by person for stand-up")).toBeVisible();
  // The stored swimlane is untouched.
  expect(new URL(bob.url()).searchParams.get("lane")).toBe("priority");

  await bob.reload({ waitUntil: "domcontentloaded" });
  await expect(standupToggle(bob)).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await expect(laneOf(bob, ids.doing).getByTestId("standup-row-counts")).toContainText("1 in progress", { timeout: 30_000 });
});

test("Alice turns Team layout off; Bob reloads: no toggle, priority lanes, no stand-up request", async () => {
  test.setTimeout(180_000);
  await api(alice, "PUT", P, { settings: { teamLayout: false } });
  const standupCalls: string[] = [];
  bob.on("request", (r) => {
    if (r.url().includes("/standup")) standupCalls.push(r.url());
  });
  // Bob's open page reads the switch only when the server renders it.
  await bob.reload({ waitUntil: "domcontentloaded" });
  await expect(cardOf(bob, ids.doing)).toBeVisible({ timeout: 60_000 });
  await expect(bob.getByRole("heading", { name: "Medium", level: 2 })).toBeVisible();
  await expect(standupToggle(bob)).toHaveCount(0);
  await expect(bob.getByText("Grouped by person for stand-up")).toHaveCount(0);
  await bob.waitForTimeout(1_500);
  expect(standupCalls).toEqual([]);
});
