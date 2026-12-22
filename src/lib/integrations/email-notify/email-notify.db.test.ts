// @vitest-environment node
//
// Email notifications, end to end against a real database: the real
// createNotification queues, the real job sends through a stand-in sender.
// Each case has its positive control: the person who should get an email gets
// exactly one.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// The item reader, passed through. A test may run something after its Nth
// call: call 1 is step 9, call 2 is step 11's recheck.
const itemReads = vi.hoisted(() => ({ n: 0, after: new Map<number, () => Promise<void> | void>() }));
vi.mock("@/lib/work-items/query/readable-item.server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/work-items/query/readable-item.server")>();
  return {
    ...real,
    findReadableWorkItem: async (...a: Parameters<typeof real.findReadableWorkItem>) => {
      const r = await real.findReadableWorkItem(...a);
      await itemReads.after.get(++itemReads.n)?.();
      return r;
    },
  };
});
import { prisma } from "@/lib/db/client";
import { sealSecret } from "@/lib/crypto/vault";
import { createNotification } from "@/lib/notifications/create";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { EmailSendError, type sendAppEmail } from "@/lib/integrations/email-sender";
import { drainEmailNotifyOutbox, type EmailDrainOptions } from "./drain.server";
import { setEmailNotifySwitch, setMyEmailNotifyType, unsubscribeNotify, findNotifyUnsubscribe } from "./settings.server";
import { notifyUnsubscribeToken } from "./token";

process.env.SSO_VAULT_KEY = Buffer.alloc(32, 7).toString("base64");
delete process.env.SSO_VAULT_KEYS;
delete process.env.SSO_VAULT_ACTIVE_KID;
delete process.env.COSMOS_PUBLIC_URL;

const ORIGIN = "https://cosmos.example.com";
const orgIds: string[] = [];
const userIds: string[] = [];

afterAll(async () => {
  await prisma.emailNotifySend.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

type SendArgs = Parameters<typeof sendAppEmail>[0];
type Behaviour = "ok" | Error | ((a: SendArgs) => Promise<void>);

/** A stand-in for the email sender: records every request, answers as told (then "ok"). */
function fakeSender() {
  const calls: SendArgs[] = [];
  const script: Behaviour[] = [];
  const send = vi.fn(async (a: SendArgs) => {
    calls.push(a);
    const b = script.shift() ?? "ok";
    if (b === "ok") return;
    if (b instanceof Error) throw b;
    return b(a);
  }) as unknown as typeof sendAppEmail;
  return { send, calls, script };
}

const http = (status: number, providerCode: string | null = null, retryAfterMs: number | null = null) =>
  new EmailSendError(`Resend send failed with HTTP ${status}: {"message":"secret-body dana@example.com"}`, status, "http", providerCode, retryAfterMs);
const timeout = () => new EmailSendError("email send timed out", 0, "timeout");

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * An org with its own sender (a sealed fake key), the switch on, an owner,
 * and members `names` at @example.com who opted in to both types.
 */
async function setup(names: string[], opts: { switchOn?: boolean; optIn?: boolean; titles?: boolean } = {}) {
  const s = stamp();
  const mk = async (n: string) => {
    const u = await prisma.user.create({ data: { email: `${n}-${s}@example.com`, displayName: n } });
    userIds.push(u.id);
    return u;
  };
  const owner = await mk("owner");
  const org = await prisma.organization.create({
    data: {
      name: `mail ${s}`, slug: `mail-${s}`,
      ...(opts.titles ? { tenantClass: "COMMERCIAL", settings: { cql: { emailTitles: true } } } : { settings: { cql: { emailTitles: false } } }),
    },
  });
  orgIds.push(org.id);
  await prisma.orgMember.create({ data: { orgId: org.id, userId: owner.id, role: "OWNER", permissions: "0" } });
  await prisma.orgEmailSettings.create({
    data: { orgId: org.id, enabled: true, fromAddress: "Acme <notify@acme.example>", apiKey: { sealed: sealSecret("re_fake_key") } },
  });
  const people: Record<string, { id: string; email: string }> = {};
  for (const n of names) {
    const u = await mk(n);
    await prisma.orgMember.create({ data: { orgId: org.id, userId: u.id, role: "MEMBER", permissions: "0" } });
    people[n] = { id: u.id, email: u.email };
  }
  const project = await prisma.project.create({ data: { orgId: org.id, name: "EM", key: `EM${s.slice(-4).replace(/[^a-z]/gi, "Q").toUpperCase()}` } });
  await ensureFixtureStatuses(project.id);
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: { endsWith: ".task" } } })).id;

  if (opts.switchOn !== false) await setEmailNotifySwitch({ orgId: org.id, enabled: true, actorUserId: owner.id, origin: ORIGIN });
  // The switch's time and each opt-in's time are strictly before any notification.
  await new Promise((r) => setTimeout(r, 5));
  const optIn = async (n: string, types: ("assigned" | "mentioned")[] = ["assigned", "mentioned"]) => {
    for (const type of types) await setMyEmailNotifyType({ orgId: org.id, userId: people[n].id, type, on: true, email: people[n].email });
  };
  if (opts.switchOn !== false && opts.optIn !== false) for (const n of names) await optIn(n);
  await new Promise((r) => setTimeout(r, 5));

  const item = (title = "Fix the login loop") =>
    createFixtureWorkItem({ orgId: org.id, projectId: project.id, workItemTypeId: typeId, createdById: owner.id, title, columnKey: "todo" });
  const notify = async (userId: string, itemId: string, type = "work_item.assigned") => {
    const n = await createNotification({ orgId: org.id, userId, type, title: "You were assigned", relatedType: "work_item", relatedId: itemId });
    expect(n).not.toBeNull();
    return n!;
  };
  const queued = () => prisma.emailNotifyOutbox.findMany({ where: { orgId: org.id }, orderBy: { createdAt: "asc" } });
  const drain = (sender: ReturnType<typeof fakeSender>, o: Partial<EmailDrainOptions> = {}) =>
    drainEmailNotifyOutbox({ send: sender.send, orgId: org.id, timing: { throttleMs: 0 }, ...o });
  const settings = () => prisma.emailNotifySettings.findUniqueOrThrow({ where: { orgId: org.id } });
  return { org, owner, people, project, item, notify, queued, drain, optIn, settings };
}

