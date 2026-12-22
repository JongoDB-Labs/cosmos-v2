import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { test, expect } from "./fixtures/auth";
import { notifyUnsubscribeToken } from "../src/lib/integrations/email-notify/token";

/**
 * E2E journey — email notifications: an admin turns them on for the org in
 * Integrations, a member turns them on for themselves on Profile, then, signed
 * out, opens the unsubscribe link from an email and confirms. The last step is
 * the one only a real browser proves: its plain form POST must pass the
 * proxy's same-origin check without a session.
 *
 * What is sent, to whom and when (the job) is covered against a real database
 * in src/lib/integrations/email-notify/email-notify.db.test.ts: e2e sets
 * JOBS_DISABLED and sends no mail.
 *
 * Mutating — CI e2e job (Postgres + seed). The org's sender row is put back
 * as it was afterwards. A sender only has to be STORED for the screens (they
 * never open its key), so a placeholder stands in for a sealed key.
 */

const ORG = process.env.E2E_ORG_SLUG ?? "test-org";
const ALICE = process.env.E2E_EMAIL ?? "alice@test.local";

const prisma = new PrismaClient<Prisma.PrismaClientOptions>({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

test.describe("Email notifications", () => {
  let orgId = "";
  let memberEmail = "";
  let memberId = "";
  let previousSender: { enabled: boolean; fromAddress: string | null; apiKey: Prisma.JsonValue | null } | null = null;

  test.beforeAll(async () => {
    const org = await prisma.organization.findUniqueOrThrow({ where: { slug: ORG }, select: { id: true } });
    orgId = org.id;
    previousSender = await prisma.orgEmailSettings.findUnique({ where: { orgId }, select: { enabled: true, fromAddress: true, apiKey: true } });
    const sender = { enabled: true, fromAddress: "COSMOS <notify@e2e.example.com>", apiKey: { sealed: "e2e-placeholder" } };
    await prisma.orgEmailSettings.upsert({ where: { orgId }, create: { orgId, ...sender }, update: sender });
    // A member with a real-looking address (test domains can't opt in).
    memberEmail = `mail-${Date.now()}@example.com`;
    const u = await prisma.user.create({ data: { email: memberEmail, displayName: "Mail Member" } });
    memberId = u.id;
    await prisma.orgMember.create({ data: { orgId, userId: u.id, role: "MEMBER" } });
  });

  test.afterAll(async () => {
    await prisma.emailNotifyPrefs.deleteMany({ where: { orgId, userId: memberId } }).catch(() => undefined);
    await prisma.emailNotifySettings.deleteMany({ where: { orgId } }).catch(() => undefined);
    if (previousSender) {
      await prisma.orgEmailSettings.update({
        where: { orgId },
        data: { ...previousSender, apiKey: previousSender.apiKey === null ? Prisma.DbNull : (previousSender.apiKey as Prisma.InputJsonValue) },
      });
    } else {
      await prisma.orgEmailSettings.deleteMany({ where: { orgId } });
    }
    await prisma.orgMember.deleteMany({ where: { orgId, userId: memberId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: memberId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  test("admin turns it on, a member opts in, then unsubscribes from the email's link while signed out", async ({ page, signInAs, browser, baseURL }) => {
    test.setTimeout(120_000);

    // 1. The admin turns it on in Integrations.
    await signInAs(ALICE);
    await page.goto(`/${ORG}/settings/integrations`);
    const orgSwitch = page.getByRole("switch", { name: "Send notification emails" });
    await expect(orgSwitch).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("definition").filter({ hasText: "from COSMOS <notify@e2e.example.com>" })).toBeVisible();
    await orgSwitch.click();
    await expect(orgSwitch).toHaveAttribute("aria-checked", "true", { timeout: 10_000 });

    // 2. The member turns on "assigned" for themselves on Profile.
    await page.context().clearCookies();
    await signInAs(memberEmail);
    await page.goto(`/${ORG}/settings/profile`);
    await expect(page.getByText(`Emails go to ${memberEmail}`)).toBeVisible({ timeout: 30_000 });
    const assigned = page.getByRole("switch", { name: "Email: An item is assigned to me" });
    await assigned.click();
    await expect(assigned).toHaveAttribute("aria-checked", "true", { timeout: 10_000 });
    const prefs = await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId, userId: memberId } } });
    expect(prefs.notifyTypes).toEqual(["assigned"]);
    expect(prefs.optedInEmail).toBe(memberEmail);

    // 3. Signed out, in a fresh browser: open the link from an email, confirm.
    const token = notifyUnsubscribeToken(prefs.unsubscribeKey, orgId, memberId);
    const anon = await browser.newContext({ baseURL: baseURL ?? "http://localhost:3000" });
    const p2 = await anon.newPage();
    await p2.goto(`/api/v1/unsubscribe/notifications/${token}`);
    await expect(p2.getByRole("heading", { name: "Unsubscribe from COSMOS notification emails?" })).toBeVisible();
    // Opening the page changed nothing.
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId, userId: memberId } } })).notifyTypes).toEqual(["assigned"]);
    await p2.getByRole("button", { name: "Unsubscribe" }).click();
    await expect(p2.getByRole("heading", { name: "You're unsubscribed" })).toBeVisible();
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId, userId: memberId } } })).notifyTypes).toEqual([]);
    await anon.close();
  });
});
