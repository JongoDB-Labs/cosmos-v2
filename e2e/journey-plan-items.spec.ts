import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";

/**
 * Plan items (draft editor): open the page by URL, start a plan, build an
 * Epic -> Feature -> Story tree, leave and come back: the draft is kept.
 * Nothing can be created from this page yet, so there is no Create button.
 *
 * Each attempt seeds its own org (CI retries against a shared database), so a
 * retry never finds a Feature type left behind by a failed attempt. The org
 * starts with Epic and Story only; the spec checks the "no Feature type" note,
 * then adds Feature.
 */

const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";

const prisma = new PrismaClient<Prisma.PrismaClientOptions>({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

let orgId = "";
let orgSlug = "";
const PROJECT_KEY = "PLN";

test.beforeEach(async () => {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const user = await prisma.user.findFirst({ where: { email: EMAIL }, select: { id: true } });
  if (!user) throw new Error(`seed missing: user "${EMAIL}"`);
  orgSlug = `plan-items-${stamp}`;
  const org = await prisma.organization.create({ data: { name: `Plan items ${stamp}`, slug: orgSlug } });
  orgId = org.id;
  const member = await prisma.orgMember.create({ data: { orgId, userId: user.id, role: "ADMIN" } });
  const project = await prisma.project.create({ data: { orgId, name: "Planning", key: PROJECT_KEY } });
  await prisma.projectMember.create({ data: { projectId: project.id, orgMemberId: member.id, role: "MANAGER" } });
  await prisma.workItemType.createMany({
    data: [
      { orgId, key: "plan.epic", name: "Epic", sortOrder: 0 },
      { orgId, key: "plan.story", name: "Story", sortOrder: 2, defaultParentTypeKey: "plan.epic" },
    ],
  });
});

test.afterEach(async () => {
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

async function pickOption(page: Page, control: string, option: string) {
  await page.getByRole("combobox", { name: control }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("draft a three-level plan, leave, come back: it is kept, and nothing can be created", async ({ page, signInAs }) => {
  test.setTimeout(120_000);
  await signInAs(EMAIL);

  await page.goto(`/${orgSlug}/projects/${PROJECT_KEY}/plan-items`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("No plans yet")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "New plan" }).click();
  await page.waitForURL(/\/plan-items\/[0-9a-f-]{36}$/i, { timeout: 30_000 });
  const planUrl = page.url();

  // Setup: no Feature type in this org yet.
  await expect(page.getByText("This project has no Feature type.")).toBeVisible({ timeout: 30_000 });
  await prisma.workItemType.create({
    data: { orgId, key: "plan.feature", name: "Feature", sortOrder: 1, defaultParentTypeKey: "plan.epic" },
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Next: items" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("This project has no Feature type.")).toHaveCount(0);
  await page.getByRole("button", { name: "Next: items" }).click();

  // Items: Epic, then Feature under it, then Story under the Feature.
  await page.getByRole("button", { name: "Add item" }).click();
  await page.getByRole("textbox", { name: "Title, row 1" }).fill("Platform epic");
  await pickOption(page, "Type, Platform epic", "Epic");

  await page.getByRole("textbox", { name: "Title, Platform epic" }).press("Enter");
  await page.getByRole("textbox", { name: "Title, row 2" }).fill("Login feature");
  await pickOption(page, "Type, Login feature", "Feature");
  await page.getByRole("button", { name: "Indent Login feature" }).click();

  await page.getByRole("textbox", { name: "Title, Login feature" }).press("Enter");
  await page.getByRole("textbox", { name: "Title, row 3" }).fill("Sign-in story");
  await pickOption(page, "Type, Sign-in story", "Story");
  await page.getByRole("button", { name: "Indent Sign-in story" }).click();

  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 20_000 });

  // Leave, and come back through the list.
  await page.getByRole("link", { name: "Your plans" }).click();
  await expect(page.getByRole("link", { name: /Plan of 3 items/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: /Plan of 3 items/ }).click();
  await page.waitForURL(planUrl, { timeout: 30_000 });
  await page.getByRole("button", { name: "2. Items" }).click();
  for (const t of ["Platform epic", "Login feature", "Sign-in story"]) {
    await expect(page.getByRole("textbox", { name: `Title, ${t}` })).toHaveValue(t);
  }

  // The tree was kept: the server stored each row under the one above.
  const batch = await prisma.workItemBatch.findFirstOrThrow({ where: { orgId }, select: { rows: true } });
  const rows = batch.rows as { tempId: string; title: string; parent?: { tempId: string } | null }[];
  const byTitle = new Map(rows.map((r) => [r.title, r]));
  expect(byTitle.get("Platform epic")?.parent ?? null).toBeNull();
  expect(byTitle.get("Login feature")?.parent).toEqual({ tempId: byTitle.get("Platform epic")!.tempId });
  expect(byTitle.get("Sign-in story")?.parent).toEqual({ tempId: byTitle.get("Login feature")!.tempId });

  // Review lists the tree; nothing on the page can create the items.
  await page.getByRole("button", { name: "3. Review" }).click();
  const list = page.getByRole("list", { name: "Planned items" });
  for (const t of ["Platform epic", "Login feature", "Sign-in story"]) await expect(list.getByText(t)).toBeVisible();
  await expect(page.getByRole("button", { name: /create/i })).toHaveCount(0);
  expect(await prisma.workItem.count({ where: { orgId } })).toBe(0);
});