const later = (ms: number) => () => new Date(Date.now() + ms);

beforeEach(() => {
  vi.restoreAllMocks();
  itemReads.n = 0;
  itemReads.after.clear();
});

describe("queueing", () => {
  it("deploys silently: a sender, members and notifications, but switch off and nobody opted in -> nothing queued, nothing sent", async () => {
    const s = await setup(["dana"], { switchOn: false });
    const item = await s.item();
    await s.notify(s.people.dana.id, item.id);
    expect(await s.queued()).toEqual([]);
    const f = fakeSender();
    expect((await s.drain(f)).sent).toBe(0);
    expect(f.calls).toEqual([]);
  });

  it("switch on but nobody opted in -> nothing queued", async () => {
    const s = await setup(["dana"], { optIn: false });
    await s.notify(s.people.dana.id, (await s.item()).id);
    expect(await s.queued()).toEqual([]);
  });

  it("queues one row per notification, ids only, with the bell's own time", async () => {
    const s = await setup(["dana", "eli"]);
    const item = await s.item();
    const n = await s.notify(s.people.dana.id, item.id);
    // A type that isn't emailed, and something that isn't a work item, are not queued.
    await createNotification({ orgId: s.org.id, userId: s.people.dana.id, type: "work_item.commented", title: "x", relatedType: "work_item", relatedId: item.id });
    await createNotification({ orgId: s.org.id, userId: s.people.dana.id, type: "work_item.assigned", title: "x" });
    const rows = await s.queued();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: s.people.dana.id, notificationId: n.id, payload: { type: "assigned", workItemId: item.id } });
    expect(rows[0].notifiedAt.getTime()).toBe(n.createdAt.getTime());
    expect(JSON.stringify(rows[0].payload)).not.toContain("You were assigned");
  });
});

