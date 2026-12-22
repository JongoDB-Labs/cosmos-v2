import { prisma } from "@/lib/db/client";
import { hasSealedApiKey } from "@/lib/integrations/org-email-config";
import { configuredPublicOrigin } from "@/lib/integrations/microsoft/hosts";
import { cleanTypes, effectiveTypes, isSendableAddress, normalizeAddress, type EmailNotifyType } from "./config";
import { newUnsubscribeKey, parseNotifyUnsubscribeToken, verifyNotifyUnsubscribeMac } from "./token";

/**
 * The org's email-notifications switch and each member's own choices. Both
 * write in the lock order the sender's last check uses (the switch row; the
 * membership, then the choices row), so a change either lands before an
 * email's last check or waits for it.
 */

/** The org's own sender is set up (enabled, a From, a key stored). Never the instance's. */
export async function orgSenderStatus(orgId: string): Promise<{ configured: boolean; from: string | null }> {
  const s = await prisma.orgEmailSettings.findUnique({ where: { orgId }, select: { enabled: true, fromAddress: true, apiKey: true } });
  const configured = !!s && s.enabled && !!s.fromAddress?.trim() && hasSealedApiKey(s.apiKey);
  return { configured, from: configured ? s!.fromAddress : null };
}

export async function emailNotifySetup(orgId: string) {
  const [settings, sender, queued] = await Promise.all([
    prisma.emailNotifySettings.findUnique({ where: { orgId } }),
    orgSenderStatus(orgId),
    prisma.emailNotifyOutbox.count({ where: { orgId } }),
  ]);
  const now = new Date();
  return {
    enabled: settings?.enabled ?? false,
    senderConfigured: sender.configured,
    from: sender.from,
    linkOrigin: configuredPublicOrigin() ?? settings?.publicOrigin ?? null,
    queued,
    lastSentAt: settings?.lastSentAt?.toISOString() ?? null,
    lastErrorAt: settings?.lastErrorAt?.toISOString() ?? null,
    lastErrorCode: settings?.lastErrorCode ?? null,
    heldUntil: settings?.heldUntil && settings.heldUntil > now ? settings.heldUntil.toISOString() : null,
  };
}

export class EmailNotifyConflict extends Error {}

/**
 * Turn the org's switch on or off. On: only with the org's own sender; the
 * time and the address it was turned on from are saved only when it goes from
 * off to on, so a repeated "on" keeps the emails already waiting. Off: the
 * waiting emails are deleted with it. Returns whether anything changed.
 */
