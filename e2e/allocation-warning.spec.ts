import { test, expect } from "./fixtures/auth";
import type { Browser, Page } from "@playwright/test";

/**
 * USMCPO-59 — cross-project over-allocation warning, end to end.
 *
 * Seeded through the v1 API as Alice (org ADMIN). Bob (MEMBER) is the viewer:
 * MANAGER of project A only, so he may edit A's staffing and add people to it.
 *  - Carol: 60% on A, 50% on B (team-scoped; Bob is not on it, so it is hidden
 *    from him), 20% on D (visible). On A's staffing screen her total is 130%,
 *    red, with "Other 50%" and never B's name; D links to D's staffing screen
 *    with her drawer open.
 *  - Alice: 80% on C, not on A. Bob adds her to A with 30%: "Would be 110%"
 *    shows before Add; Add saves; her row on A shows 30%.
 *  - Bob: 50% on A, on teams T1 and T2. Setting T1 = 30 and T2 = 30 shows the
 *    team-split warning while his total (50%) stays under 100%; reopening
 *    shows 30/30.
 *
 * Serial: each step builds on the last. Mutating; runs in the CI e2e job.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const KEYS = { A: `AWA${STAMP}`, B: `AWB${STAMP}`, C: `AWC${STAMP}`, D: `AWD${STAMP}` };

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
const P: Record<string, string> = {};
const om: Record<string, string> = {};

const staffing = (k: keyof typeof KEYS) => `/${ORG}/projects/${KEYS[k]}/pm-dashboard/staffing`;
const panel = (page: Page) => page.getByRole("region", { name: "Allocation across projects" });

/** The membership row id of `orgMemberId` on project `pid`. */
async function memberRow(pid: string, orgMemberId: string): Promise<string> {
  const rows = await api<{ id: string; orgMemberId: string }[]>(alice, "GET", `/api/v1/orgs/${orgId}/projects/${pid}/members`);
  return rows.find((r) => r.orgMemberId === orgMemberId)!.id;
}
async function setPct(pid: string, orgMemberId: string, allocationPercent: number) {
  const id = await memberRow(pid, orgMemberId);
  await api(alice, "PATCH", `/api/v1/orgs/${orgId}/projects/${pid}/staffing/${id}`, { allocationPercent });
}
async function addTo(pid: string, orgMemberId: string, role = "MEMBER") {
  await api(alice, "PUT", `/api/v1/orgs/${orgId}/projects/${pid}/members`, { orgMemberId, role });
}