describe("sending", () => {
  it("sends exactly one email through the org's own sender, with a stable key and the unsubscribe header", async () => {
    const s = await setup(["dana", "eli"]);
    const item = await s.item();
    await s.notify(s.people.dana.id, item.id);
    const f = fakeSender();
    const r = await s.drain(f);
    expect(r).toMatchObject({ sent: 1, skipped: 0, failed: 0, retried: 0, uncertain: 0 });
    expect(f.calls).toHaveLength(1);
    const c = f.calls[0];
    const row = (await prisma.emailNotifySend.findMany({ where: { userId: s.people.dana.id } }))[0];
    expect(c.to).toBe(s.people.dana.email);
    expect(c.orgConfig).toEqual({ apiKey: "re_fake_key", from: "Acme <notify@acme.example>" });
    expect(c.idempotencyKey).toBe(`${row.outboxId}.0`);
    expect(c.timeoutMs).toBe(15_000);
    const key = `${s.project.key}-${item.ticketNumber}`;
    // Titles are off for this org: no title anywhere.
    expect(c.subject).toBe(`Assigned to you: ${key}`);
    expect(c.text).toContain(`${ORIGIN}/${s.org.slug}/work-items?item=${item.id}`);
    expect(c.text).not.toContain("Fix the login loop");
    const lu = c.emailHeaders?.["List-Unsubscribe"] ?? "";
    expect(lu.startsWith(`<${ORIGIN}/api/v1/unsubscribe/notifications/`)).toBe(true);
    expect(lu.endsWith(">")).toBe(true);
    expect(lu.slice(1, -1)).not.toMatch(/[<>]/);
    expect(await s.queued()).toEqual([]);
    expect((await s.settings()).lastSentAt).not.toBeNull();
    // Nothing left: a second run sends nothing.
    expect((await s.drain(f)).sent).toBe(0);
    expect(f.calls).toHaveLength(1);
  });

  it("shows the title where the org allows titles by email and the item isn't marked", async () => {
    const s = await setup(["dana"], { titles: true });
    const ok = await s.item("Fix the login loop");
    const marked = await s.item("CUI//SP-PRVCY roster");
    await s.notify(s.people.dana.id, ok.id);
    await s.notify(s.people.dana.id, marked.id);
    const f = fakeSender();
    await s.drain(f);
    const subjects = f.calls.map((c) => c.subject).sort();
    expect(subjects).toEqual([`Assigned to you: ${s.project.key}-${marked.ticketNumber}`, `Assigned to you: ${s.project.key}-${ok.ticketNumber} - Fix the login loop`].sort());
    expect(JSON.stringify(f.calls)).not.toContain("PRVCY");
  });

  it("skips, as its recipient at send time: opted out, quiet hours, deactivated, sender gone; each with a positive control", async () => {
    const s = await setup(["dana", "eli", "fay", "gus", "hal"]);
    const item = await s.item();
    for (const n of ["dana", "eli", "fay", "gus", "hal"]) await s.notify(s.people[n].id, item.id);
    // eli unticks "assigned" after it was queued
    await setMyEmailNotifyType({ orgId: s.org.id, userId: s.people.eli.id, type: "assigned", on: false, email: s.people.eli.email });
    // fay is in quiet hours now
    const now = new Date();
    const hhmm = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
    await prisma.userPreferences.create({
      data: { userId: s.people.fay.id, dndEnabled: true, dndStart: hhmm(new Date(now.getTime() - 3600_000)), dndEnd: hhmm(new Date(now.getTime() + 3600_000)), dndTimezone: "UTC" },
    });
    // gus is deactivated
    await prisma.user.update({ where: { id: s.people.gus.id }, data: { deactivatedAt: new Date() } });
    // hal changed their address: their types are cleared, they opt in again for the new one
    await prisma.user.update({ where: { id: s.people.hal.id }, data: { email: `hal2-${stamp()}@example.com` } });

    const f = fakeSender();
    const r = await s.drain(f);
    expect(f.calls.map((c) => c.to)).toEqual([s.people.dana.email]);
    expect(r).toMatchObject({ sent: 1, skip_opted_out: 1, skip_quiet_hours: 1, skip_not_member: 1, skip_address_changed: 1 });
    expect((await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: s.org.id, userId: s.people.hal.id } } })).notifyTypes).toEqual([]);

    // The org's sender is turned off: nothing goes, and the card says why.
    await s.notify(s.people.dana.id, item.id);
    await prisma.orgEmailSettings.update({ where: { orgId: s.org.id }, data: { enabled: false } });
    const r2 = await s.drain(f);
    expect(r2).toMatchObject({ sent: 0, skip_sender_not_configured: 1 });
    expect((await s.settings()).lastErrorCode).toBe("sender_not_configured");
  });

  it("someone who can no longer open the item, or no longer gets notifications, gets no email", async () => {
    const s = await setup(["dana", "eli", "fay"]);
    const open = await s.item();
    const other = await prisma.project.create({ data: { orgId: s.org.id, name: "Locked", key: `LK${stamp().slice(-4).replace(/[^a-z]/gi, "Q").toUpperCase()}` } });
    await ensureFixtureStatuses(other.id);
    const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: { endsWith: ".task" } } })).id;
    const locked = await createFixtureWorkItem({ orgId: s.org.id, projectId: other.id, workItemTypeId: typeId, createdById: s.owner.id, title: "x", columnKey: "todo" });
    await s.notify(s.people.dana.id, open.id); // positive control
    await s.notify(s.people.eli.id, locked.id);
    await s.notify(s.people.fay.id, open.id);
    // After queueing: the project is limited to its team (eli isn't on it), and fay becomes a guest.
    await prisma.project.update({ where: { id: other.id }, data: { teamScopedAccess: true } });
    await prisma.orgMember.updateMany({ where: { orgId: s.org.id, userId: s.people.fay.id }, data: { role: "GUEST" } });
    const f = fakeSender();
    const r = await s.drain(f);
    expect(f.calls.map((c) => c.to)).toEqual([s.people.dana.email]);
    expect(r).toMatchObject({ sent: 1, skip_not_visible: 1, skip_no_notifications: 1 });
  });

  it("access lost in the last moment (after step 9, before step 11) still stops the email", async () => {
    const s = await setup(["dana"]);
    const item = await s.item();
    await s.notify(s.people.dana.id, item.id);
    // Step 9 sees the item; then the project is limited to its team (dana isn't on it).
    itemReads.after.set(1, async () => {
      await prisma.project.update({ where: { id: s.project.id }, data: { teamScopedAccess: true } });
    });
    const f = fakeSender();
    const r = await s.drain(f);
    expect(itemReads.n).toBe(2);
    expect(f.calls).toEqual([]);
    expect(r).toMatchObject({ sent: 0, skip_not_visible: 1 });
    expect(await s.queued()).toEqual([]);
    expect(await prisma.emailNotifySend.count({ where: { userId: s.people.dana.id } })).toBe(0);
  });

  it("a notifications permission lost in the last moment stops the email", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    itemReads.after.set(1, async () => {
      await prisma.orgMember.updateMany({ where: { orgId: s.org.id, userId: s.people.dana.id }, data: { role: "GUEST" } });
    });
    const f = fakeSender();
    const r = await s.drain(f);
    expect(f.calls).toEqual([]);
    expect(r).toMatchObject({ sent: 0, skip_no_notifications: 1 });
    expect(await s.queued()).toEqual([]);
    expect(await prisma.emailNotifySend.count({ where: { userId: s.people.dana.id } })).toBe(0);
  });

  it.each(["titles turned off for the org", "the project raised to CUI"] as const)(
    "%s in the last moment (during step 11): the email is built again without the title",
    async (change) => {
      const s = await setup(["dana"], { titles: true });
      const item = await s.item("Fix the login loop");
      await s.notify(s.people.dana.id, item.id);
      // Call 2 is step 11's item read; its org and classification reads come after it.
      itemReads.after.set(2, async () => {
        if (change === "titles turned off for the org") {
          await prisma.organization.update({ where: { id: s.org.id }, data: { settings: { cql: { emailTitles: false } } } });
        } else {
          await prisma.dataClassification.create({ data: { orgId: s.org.id, projectId: s.project.id, level: "CUI", appliedById: s.owner.id } });
        }
      });
      const f = fakeSender();
      const r1 = await s.drain(f);
      expect(r1.released).toBeGreaterThanOrEqual(1);
      await s.drain(f);
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0].subject).toBe(`Assigned to you: ${s.project.key}-${item.ticketNumber}`);
      expect(JSON.stringify(f.calls)).not.toContain("login loop");
    },
  );

  it("a title that became restricted in the last moment is not sent: the email is built again without it", async () => {
    const s = await setup(["dana"], { titles: true });
    const item = await s.item("Fix the login loop");
    await s.notify(s.people.dana.id, item.id);
    itemReads.after.set(1, async () => {
      await prisma.workItem.update({ where: { id: item.id }, data: { title: "CUI//SP-PRVCY roster" } });
    });
    const f = fakeSender();
    await s.drain(f);
    await s.drain(f);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].subject).toBe(`Assigned to you: ${s.project.key}-${item.ticketNumber}`);
    expect(JSON.stringify(f.calls)).not.toContain("PRVCY");
    expect(JSON.stringify(f.calls)).not.toContain("login loop");
  });

  it("caps at 20 an hour per person across orgs; the 21st is skipped and counted", async () => {
    const a = await setup(["dana"]);
    const item = await a.item();
    // 20 reservations in the last hour, from another org's sends.
    const now = Date.now();
    for (let i = 0; i < 20; i++) {
      await prisma.emailNotifySend.create({ data: { outboxId: crypto.randomUUID(), userId: a.people.dana.id, sentAt: new Date(now - 60_000 * (i + 1)) } });
    }
    await a.notify(a.people.dana.id, item.id);
    const f = fakeSender();
    expect(await a.drain(f)).toMatchObject({ sent: 0, capped: 1 });
    // One falls out of the hour: the next goes.
    await prisma.emailNotifySend.updateMany({ where: { userId: a.people.dana.id, sentAt: { lt: new Date(now - 19.5 * 60_000) } }, data: { sentAt: new Date(now - 2 * 3600_000) } });
    await a.notify(a.people.dana.id, item.id);
    expect(await a.drain(f)).toMatchObject({ sent: 1 });
  });

  it("deletes rows over an hour old, even while the org is held or the row backed off", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    await prisma.emailNotifySettings.update({ where: { orgId: s.org.id }, data: { heldUntil: new Date(Date.now() + 5 * 3600_000) } });
    await prisma.emailNotifyOutbox.updateMany({ where: { orgId: s.org.id }, data: { nextAttemptAt: new Date(Date.now() + 5 * 3600_000) } });
    const f = fakeSender();
    expect(await s.drain(f, { now: later(61 * 60_000) })).toMatchObject({ tooLate: 1, sent: 0 });
    expect(await s.queued()).toEqual([]);
    expect(f.calls).toEqual([]);
  });
});

