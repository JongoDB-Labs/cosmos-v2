// Shared by the two time-zone DB tests: every time the email channel writes or
// compares is the app's clock in UTC, so a database session in another time
// zone changes nothing. Through the real createNotification path.
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db/client";
import { sealSecret } from "@/lib/crypto/vault";
import { createNotification } from "@/lib/notifications/create";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { drainEmailNotifyOutbox } from "../drain.server";
import { setEmailNotifySwitch, setMyEmailNotifyType } from "../settings.server";

export function timezoneCase(tz: string) {
  const ids = { org: "", users: [] as string[] };
  afterAll(async () => {
    await prisma.emailNotifySend.deleteMany({ where: { userId: { in: ids.users } } }).catch(() => undefined);
    if (ids.org) await prisma.organization.deleteMany({ where: { id: ids.org } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } }).catch(() => undefined);
  });

  describe(`email notifications on a database session in ${tz}`, () => {
    it("stores the bell's time and the outbox time on the app clock, and sends", async () => {
      const [{ tz: seen }] = await prisma.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
      expect(seen).toBe(tz);
      const s = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const owner = await prisma.user.create({ data: { email: `o-${s}@example.com`, displayName: "o" } });
      const dana = await prisma.user.create({ data: { email: `d-${s}@example.com`, displayName: "d" } });
      ids.users.push(owner.id, dana.id);
      const org = await prisma.organization.create({ data: { name: `tz ${s}`, slug: `tz-${s}` } });
      ids.org = org.id;
      await prisma.orgMember.create({ data: { orgId: org.id, userId: owner.id, role: "OWNER", permissions: "0" } });
      await prisma.orgMember.create({ data: { orgId: org.id, userId: dana.id, role: "MEMBER", permissions: "0" } });
      await prisma.orgEmailSettings.create({ data: { orgId: org.id, enabled: true, fromAddress: "n@tz.example", apiKey: { sealed: sealSecret("re_tz") } } });
      const project = await prisma.project.create({ data: { orgId: org.id, name: "TZ", key: `TZ${s.slice(-3).replace(/[^a-z]/gi, "Q").toUpperCase()}` } });
      await ensureFixtureStatuses(project.id);
      const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: { endsWith: ".task" } } })).id;
      const item = await createFixtureWorkItem({ orgId: org.id, projectId: project.id, workItemTypeId: typeId, createdById: owner.id, title: "t", columnKey: "todo" });

      await setEmailNotifySwitch({ orgId: org.id, enabled: true, actorUserId: owner.id, origin: "https://cosmos.example.com" });
      await setMyEmailNotifyType({ orgId: org.id, userId: dana.id, type: "assigned", on: true, email: dana.email });
      await new Promise((r) => setTimeout(r, 5));

      const before = Date.now();
      const n = await createNotification({ orgId: org.id, userId: dana.id, type: "work_item.assigned", title: "x", relatedType: "work_item", relatedId: item.id });
      const after = Date.now();
      expect(n).not.toBeNull();
      // Re-read from the database: the stored instant is the app's, not hours off.
      const bell = await prisma.notification.findUniqueOrThrow({ where: { id: n!.id } });
      expect(bell.createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(bell.createdAt.getTime()).toBeLessThanOrEqual(after);
      const [row] = await prisma.emailNotifyOutbox.findMany({ where: { orgId: org.id } });
      expect(row.notifiedAt.getTime()).toBe(bell.createdAt.getTime());
      const settings = await prisma.emailNotifySettings.findUniqueOrThrow({ where: { orgId: org.id } });
      expect(Math.abs(settings.enabledAt!.getTime() - before)).toBeLessThan(60_000);

      const sent: string[] = [];
      const r = await drainEmailNotifyOutbox({ orgId: org.id, timing: { throttleMs: 0 }, send: (async (a: { to: string }) => void sent.push(a.to)) as never });
      expect(r.sent).toBe(1);
      const reservation = await prisma.emailNotifySend.findFirstOrThrow({ where: { userId: dana.id } });
      expect(Math.abs(reservation.sentAt.getTime() - Date.now())).toBeLessThan(60_000);
    });
  });
}
