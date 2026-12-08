import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { confirmationHash } from "../src/lib/ai/confirmation-hash";

/**
 * Cosmo's proposed actions can be answered with the chip's Confirm / Cancel
 * buttons. A conversation with two proposals to delete a note is seeded
 * straight into the database (no model is needed: a Confirm click runs the
 * stored call with no model turn). Each chip names its own note; Confirm
 * deletes exactly that one; Cancel leaves the other in place and closes it.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const EMAIL = process.env.E2E_EMAIL ?? "alice@test.local";

const prisma = new PrismaClient<Prisma.PrismaClientOptions>({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const stamp = Date.now().toString().slice(-6);
const TITLE = `Confirm buttons ${stamp}`;
const KEEP = `Keep me ${stamp}`;
const DROP = `Delete me ${stamp}`;
let conversationId = "";
let keepId = "";
let dropId = "";

test.beforeAll(async () => {
  const org = await prisma.organization.findUnique({ where: { slug: ORG }, select: { id: true } });
  if (!org) throw new Error(`seed missing: org "${ORG}"`);
  const user = await prisma.user.findFirst({ where: { email: EMAIL }, select: { id: true } });
  if (!user) throw new Error(`seed missing: user "${EMAIL}"`);

  keepId = (await prisma.note.create({ data: { orgId: org.id, authorId: user.id, title: KEEP, content: "k" } })).id;
  dropId = (await prisma.note.create({ data: { orgId: org.id, authorId: user.id, title: DROP, content: "d" } })).id;
  conversationId = (await prisma.assistantConversation.create({ data: { orgId: org.id, userId: user.id, title: TITLE } })).id;
  const asked = await prisma.assistantMessage.create({ data: { conversationId, role: "USER", content: "delete my two notes" } });

  const expiresAt = new Date(Date.now() + 5 * 60_000);
  const toolCalls = [];
  for (const noteId of [keepId, dropId]) {
    const id = crypto.randomUUID();
    const args = { noteId };
    await prisma.assistantConfirmation.create({
      data: {
        id, orgId: org.id, userId: user.id, conversationId, toolName: "delete_note", args,
        argsHash: confirmationHash(args), idsHash: confirmationHash([noteId]), targetCount: 1,
        afterMessageId: asked.id, kid: "v1", expiresAt, clickable: true,
      },
    });
    toolCalls.push({
      id: `tc-${id}`, name: "delete_note", arguments: args,
      result: { status: "confirmation_required", tool: "delete_note", change: args, targetCount: 1, targetIds: [noteId], expiresAt: expiresAt.toISOString() },
      proposal: { confirmationId: id, expiresAt: expiresAt.toISOString(), clickable: true },
    });
  }
  await prisma.assistantMessage.create({
    data: { conversationId, role: "ASSISTANT", content: "Shall I delete both?", toolCalls: toolCalls as unknown as Prisma.InputJsonValue },
  });
});

test.afterAll(async () => {
  if (conversationId) await prisma.assistantConversation.delete({ where: { id: conversationId } }).catch(() => undefined);
  await prisma.note.deleteMany({ where: { id: { in: [keepId, dropId] } } }).catch(() => undefined);
  await prisma.$disconnect();
});

function drawer(page: Page) {
  return page.getByRole("complementary", { name: "assistant drawer" });
}

async function openAssistant(page: Page) {
  await expect(async () => {
    await page.getByRole("button", { name: "Open assistant" }).click();
    await expect(drawer(page)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

const noteExists = async (id: string) => (await prisma.note.count({ where: { id } })) === 1;

test("Confirm deletes exactly the note its chip names; Cancel keeps the other and closes it", async ({ page, signInAs }) => {
  await signInAs(EMAIL);
  await page.goto(`/${ORG}`);
  await openAssistant(page);
  const show = drawer(page).getByRole("button", { name: "Show conversation list" });
  if (await show.isVisible()) await show.click();
  await drawer(page).getByText(TITLE).click();

  // Seeded in this order: the first proposal deletes KEEP, the second DROP.
  // (By position: once DROP is gone its chip can no longer name it.)
  const chips = drawer(page).getByTestId("tool-call-chip");
  const keepChip = chips.nth(0);
  const dropChip = chips.nth(1);
  await expect(keepChip).toContainText(KEEP, { timeout: 20_000 });
  await expect(dropChip).toContainText(DROP);

  await dropChip.getByRole("button", { name: "Confirm delete note" }).click();
  await expect(drawer(page).getByText("Confirmed: delete note")).toBeVisible({ timeout: 20_000 });
  await expect(drawer(page).getByText("Done.", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(dropChip.getByTestId("proposal-state")).toHaveText("Confirmed", { timeout: 20_000 });
  expect(await noteExists(dropId)).toBe(false);
  expect(await noteExists(keepId)).toBe(true);

  await keepChip.getByRole("button", { name: "Cancel delete note" }).click();
  await expect(keepChip.getByTestId("proposal-state")).toHaveText("Cancelled", { timeout: 20_000 });
  await expect(keepChip.getByRole("button", { name: "Confirm delete note" })).toHaveCount(0);
  await expect(drawer(page).getByText("Cancelled: delete note")).toBeVisible();
  expect(await noteExists(keepId)).toBe(true);
});