describe("never revives what was turned off", () => {
  it("untick then re-tick, and unsubscribe then re-opt-in, skip rows queued before", async () => {
    const s = await setup(["dana", "eli"]);
    const item = await s.item();
    await s.notify(s.people.dana.id, item.id);
    await s.notify(s.people.eli.id, item.id);
    await setMyEmailNotifyType({ orgId: s.org.id, userId: s.people.dana.id, type: "assigned", on: false, email: s.people.dana.email });
    await new Promise((r) => setTimeout(r, 5));
    await setMyEmailNotifyType({ orgId: s.org.id, userId: s.people.dana.id, type: "assigned", on: true, email: s.people.dana.email });
    const found = await findNotifyUnsubscribe(notifyUnsubscribeToken(
      (await prisma.emailNotifyPrefs.findUniqueOrThrow({ where: { orgId_userId: { orgId: s.org.id, userId: s.people.eli.id } } })).unsubscribeKey,
      s.org.id, s.people.eli.id,
    ));
    expect(found).not.toBeNull();
    expect(await unsubscribeNotify(found!)).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    await s.optIn("eli", ["assigned"]);
    const f = fakeSender();
    expect(await s.drain(f)).toMatchObject({ sent: 0, skip_opted_out: 2 });
    // A new notification after the re-opt-in goes (positive control).
    await s.notify(s.people.eli.id, item.id);
    expect(await s.drain(f)).toMatchObject({ sent: 1 });
  });

  it("switch off deletes waiting rows; a repeated 'on' keeps its time, so waiting rows survive it", async () => {
    const s = await setup(["dana"]);
    const item = await s.item();
    await s.notify(s.people.dana.id, item.id);
    const before = (await s.settings()).enabledAt;
    expect(await setEmailNotifySwitch({ orgId: s.org.id, enabled: true, actorUserId: s.owner.id, origin: ORIGIN })).toBe(false);
    expect((await s.settings()).enabledAt).toEqual(before);
    const f = fakeSender();
    expect(await s.drain(f)).toMatchObject({ sent: 1 });

    await s.notify(s.people.dana.id, item.id);
    await setEmailNotifySwitch({ orgId: s.org.id, enabled: false, actorUserId: s.owner.id, origin: ORIGIN });
    expect(await s.queued()).toEqual([]);
    await setEmailNotifySwitch({ orgId: s.org.id, enabled: true, actorUserId: s.owner.id, origin: ORIGIN });
    expect(await s.drain(f)).toMatchObject({ sent: 0 });
  });
});