export async function setEmailNotifySwitch(p: { orgId: string; enabled: boolean; actorUserId: string; origin: string }): Promise<boolean> {
  if (p.enabled && !(await orgSenderStatus(p.orgId)).configured) {
    throw new EmailNotifyConflict("Set up the organization's own email delivery first (Settings > Organization).");
  }
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO email_notify_settings (org_id, enabled, created_at, updated_at)
      VALUES (${p.orgId}::uuid, false, ${now}, ${now})
      ON CONFLICT (org_id) DO NOTHING`;
    const cur = await tx.$queryRaw<{ enabled: boolean }[]>`
      SELECT enabled FROM email_notify_settings WHERE org_id = ${p.orgId}::uuid FOR UPDATE`;
    const was = cur[0]?.enabled ?? false;
    if (was === p.enabled) return false;
    if (p.enabled) {
      await tx.emailNotifySettings.update({
        where: { orgId: p.orgId },
        data: { enabled: true, enabledAt: now, enabledById: p.actorUserId, publicOrigin: p.origin },
      });
    } else {
      await tx.emailNotifySettings.update({ where: { orgId: p.orgId }, data: { enabled: false } });
      await tx.emailNotifyOutbox.deleteMany({ where: { orgId: p.orgId } });
    }
    return true;
  });
}

/** What the signed-in member sees on Profile. */
export async function myEmailNotify(orgId: string, userId: string) {
  const [settings, sender, user, prefs] = await Promise.all([
    prisma.emailNotifySettings.findUnique({ where: { orgId }, select: { enabled: true } }),
    orgSenderStatus(orgId),
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.emailNotifyPrefs.findUnique({ where: { orgId_userId: { orgId, userId } }, select: { notifyTypes: true, optedInEmail: true } }),
  ]);
  const email = user?.email ?? "";
  const notifyTypes = effectiveTypes(prefs, email);
  return {
    available: !!settings?.enabled && sender.configured,
    email,
    eligible: isSendableAddress(email),
    notifyTypes,
    addressChanged: !!prefs && cleanTypes(prefs.notifyTypes).length > 0 && prefs.optedInEmail !== normalizeAddress(email),
  };
}

export class EmailNotifyForbidden extends Error {}

/**
 * Turn one type on or off for the signed-in member. Turning off always works.
 * Turning on needs the feature available, a sendable address, and `email` to
 * be the address they were shown; a first opt-in (none -> one type) pins that
 * address and makes a new unsubscribe key, so older links stop working.
 */
export async function setMyEmailNotifyType(p: {
  orgId: string;
  userId: string;
  type: EmailNotifyType;
  on: boolean;
  email: string;
}): Promise<void> {
  if (p.on) {
    const me = await myEmailNotify(p.orgId, p.userId);
    if (!me.available) throw new EmailNotifyConflict("Email notifications aren't turned on for this organization.");
    if (!me.eligible) throw new EmailNotifyConflict("Your account's email address can't receive notification email.");
    if (normalizeAddress(p.email) !== normalizeAddress(me.email)) {
      throw new EmailNotifyConflict("Your email address changed. Reload the page and try again.");
    }
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // The membership first: a removal waits for this, then deletes what it wrote.
    const member = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM org_members
      WHERE org_id = ${p.orgId}::uuid AND user_id = ${p.userId}::uuid AND removed_at IS NULL FOR SHARE`;
    if (!member.length) throw new EmailNotifyForbidden("Not a member of this organization.");
    await tx.$executeRaw`
      INSERT INTO email_notify_prefs (org_id, user_id, unsubscribe_key, created_at, updated_at)
      VALUES (${p.orgId}::uuid, ${p.userId}::uuid, ${newUnsubscribeKey()}, ${now}, ${now})
      ON CONFLICT (org_id, user_id) DO NOTHING`;
    const rows = await tx.$queryRaw<{ notify_types: string[] | null; type_on_at: unknown; opted_in_email: string | null }[]>`
      SELECT notify_types, type_on_at, opted_in_email FROM email_notify_prefs
      WHERE org_id = ${p.orgId}::uuid AND user_id = ${p.userId}::uuid FOR UPDATE`;
    const cur = rows[0];
    const user = await tx.user.findUnique({ where: { id: p.userId }, select: { email: true } });
    const address = normalizeAddress(user?.email ?? "");
    // As GET shows it: types pinned to an old address count as none.
    const current = effectiveTypes(
      cur ? { notifyTypes: cur.notify_types ?? [], optedInEmail: cur.opted_in_email } : null,
      user?.email ?? "",
    );
    const onAt = (cur?.type_on_at && typeof cur.type_on_at === "object" && !Array.isArray(cur.type_on_at)
      ? { ...(cur.type_on_at as Record<string, unknown>) }
      : {}) as Record<string, unknown>;

    if (!p.on) {
      if (!cleanTypes(cur?.notify_types).includes(p.type)) return;
      await tx.emailNotifyPrefs.update({
        where: { orgId_userId: { orgId: p.orgId, userId: p.userId } },
        data: { notifyTypes: cleanTypes(cur?.notify_types).filter((t) => t !== p.type) },
      });
      return;
    }
    if (address !== normalizeAddress(p.email)) throw new EmailNotifyConflict("Your email address changed. Reload the page and try again.");
    if (current.includes(p.type)) return; // already on: keep its time
    const first = current.length === 0;
    onAt[p.type] = now.toISOString();
    await tx.emailNotifyPrefs.update({
      where: { orgId_userId: { orgId: p.orgId, userId: p.userId } },
      data: {
        notifyTypes: [...current, p.type],
        typeOnAt: onAt as object,
        ...(first ? { optedInEmail: address, unsubscribeKey: newUnsubscribeKey() } : {}),
      },
    });
  });
}

/**
 * The person and org an unsubscribe link names, if the link is still good:
 * a well-formed token whose MAC matches that person's current key. Null
 * otherwise (the route answers 404 and changes nothing).
 */
export async function findNotifyUnsubscribe(token: string) {
  const t = parseNotifyUnsubscribeToken(token);
  if (!t) return null;
  const prefs = await prisma.emailNotifyPrefs.findUnique({
    where: { orgId_userId: { orgId: t.orgId, userId: t.userId } },
    select: { unsubscribeKey: true, notifyTypes: true, org: { select: { name: true } } },
  });
  if (!prefs || !verifyNotifyUnsubscribeMac(prefs.unsubscribeKey, t)) return null;
  return { orgId: t.orgId, userId: t.userId, key: prefs.unsubscribeKey, orgName: prefs.org.name, off: cleanTypes(prefs.notifyTypes).length === 0 };
}

/**
 * Turn off every email notification for that person in that org, in one
 * statement that holds only if the key is still the one the link was checked
 * with, so a link from before a newer opt-in can't undo it.
 */
export async function unsubscribeNotify(found: { orgId: string; userId: string; key: string }): Promise<boolean> {
  const n = await prisma.$executeRaw`
    UPDATE email_notify_prefs SET notify_types = '{}', updated_at = ${new Date()}
    WHERE org_id = ${found.orgId}::uuid AND user_id = ${found.userId}::uuid AND unsubscribe_key = ${found.key}`;
  return n > 0;
}
