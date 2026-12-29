import { test, expect, type Page } from "@playwright/test";
import { resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * USMCPO-109 B2: with the query language on, a Team layout sprint board whose
 * scope is one sprint says "Showing <sprint>" in its query bar, and Query shows
 * the raw query in place. A classic sprint board keeps "This board shows …".
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const STAMP = Date.now().toString().slice(-6);
const SPRINT = `Scope ${STAMP}`;

test.describe.configure({ mode: "serial" });

let origin = "http://localhost:3000";
let alice: Page;
const board: Record<"team" | "classic", { key: string; id: string; sprint: string }> = {} as never;

const unwrap = <T>(b: unknown): T => (b && typeof b === "object" && !Array.isArray(b) && "data" in b ? (b as { data: T }).data : b) as T;
async function api<T>(method: string, url: string, data?: unknown): Promise<T> {
  const r = await alice.request.fetch(`${origin}${url}`, { method, data, headers: { Origin: origin } });
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
  return unwrap<T>(await r.json().catch(() => ({})));
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  origin = baseURL ?? origin;
  alice = await (await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } })).newPage();
  const r = await alice.request.post(`${origin}/api/testenv/sign-in`, { data: { email: "alice@test.local" }, headers: { Origin: origin } });
  if (!r.ok()) throw new Error(`sign-in: ${r.status()}`);
  const orgs = await api<{ id: string; slug: string }[]>("GET", "/api/v1/orgs");
  const org = orgs.find((o) => o.slug === ORG);
  if (!org) throw new Error(`no org ${ORG}`);
  for (const [kind, key] of [["team", `SL${STAMP}`], ["classic", `SC${STAMP}`]] as const) {
    const p = await api<{ id: string }>("POST", `/api/v1/orgs/${org.id}/projects`, { name: `Scope label ${key}`, key });
    const P = `/api/v1/orgs/${org.id}/projects/${p.id}`;
    if (kind === "team") await api("PUT", P, { settings: { teamLayout: true } });
    const b = await api<{ id: string }>("POST", `${P}/boards`, { name: "Sprint", type: "SCRUM" });
    const now = Date.now();
    const s = await api<{ id: string }>("POST", `${P}/intervals`, {
      name: SPRINT,
      intervalKind: "SPRINT",
      startDate: new Date(now - 2 * 86_400_000).toISOString(),
      endDate: new Date(now + 10 * 86_400_000).toISOString(),
    });
    board[kind] = { key, id: b.id, sprint: s.id };
  }
  await setQueryLanguage(alice.request, true);
});

test.afterAll(async ({ browser }) => {
  await alice?.context().close();
  await resetQueryLanguage(browser);
});

const open = async (kind: "team" | "classic") => {
  const b = board[kind];
  await alice.goto(`/${ORG}/projects/${b.key}/boards/${b.id}?interval=${b.sprint}`, { waitUntil: "load" });
  await expect(alice.getByRole("group", { name: "How to filter" })).toBeVisible({ timeout: 60_000 });
};

test("Team layout: 'Showing <sprint>' and Query shows the raw query in place", async () => {
  await open("team");
  await expect(alice.getByText(`Showing ${SPRINT}`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(alice.getByText(/^This board shows/)).toHaveCount(0);
  const query = alice.getByRole("button", { name: "Show this board's query" });
  await expect(query).toHaveAttribute("aria-expanded", "false");
  await query.click();
  await expect(alice.getByText(`sprint = "${SPRINT}"`, { exact: true })).toBeVisible();
  await expect(alice.getByRole("button", { name: "Hide this board's query" })).toHaveAttribute("aria-expanded", "true");
});

test("classic: today's 'This board shows' line, no Query button", async () => {
  await open("classic");
  await expect(alice.getByText(/^This board shows/)).toBeVisible({ timeout: 30_000 });
  await expect(alice.getByText(`sprint = "${SPRINT}"`, { exact: true })).toBeVisible();
  await expect(alice.getByText(`Showing ${SPRINT}`, { exact: true })).toHaveCount(0);
  await expect(alice.getByRole("button", { name: "Show this board's query" })).toHaveCount(0);
});