describe("the provider's answers", () => {
  it("a timeout holds the org, the retry reuses the key; a later mismatch settles it unsent and keeps the reservation", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(timeout());
    const r1 = await s.drain(f);
    expect(r1).toMatchObject({ sent: 0, retried: 1, held: 1 });
    const [row] = await s.queued();
    expect(row).toMatchObject({ uncertain: true, inFlight: false, attempts: 1, keyGen: 0 });
    expect((await s.settings()).lastErrorCode).toBe("sender_timeout");
    // Held: nothing tried while the hold lasts.
    await s.drain(f, { now: later(60_000) });
    expect(f.calls).toHaveLength(1);
    // After the hold and the backoff, the retry carries the same key; the
    // provider says the content changed: unknown outcome, never a second email.
    f.script.push(http(409, "invalid_idempotent_request"));
    const r3 = await s.drain(f, { now: later(3 * 60_000) });
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].idempotencyKey).toBe(f.calls[0].idempotencyKey);
    expect(r3).toMatchObject({ uncertain: 1, skip_idempotency_mismatch: 1, sent: 0 });
    expect(await s.queued()).toEqual([]);
    expect(await prisma.emailNotifySend.count({ where: { outboxId: row.id } })).toBe(1);
  });

  it("a mismatch on a row that was never uncertain is still settled unsent (step 14 never treats it as a plain refusal)", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(http(409, "invalid_idempotent_request"));
    expect(await s.drain(f)).toMatchObject({ uncertain: 1, failed: 0 });
    expect(await prisma.emailNotifySend.count({ where: { userId: s.people.dana.id } })).toBe(1);
  });

  it("401 holds the org for 10 minutes, drops the reservation and changes the key; saving the sender lifts the hold", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(http(401, "invalid_api_key"));
    const r = await s.drain(f);
    expect(r).toMatchObject({ held: 1, released: 1, sent: 0 });
    const st = await s.settings();
    expect(st.lastErrorCode).toBe("sender_refused:invalid_api_key");
    expect(st.heldUntil!.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    const [row] = await s.queued();
    expect(row).toMatchObject({ keyGen: 1, uncertain: false, leaseId: null });
    expect(await prisma.emailNotifySend.count({ where: { userId: s.people.dana.id } })).toBe(0);
    // New notifications still queue; the claim leaves them while held.
    await s.notify(s.people.dana.id, (await s.item()).id);
    await s.drain(f);
    expect(f.calls).toHaveLength(1);
    // The owner saves the sender (as the email-settings PUT does): the hold goes.
    await prisma.emailNotifySettings.update({ where: { orgId: s.org.id }, data: { heldUntil: null } });
    const r2 = await s.drain(f);
    expect(r2.sent).toBe(2);
    expect(f.calls[1].idempotencyKey).toBe(`${row.id}.1`);
  });

  it("a 400 fails the row for good and drops the reservation; the body is never stored", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(http(400, "validation_error"));
    expect(await s.drain(f)).toMatchObject({ failed: 1 });
    expect(await s.queued()).toEqual([]);
    expect(await prisma.emailNotifySend.count({ where: { userId: s.people.dana.id } })).toBe(0);
    const st = await s.settings();
    expect(st.lastErrorCode).toBe("http_400:validation_error");
    expect(JSON.stringify(st)).not.toContain("secret-body");
  });

  it("a quota 429 holds the org for an hour", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(http(429, "daily_quota_exceeded", 1000));
    await s.drain(f);
    const st = await s.settings();
    expect(st.lastErrorCode).toBe("quota_exceeded");
    expect(st.heldUntil!.getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
  });

  it("409 concurrent keeps the reservation and retries without counting a try", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(http(409, "concurrent_idempotent_requests"));
    expect(await s.drain(f)).toMatchObject({ retried: 1 });
    expect((await s.queued())[0]).toMatchObject({ uncertain: true, attempts: 0 });
    expect(await prisma.emailNotifySend.count({ where: { userId: s.people.dana.id } })).toBe(1);
  });

  it("an uncertain row whose sender key changed is settled, not resent under a new account", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    f.script.push(timeout());
    await s.drain(f);
    await prisma.orgEmailSettings.update({ where: { orgId: s.org.id }, data: { apiKey: { sealed: sealSecret("re_other_key") } } });
    await prisma.emailNotifySettings.update({ where: { orgId: s.org.id }, data: { heldUntil: null } });
    const r = await s.drain(f, { now: later(3 * 60_000) });
    expect(r).toMatchObject({ uncertain: 1, skip_sender_changed: 1, sent: 0 });
    expect(f.calls).toHaveLength(1);
  });

  it("slow failures hold the org too, so a healthy org's row still goes in the same run", async () => {
    const slow1 = await setup(["dana"]);
    const slow2 = await setup(["dana"]);
    const ok = await setup(["dana"]);
    for (const x of [slow1, slow2]) for (let i = 0; i < 3; i++) await x.notify(x.people.dana.id, (await x.item()).id);
    await ok.notify(ok.people.dana.id, (await ok.item()).id);
    const slowOrgs = new Set([slow1.org.id, slow2.org.id]);
    const f = fakeSender();
    const send = vi.fn(async (a: SendArgs) => {
      f.calls.push(a);
      if ([slow1, slow2].some((x) => x.people.dana.email === a.to)) {
        await new Promise((r) => setTimeout(r, 60));
        throw http(503);
      }
    }) as unknown as typeof sendAppEmail;
    const r = await drainEmailNotifyOutbox({
      send, orgId: [slow1.org.id, slow2.org.id, ok.org.id], timing: { throttleMs: 0, slowFailureMs: 50 },
    });
    expect(f.calls.filter((c) => c.to === ok.people.dana.email)).toHaveLength(1);
    // Each slow org was tried once, then held for the rest of the run (and 2 minutes).
    expect(f.calls.filter((c) => c.to !== ok.people.dana.email)).toHaveLength(2);
    expect(r.held).toBe(2);
    for (const id of slowOrgs) {
      expect((await prisma.emailNotifySettings.findUniqueOrThrow({ where: { orgId: id } })).lastErrorCode).toBe("sender_slow");
    }
  });

  it("an org with a big backlog doesn't hold up another's single row: one row per org per batch", async () => {
    const big = await setup(["dana"]);
    const small = await setup(["dana"]);
    const item = await big.item();
    for (let i = 0; i < 15; i++) await big.notify(big.people.dana.id, item.id);
    await small.notify(small.people.dana.id, (await small.item()).id);
    const order: string[] = [];
    const send = vi.fn(async (a: SendArgs) => void order.push(a.to)) as unknown as typeof sendAppEmail;
    await drainEmailNotifyOutbox({ send, orgId: [big.org.id, small.org.id], timing: { throttleMs: 0 } });
    const at = order.indexOf(small.people.dana.email);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(2);
  });
});

