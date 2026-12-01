import { test, expect } from "./fixtures/auth";
import type { Page, Route } from "@playwright/test";

/**
 * A loaded list keeps its data when a BACKGROUND refresh fails, outside boards
 * too (boards: board-refresh-error.spec.ts).
 *
 * Each case loads the page, then makes the list's GET answer 500 and triggers a
 * background refresh the way the app does it: a realtime event (Issues) or the
 * invalidation after a create (Milestones). React Query retries once, so the
 * toast appears only after the retry also fails. The list must stay on screen
 * with a "couldn't refresh" toast, not be replaced by a full error with
 * "Try again".
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";
const TEST_KEY = process.env.E2E_PROJECT_KEY ?? "TEST";

const STALE_TOAST = "Couldn't refresh. Showing the last loaded data.";

type Json = Record<string, unknown>;

async function api<T>(page: Page, url: string, init?: { method?: string; body?: unknown }) {
  return page.evaluate(
    async ({ url, init }) => {
      const res = await fetch(url, {
        method: init?.method ?? "GET",
        headers: { "Content-Type": "application/json" },
        ...(init?.body !== undefined && { body: JSON.stringify(init.body) }),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { url, init },
  ) as Promise<{ status: number; body: T }>;
}

/** `{ data: T }` or a bare `T`. */
function unwrap<T>(body: unknown): T {
  return (body && typeof body === "object" && "data" in body ? (body as { data: T }).data : body) as T;
}

/** Org id, the TEST project id and a work-item type id, read before any route is installed. */
async function ids(page: Page) {
  await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
  const orgs = unwrap<{ id: string; slug: string }[]>((await api(page, "/api/v1/orgs")).body);
  const org = orgs.find((o) => o.slug === ORG)!;
  const projects = unwrap<{ id: string; key: string }[]>(
    (await api(page, `/api/v1/orgs/${org.id}/projects`)).body,
  );
  const project = projects.find((p) => p.key === TEST_KEY)!;
  const types = unwrap<{ id: string }[]>((await api(page, `/api/v1/orgs/${org.id}/work-item-types`)).body);
  return { orgId: org.id, projectId: project.id, typeId: types[0].id };
}

/** Answer a GET with 500; let every other method through. */
async function failGets(route: Route) {
  if (route.request().method() !== "GET") return route.fallback();
  return route.fulfill({
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({ error: "Simulated outage" }),
  });
}

async function expectKeptWithToast(page: Page, content: ReturnType<Page["getByText"]>) {
  await expect(page.getByText(STALE_TOAST)).toBeVisible({ timeout: 30_000 });
  await expect(content).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
}

test.describe("a failed background refresh keeps the loaded list", () => {
  test("Issues keeps its rows and shows a toast", async ({ page, signInAs }) => {
    test.setTimeout(120_000);
    await signInAs(EMAIL);
    const { orgId, projectId, typeId } = await ids(page);
    const base = `/api/v1/orgs/${orgId}/projects/${projectId}/work-items`;
    const SEARCH = /\/api\/v1\/orgs\/[^/]+\/work-items\/search(\?|$)/;

    // The realtime stream must be open before the item is created, or the event is missed.
    const stream = page.waitForResponse((r) => /\/api\/v1\/orgs\/[^/]+\/events(\?|$)/.test(r.url()), {
      timeout: 30_000,
    });
    await page.goto(`/${ORG}/work-items`, { waitUntil: "domcontentloaded" });
    const count = page.getByText(/\d+ work items?$/).first();
    await expect(count).toBeVisible({ timeout: 30_000 });
    const row = page.getByRole("table").first();
    await expect(row).toBeVisible();
    await stream;

    await page.route(SEARCH, failGets);
    let itemId: string | undefined;
    try {
      const created = await api<Json>(page, base, {
        method: "POST",
        body: { title: `Refresh error e2e ${Date.now()}`, workItemTypeId: typeId, columnKey: "todo" },
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      itemId = unwrap<{ id: string }>(created.body).id;

      await expectKeptWithToast(page, row);

      // The search answers again: the next refresh clears the toast.
      await page.unroute(SEARCH, failGets);
      await api(page, `${base}/${itemId}`, { method: "PUT", body: { title: "Refresh error e2e (ok)" } });
      await expect(page.getByText(STALE_TOAST)).toHaveCount(0, { timeout: 30_000 });
      await expect(row).toBeVisible();
    } finally {
      await page.unroute(SEARCH, failGets).catch(() => {});
      if (itemId) await api(page, `${base}/${itemId}`, { method: "DELETE" });
    }
  });

  test("Milestones keeps its list and shows a toast", async ({ page, signInAs }) => {
    test.setTimeout(120_000);
    await signInAs(EMAIL);
    const { orgId, projectId } = await ids(page);
    const base = `/api/v1/orgs/${orgId}/projects/${projectId}/milestones`;
    /** The milestones LIST only, not `/milestones/:id`. */
    const LIST = /\/projects\/[^/]+\/milestones(\?|$)/;
    const stamp = Date.now();
    const seededTitle = `Kept milestone ${stamp}`;
    const createdTitle = `New milestone ${stamp}`;

    const seeded = await api<Json>(page, base, {
      method: "POST",
      body: { title: seededTitle, dueDate: new Date(Date.now() + 7 * 864e5).toISOString() },
    });
    expect(seeded.status, JSON.stringify(seeded.body)).toBeLessThan(300);
    const cleanup: string[] = [unwrap<{ id: string }>(seeded.body).id];

    try {
      await page.goto(`/${ORG}/projects/${TEST_KEY}/milestones`, { waitUntil: "domcontentloaded" });
      const content = page.getByText(seededTitle).first();
      await expect(content).toBeVisible({ timeout: 30_000 });

      await page.route(LIST, failGets);
      // Create through the page: the mutation invalidates the list, whose refetch fails.
      await page.getByRole("button", { name: "New milestone" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Title").fill(createdTitle);
      await dialog.getByLabel("Due date").fill(new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
      await dialog.getByRole("button", { name: "Create" }).click();

      await expectKeptWithToast(page, content);

      // The list answers again; the next refresh (after an edit) clears the toast.
      await page.unroute(LIST, failGets);
      await page.getByRole("button", { name: "Edit milestone" }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
      await expect(page.getByText(STALE_TOAST)).toHaveCount(0, { timeout: 30_000 });
      await expect(content).toBeVisible();
    } finally {
      await page.unroute(LIST, failGets).catch(() => {});
      const all = unwrap<{ id: string; title: string }[]>((await api(page, base)).body) ?? [];
      for (const m of all) if (m.title === createdTitle) cleanup.push(m.id);
      for (const id of cleanup) await api(page, `${base}/${id}`, { method: "DELETE" });
    }
  });
});
