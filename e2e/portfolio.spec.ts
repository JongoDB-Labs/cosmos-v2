import { test, expect } from "./fixtures/auth";
import type { Browser, Page } from "@playwright/test";

/**
 * USMCPO-60 — the Portfolio page (was Program Management), end to end.
 *
 * Seeded through the v1 API as Alice (org ADMIN). Bob (MEMBER) is the viewer,
 * MANAGER of project A only.
 *  - A has an active PI and an active sprint with two items.
 *  - Carol: 60% on A, 50% on B, so always over 100%. Bob has no % on A, but other specs may give him %s elsewhere,
 *    so the "Over 100% only" check follows each row's own icon. B is team-scoped and Bob is not on it, so to
 *    him it is "Other", never named.
 *
 * Other specs give the same seeded people %s on their own projects, and may
 * run alongside, so totals are checked as "over 100%", not as exact numbers.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const KEYS = { A: `PFA${STAMP}`, B: `PFB${STAMP}` };
const NAMES = { A: `Portfolio A ${STAMP}`, B: `Portfolio B ${STAMP}` };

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
let orgId = "";
let carolUserId = "";
let bobUserId = "";
const P: Record<string, string> = {};
const om: Record<string, string> = {};

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  origin = baseURL ?? origin;
  alice = await signedIn(browser, baseURL, "alice@test.local");
  bob = await signedIn(browser, baseURL, "bob@test.local");

  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  orgId = orgs.find((o) => o.slug === ORG)!.id;
  const members = await api<{ id: string; user: { id: string; email: string } }[]>(alice, "GET", `/api/v1/orgs/${orgId}/members`);
  for (const [k, email] of [["alice", "alice@test.local"], ["bob", "bob@test.local"], ["carol", "carol@test.local"]] as const) {
    om[k] = members.find((m) => m.user.email === email)!.id;
  }
  carolUserId = members.find((m) => m.user.email === "carol@test.local")!.user.id;
  bobUserId = members.find((m) => m.user.email === "bob@test.local")!.user.id;
  for (const k of ["A", "B"] as const) {
    P[k] = (await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects`, { name: NAMES[k], key: KEYS[k] })).id;
  }
  await api(alice, "PUT", `/api/v1/orgs/${orgId}/projects/${P.B}`, { teamScopedAccess: true });

  const memberRow = async (pid: string, orgMemberId: string) => {
    const rows = await api<{ id: string; orgMemberId: string }[]>(alice, "GET", `/api/v1/orgs/${orgId}/projects/${pid}/members`);
    return rows.find((r) => r.orgMemberId === orgMemberId)!.id;
  };
  const setPct = async (pid: string, orgMemberId: string, allocationPercent: number) =>
    api(alice, "PATCH", `/api/v1/orgs/${orgId}/projects/${pid}/staffing/${await memberRow(pid, orgMemberId)}`, { allocationPercent });

  await api(alice, "PUT", `/api/v1/orgs/${orgId}/projects/${P.A}/members`, { orgMemberId: om.bob, role: "MANAGER" });
  await api(alice, "PUT", `/api/v1/orgs/${orgId}/projects/${P.A}/members`, { orgMemberId: om.carol, role: "MEMBER" });
  await setPct(P.A, om.carol, 60);
  await api(alice, "PUT", `/api/v1/orgs/${orgId}/projects/${P.B}/members`, { orgMemberId: om.carol, role: "MEMBER" });
  await setPct(P.B, om.carol, 50);

  // A: an active PI and sprint, two items in it.
  const base = `/api/v1/orgs/${orgId}/projects/${P.A}`;
  const day = 24 * 3600 * 1000;
  const pi = await api<{ id: string }>(alice, "POST", `${base}/intervals`, {
    name: `PI ${STAMP}`, intervalKind: "PROGRAM_INCREMENT",
    startDate: new Date(Date.now() - 30 * day).toISOString(), endDate: new Date(Date.now() + 60 * day).toISOString(),
  });
  const sprint = await api<{ id: string }>(alice, "POST", `${base}/intervals`, {
    name: `Sprint ${STAMP}`, intervalKind: "SPRINT", parentId: pi.id,
    startDate: new Date(Date.now() - 3 * day).toISOString(), endDate: new Date(Date.now() + 10 * day).toISOString(),
  });
  const started = await api<{ status: string }>(alice, "PUT", `${base}/intervals/${sprint.id}`, { status: "ACTIVE" });
  if (started.status !== "ACTIVE") throw new Error(`sprint did not start: ${started.status}`);
  for (const title of ["one", "two"]) {
    await api(alice, "POST", `${base}/work-items`, { title: `${title} ${STAMP}`, intervalId: sprint.id, columnKey: "todo" });
  }
});

test.afterAll(async () => {
  for (const k of ["A", "B"] as const) {
    if (P[k]) await alice.request.fetch(`/api/v1/orgs/${orgId}/projects/${P[k]}`, { method: "DELETE", headers: { Origin: origin } }).catch(() => undefined);
  }
});

test("old addresses land on /portfolio with the same query", async () => {
  await bob.goto(`/${ORG}/program-management?project=${KEYS.A}&view=people&x=1`);
  await expect(bob).toHaveURL(new RegExp(`/${ORG}/portfolio\\?project=${KEYS.A}&view=people&x=1$`));
  await bob.goto(`/${ORG}/pm-dashboard?project=${KEYS.A}&view=calendar`);
  await expect(bob).toHaveURL(new RegExp(`/${ORG}/portfolio\\?project=${KEYS.A}&view=calendar$`));
});

test("Projects (the default view): A's card shows its PI, sprint day, counts and a health chip", async () => {
  await bob.goto(`/${ORG}/portfolio`);
  await expect(bob.getByRole("heading", { level: 1, name: "Portfolio" })).toBeVisible({ timeout: 30_000 });
  await expect(bob.getByRole("navigation", { name: "Portfolio views" }).getByRole("link", { name: "Projects" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const card = bob.getByTestId(`portfolio-card-${KEYS.A}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText(`PI ${STAMP}`);
  await expect(card).toContainText(`Sprint ${STAMP}`);
  await expect(card).toContainText(/Day \d+ of \d+/);
  await expect(card).toContainText("0 of 2 items");
  await expect(card).toContainText(/On track|Behind/);
  // Both seeded items are To do and not overdue.
  const count = (label: string) => card.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd");
  await expect(count("Open")).toHaveText("2");
  await expect(count("In progress")).toHaveText("0");
  await expect(count("Done")).toHaveText("0");
  await expect(count("Overdue")).toHaveText("0");
  // B is hidden from Bob: no card, no name.
  await expect(bob.getByTestId(`portfolio-card-${KEYS.B}`)).toHaveCount(0);
  await expect(bob.locator("body")).not.toContainText(NAMES.B);
});

test("People: Carol is over 100%, A named, B only as Other; her A link opens A's staffing with her drawer", async () => {
  await bob.goto(`/${ORG}/portfolio?project=${KEYS.A}&view=people`);
  const row = bob.getByTestId(`portfolio-person-${carolUserId}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.getByRole("link", { name: `${NAMES.A} 60%` })).toBeVisible();
  await expect(row).toContainText("Other");
  await expect(row.getByRole("img", { name: "Over 100%" })).toBeVisible();
  await expect(bob.locator("body")).not.toContainText(NAMES.B);

  // The filter's own rule (USMCPO-93): every row with the "Over 100%" icon
  // stays, every row without it hides. Not "Bob hides": other specs can put
  // Bob over 100% on a reused database. Carol is always over (60% + 50% on
  // this spec's own projects), so some row always stays.
  const rows = bob.locator('[data-testid^="portfolio-person-"]');
  const bobRow = bob.getByTestId(`portfolio-person-${bobUserId}`);
  await expect(bobRow).toBeVisible();
  const before = await rows.evaluateAll((els) =>
    els.map((el) => ({ id: el.getAttribute("data-testid")!, over: !!el.querySelector('[role="img"][aria-label="Over 100%"]') })),
  );
  expect(before.find((r) => r.id === `portfolio-person-${carolUserId}`)?.over).toBe(true);
  // Bob's shown total decides what his row must do; "not set" or 100% or less is not over.
  const bobBar = await bobRow.getByRole("img", { name: /in total$/ }).getAttribute("aria-label");
  const bobPct = /: (\d+)% in total$/.exec(bobBar ?? "")?.[1];
  const bobOver = bobPct != null && Number(bobPct) > 100;
  expect(before.find((r) => r.id === `portfolio-person-${bobUserId}`)?.over).toBe(bobOver);

  await bob.getByRole("checkbox", { name: "Over 100% only" }).check();
  for (const r of before) {
    const el = bob.getByTestId(r.id);
    if (r.over) await expect(el, `${r.id} is over 100% and must stay`).toBeVisible();
    else await expect(el, `${r.id} is not over 100% and must hide`).toBeHidden();
  }
  if (bobOver) await expect(bobRow).toBeVisible();
  else await expect(bobRow).toBeHidden();
  await bob.getByRole("checkbox", { name: "Over 100% only" }).uncheck();

  await row.getByRole("link", { name: `${NAMES.A} 60%` }).click();
  await expect(bob).toHaveURL(new RegExp(`/projects/${KEYS.A}/pm-dashboard/staffing\\?member=${carolUserId}`));
  await expect(bob.getByRole("region", { name: "Allocation across projects" })).toBeVisible({ timeout: 30_000 });
});