/** Open a person's drawer from the staffing table. */
async function openRow(page: Page, name: string) {
  await expect(async () => {
    await page.getByRole("cell", { name, exact: true }).first().click();
    await expect(panel(page)).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  origin = baseURL ?? origin;
  alice = await signedIn(browser, baseURL, "alice@test.local");
  bob = await signedIn(browser, baseURL, "bob@test.local");

  const orgs = await api<{ id: string; slug: string }[]>(alice, "GET", "/api/v1/orgs");
  orgId = orgs.find((o) => o.slug === ORG)!.id;
  const members = await api<{ id: string; user: { email: string } }[]>(alice, "GET", `/api/v1/orgs/${orgId}/members`);
  for (const [k, email] of [["alice", "alice@test.local"], ["bob", "bob@test.local"], ["carol", "carol@test.local"]] as const) {
    om[k] = members.find((m) => m.user.email === email)!.id;
  }
  for (const k of ["A", "B", "C", "D"] as const) {
    P[k] = (await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects`, { name: `Alloc ${k} ${STAMP}`, key: KEYS[k] })).id;
  }
  // B is visible only to its members and org admins; Bob is on neither.
  await api(alice, "PUT", `/api/v1/orgs/${orgId}/projects/${P.B}`, { teamScopedAccess: true });

  // A: Bob manages it; Alice (its creator) steps off so she can be added later.
  await addTo(P.A, om.bob, "MANAGER");
  await api(alice, "DELETE", `/api/v1/orgs/${orgId}/projects/${P.A}/members`, { orgMemberId: om.alice });
  await addTo(P.A, om.carol);
  await setPct(P.A, om.carol, 60);
  await setPct(P.A, om.bob, 50);
  await addTo(P.B, om.carol);
  await setPct(P.B, om.carol, 50);
  await addTo(P.D, om.carol);
  await setPct(P.D, om.carol, 20);
  await setPct(P.C, om.alice, 80);

  // Bob on two teams of A.
  const pmBob = await memberRow(P.A, om.bob);
  for (const name of ["T1", "T2"]) {
    const team = await api<{ id: string }>(alice, "POST", `/api/v1/orgs/${orgId}/projects/${P.A}/teams`, { name: `${name} ${STAMP}` });
    await api(alice, "POST", `/api/v1/orgs/${orgId}/projects/${P.A}/teams/${team.id}`, { projectMemberId: pmBob });
  }
});

test.afterAll(async () => {
  for (const k of ["A", "B", "C", "D"] as const) {
    if (P[k]) await alice.request.fetch(`/api/v1/orgs/${orgId}/projects/${P[k]}`, { method: "DELETE", headers: { Origin: origin } }).catch(() => undefined);
  }
});

test("a person over 100% is red, with hidden projects as Other", async () => {
  await bob.goto(staffing("A"));
  const carolRow = bob.getByRole("row").filter({ hasText: "Carol" });
  await expect(carolRow.getByText("130%")).toBeVisible({ timeout: 30_000 });
  await expect(carolRow.getByRole("img", { name: "Over 100%" })).toBeVisible();
  await expect(bob.getByText(/1 person over 100% across projects/)).toBeVisible();

  await openRow(bob, "Carol");
  await expect(panel(bob).getByText("Other")).toBeVisible();
  await expect(panel(bob).getByText("50%", { exact: true })).toBeVisible();
  await expect(panel(bob).getByText(`Alloc B ${STAMP}`)).toHaveCount(0);
  await expect(bob.getByText(`Alloc B ${STAMP}`)).toHaveCount(0);
});

test("a named project links to its staffing screen with the person's drawer open", async () => {
  await panel(bob).getByRole("link", { name: `Alloc D ${STAMP}` }).click();
  await bob.waitForURL((u) => u.pathname === staffing("D"), { timeout: 30_000 });
  await expect(panel(bob)).toBeVisible({ timeout: 30_000 });
  await expect(bob.getByRole("dialog").getByText("Carol").first()).toBeVisible();
});

test("adding someone with a % warns above 100% and still saves", async () => {
  await bob.goto(`/${ORG}/projects/${KEYS.A}/members`);
  const picker = bob.getByLabel("Add member");
  await expect(picker).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    await picker.click();
    await expect(bob.getByRole("option", { name: /Alice/ })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await bob.getByRole("option", { name: /Alice/ }).click();
  await expect(bob.getByText("Currently 80% across projects")).toBeVisible({ timeout: 30_000 });
  await bob.getByLabel("Allocation %").fill("30");
  await expect(bob.getByText("Would be 110% across projects")).toBeVisible();
  const add = bob.getByRole("button", { name: /^Add$/ });
  await expect(add).toBeEnabled();
  await add.click();
  await expect(bob.getByText("Member added to project.")).toBeVisible({ timeout: 30_000 });

  await bob.goto(staffing("A"));
  const aliceRow = bob.getByRole("row").filter({ hasText: "Alice" });
  await expect(aliceRow.getByText("30%", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(aliceRow.getByText("110%")).toBeVisible();
});

test("team %s over the project % warn, save, and come back on reopen", async () => {
  await bob.goto(staffing("A"));
  await openRow(bob, "Bob");
  const t1 = panel(bob).getByLabel(`T1 ${STAMP} %`);
  const t2 = panel(bob).getByLabel(`T2 ${STAMP} %`);
  // Each box saves on blur with its own PATCH. Wait for both to land before
  // reloading: a reload while one is in flight aborts it.
  const saved = (n: number) => {
    let seen = 0;
    return bob.waitForResponse(
      (r) => r.request().method() === "PATCH" && /\/staffing\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok() && ++seen === n,
      { timeout: 30_000 },
    );
  };
  const bothSaved = saved(2);
  await t1.fill("30");
  await t1.blur();
  await t2.fill("30");
  await t2.blur();
  await bothSaved;
  await expect(panel(bob).getByText(/Team split 60% is more than the project's 50%/)).toBeVisible();
  // His total stays under 100%: no over-allocation warning in the panel.
  await expect(panel(bob).getByRole("img", { name: "Over 100%" })).toHaveCount(0);

  // Saved: reopen shows 30 / 30.
  await expect(async () => {
    await bob.reload();
    await openRow(bob, "Bob");
    await expect(panel(bob).getByLabel(`T1 ${STAMP} %`)).toHaveValue("30", { timeout: 3_000 });
    await expect(panel(bob).getByLabel(`T2 ${STAMP} %`)).toHaveValue("30", { timeout: 3_000 });
  }).toPass({ timeout: 45_000 });
});