describe("running out of time, aborting, and two runs at once", () => {
  it("a run that starts with no time left claims nothing and sends nothing", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const f = fakeSender();
    let t = 0;
    const r = await s.drain(f, { elapsed: () => (t += 30_000) });
    expect(f.calls).toEqual([]);
    expect(r.sent).toBe(0);
    const [row] = await s.queued();
    expect(row).toMatchObject({ leaseId: null, inFlight: false });
  });

  it("an abort while step 11 waits gives the claimed row back untried, with no reservation kept", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const ac = new AbortController();
    // Abort during step 11 (its item recheck is call 2): the recheck before the send must give the row back.
    itemReads.after.set(2, () => ac.abort());
    const f = fakeSender();
    const r = await s.drain(f, { signal: ac.signal });
    expect(itemReads.n).toBe(2);
    expect(f.calls).toEqual([]);
    expect(r.sent).toBe(0);
    const [row] = await s.queued();
    expect(row).toMatchObject({ leaseId: null, inFlight: false, uncertain: false, attempts: 0 });
    expect(await prisma.emailNotifySend.count({ where: { outboxId: row.id } })).toBe(0);
    // And it goes out on the next run.
    expect((await s.drain(f)).sent).toBe(1);
  });

  it("an abort mid-send leaves the row in flight; it comes back as uncertain, with the same key", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    const ac = new AbortController();
    const f = fakeSender();
    f.script.push(async () => {
      ac.abort();
      throw new EmailSendError("email send aborted", 0, "aborted");
    });
    await s.drain(f, { signal: ac.signal });
    expect((await s.queued())[0]).toMatchObject({ inFlight: true });
    const r = await s.drain(f, { now: later(3 * 60_000) });
    expect(r.sent).toBe(1);
    expect(f.calls[1].idempotencyKey).toBe(f.calls[0].idempotencyKey);
  });

  it("two runs at once never send one row twice", async () => {
    const s = await setup(["dana", "eli", "fay"]);
    const item = await s.item();
    for (const n of ["dana", "eli", "fay"]) await s.notify(s.people[n].id, item.id);
    const f = fakeSender();
    await Promise.all([s.drain(f), s.drain(f), s.drain(f)]);
    expect(f.calls.map((c) => c.to).sort()).toEqual([s.people.dana.email, s.people.eli.email, s.people.fay.email].sort());
  });
});

