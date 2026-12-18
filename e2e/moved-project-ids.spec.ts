import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { test, expect } from "./fixtures/auth";
import { editor, openIssues, resetQueryLanguage, setQueryLanguage } from "./fixtures/work-items-query";

/**
 * E2E — old ticket ids of a moved project (src/lib/projects/moved.ts).
 *
 * The move script marks the old project with `settings.movedTo` and renumbers
 * its tickets into the new one: old number n becomes n + offset. Here the old
 * project's ticket 45 is the new project's 1045. Seeded straight into the
 * database, as the script writes it, in projects stamped per run and deleted
 * after. A decoy ticket 45 in the new project must never be what an old id
 * opens.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";

const prisma = new PrismaClient<Prisma.PrismaClientOptions>({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const stamp = Date.now().toString().slice(-6);
const OLD = `MV${stamp}`;
const NEW = `NW${stamp}`;
const OLD_ID = `${OLD}-45`;
const NEW_ID = `${NEW}-1045`;
const TITLE = `E2E moved radar ticket ${stamp}`;
const DECOY = `E2E decoy forty-five ${stamp}`;

const projectIds: string[] = [];

test.beforeAll(async () => {
  const org = await prisma.organization.findUnique({ where: { slug: ORG }, select: { id: true } });
  if (!org) throw new Error(`seed missing: org "${ORG}" not found`);
  const alice = await prisma.user.findFirst({ where: { email: EMAIL }, select: { id: true } });
  if (!alice) throw new Error(`seed missing: user "${EMAIL}" not found`);
  const type = await prisma.workItemType.findFirst({ where: { orgId: null, key: { endsWith: ".task" } }, select: { id: true } });
  if (!type) throw new Error("seed missing: the built-in task type");

  const target = await prisma.project.create({ data: { orgId: org.id, name: `E2E New ${stamp}`, key: NEW }, select: { id: true } });
  projectIds.push(target.id);
  await prisma.workflowStatus.create({ data: { orgId: org.id, projectId: target.id, key: "todo", name: "To Do", category: "TODO", sortOrder: 0 } });
  const item = (ticketNumber: number, title: string) =>
    prisma.workItem.create({
      data: { orgId: org.id, projectId: target.id, workItemTypeId: type.id, createdById: alice.id, title, description: "", columnKey: "todo", ticketNumber },
    });
  await item(1045, TITLE);
  await item(45, DECOY);

  const old = await prisma.project.create({
    data: {
      orgId: org.id,
      name: `E2E Old ${stamp}`,
      key: OLD,
      archived: true,
      settings: { movedTo: { projectId: target.id, offset: 1000, maxNumber: 50 } },
    },
    select: { id: true },
  });
  projectIds.push(old.id);
});

test.afterAll(async ({ browser }) => {
  await resetQueryLanguage(browser).catch(() => undefined);
  if (projectIds.length) await prisma.project.deleteMany({ where: { id: { in: projectIds } } }).catch(() => undefined);
  await prisma.$disconnect();
});

test.describe("old ticket ids of a moved project", () => {
  test("a link with the old id opens the moved ticket, shown with its new id", async ({ page, signInAs }) => {
    test.setTimeout(90_000);
    await signInAs(EMAIL);
    await page.goto(`/${ORG}/work-items?item=${OLD_ID}`, { waitUntil: "domcontentloaded" });
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText(TITLE).first()).toBeVisible({ timeout: 30_000 });
    // The sheet heads the ticket with its new number.
    await expect(sheet.getByRole("heading", { name: /#1045\b/ })).toBeVisible();
    await expect(sheet.getByText(DECOY)).toHaveCount(0);
  });

  test("⌘K with the old id finds the moved ticket", async ({ page, signInAs }) => {
    test.setTimeout(90_000);
    await signInAs(EMAIL);
    await page.goto(`/${ORG}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("main", { timeout: 20_000 });
    const input = page.getByPlaceholder(/Search everything/i);
    await expect(async () => {
      await page.getByRole("button", { name: /search/i }).first().click({ timeout: 2_000 }).catch(() => {});
      await expect(input).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await input.fill(OLD_ID);
    const hit = page.getByRole("option").filter({ hasText: TITLE }).first();
    await expect(hit).toBeVisible({ timeout: 15_000 });
    await expect(hit).toContainText(NEW_ID);
    await expect(page.getByRole("option").filter({ hasText: DECOY })).toHaveCount(0);
  });

  test("the query editor suggests the new id for the old one, typed fast or key by key", async ({ page, signInAs }) => {
    test.setTimeout(120_000);
    await signInAs(EMAIL);
    await setQueryLanguage(page.request, true);
    await openIssues(page, { mode: "advanced" });
    const ed = editor(page);
    const list = page.getByRole("listbox");

    for (const delay of [5, 400]) {
      await ed.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
      await ed.pressSequentially(`key = ${OLD_ID}`, { delay });
      const option = list.getByRole("option").filter({ hasText: NEW_ID });
      await expect(option, `typed with ${delay} ms between keys`).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press("Escape");
    }

    // A query with the old id, opened from a link, lists the moved ticket, and
    // hovering the old id in the editor names it.
    await openIssues(page, { mode: "advanced", cql: `key = ${OLD_ID}` });
    await expect(ed).toContainText(OLD_ID, { timeout: 20_000 });
    await expect(page.getByRole("cell", { name: TITLE })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("cell", { name: DECOY })).toHaveCount(0);
    // Point at the middle of the old id itself, not of the whole line.
    const box = await ed.evaluate((el, word) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = (n.textContent ?? "").indexOf(word);
        if (at < 0) continue;
        const r = document.createRange();
        r.setStart(n, at + 2);
        r.setEnd(n, at + 3);
        const b = r.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      }
      return null;
    }, OLD_ID);
    expect(box, "the old id is in the editor").not.toBeNull();
    await page.mouse.move(box!.x - 20, box!.y);
    await page.mouse.move(box!.x, box!.y, { steps: 5 });
    await expect(page.locator(".cm-cql-hover")).toContainText(NEW_ID, { timeout: 15_000 });
  });
});