describe("leaving ends it", () => {
  it("removal and account deletion clear choices and waiting emails; rejoining starts opted out", async () => {
    const s = await setup(["dana", "eli"]);
    const item = await s.item();
    await s.notify(s.people.dana.id, item.id);
    await s.notify(s.people.eli.id, item.id);
    const { endMemberCredentialsIn } = await import("@/lib/members/credentials.server");
    const m = await prisma.orgMember.findFirstOrThrow({ where: { orgId: s.org.id, userId: s.people.dana.id } });
    await prisma.$transaction(async (tx) => {
      await tx.orgMember.update({ where: { id: m.id }, data: { removedAt: new Date() } });
      await endMemberCredentialsIn(tx, { orgId: s.org.id, userId: s.people.dana.id, memberId: m.id, actorUserId: s.owner.id, reason: "removed" });
    });
    expect(await prisma.emailNotifyPrefs.count({ where: { userId: s.people.dana.id } })).toBe(0);
    expect(await prisma.emailNotifyOutbox.count({ where: { userId: s.people.dana.id } })).toBe(0);

    const { deleteUserAccount } = await import("@/lib/internal/delete-user");
    await deleteUserAccount({ userId: s.people.eli.id, email: s.people.eli.email, actorUserId: s.owner.id });
    expect(await prisma.emailNotifyPrefs.count({ where: { userId: s.people.eli.id } })).toBe(0);
    expect(await prisma.emailNotifyOutbox.count({ where: { userId: s.people.eli.id } })).toBe(0);
    const f = fakeSender();
    expect((await s.drain(f)).sent).toBe(0);
  });

  it("a member removed between queueing and sending gets nothing (the membership is re-read at send)", async () => {
    const s = await setup(["dana"]);
    await s.notify(s.people.dana.id, (await s.item()).id);
    await prisma.orgMember.updateMany({ where: { orgId: s.org.id, userId: s.people.dana.id }, data: { removedAt: new Date() } });
    const f = fakeSender();
    expect(await s.drain(f)).toMatchObject({ sent: 0, skip_not_member: 1 });
  });
});
