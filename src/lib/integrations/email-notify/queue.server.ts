import { prisma } from "@/lib/db/client";
import { EMAIL_TYPE_OF_NOTIFICATION, cleanTypes, isCanonicalUuid, typeOnAtOf } from "./config";

/**
 * Putting a Cosmos notification in the email outbox. Called by
 * createNotification for every notification, right after the bell row is
 * written: a few indexed reads and an insert, never a call to the email
 * provider. A row holds ids only; the email is built, as its reader may see
 * it, when it is sent.
 *
 * Its own short transaction (never the bell's: a failure here must not lose
 * the bell). It takes its locks in the sender's order (the org's switch row,
 * the person's membership, their choices), so a switch-off, a removal or an
 * account deletion either commits first, and nothing is queued, or waits for
 * this insert and then deletes the new row.
 */
export async function queueEmailNotification(n: {
  orgId: string;
  userId: string;
  type: string;
  relatedType?: string | null;
  relatedId?: string | null;
  /** The bell row's id: one email per bell notification. */
  notificationId: string;
  /** The bell row's createdAt (the app's clock). */
  notifiedAt: Date;
}): Promise<boolean> {
  const type = EMAIL_TYPE_OF_NOTIFICATION[n.type];
  if (!type || n.relatedType !== "work_item" || !isCanonicalUuid(n.relatedId)) return false;
  return prisma.$transaction(async (tx) => {
    const settings = await tx.$queryRaw<{ enabled: boolean; enabled_at: Date | null }[]>`
      SELECT enabled, enabled_at FROM email_notify_settings WHERE org_id = ${n.orgId}::uuid FOR SHARE`;
    const s = settings[0];
    if (!s?.enabled || !s.enabled_at || !(n.notifiedAt > s.enabled_at)) return false;
    const member = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM org_members
      WHERE org_id = ${n.orgId}::uuid AND user_id = ${n.userId}::uuid AND removed_at IS NULL FOR SHARE`;
    if (!member.length) return false;
    const prefs = await tx.$queryRaw<{ notify_types: string[] | null; type_on_at: unknown }[]>`
      SELECT notify_types, type_on_at FROM email_notify_prefs
      WHERE org_id = ${n.orgId}::uuid AND user_id = ${n.userId}::uuid FOR SHARE`;
    const p = prefs[0];
    if (!p || !cleanTypes(p.notify_types).includes(type)) return false;
    const on = typeOnAtOf(p.type_on_at, type);
    if (!on || !(n.notifiedAt > on)) return false;
    const payload = JSON.stringify({ type, workItemId: n.relatedId });
    const inserted = await tx.$executeRaw`
      INSERT INTO email_notify_outbox (org_id, user_id, notification_id, notified_at, payload, next_attempt_at)
      VALUES (${n.orgId}::uuid, ${n.userId}::uuid, ${n.notificationId}::uuid, ${n.notifiedAt}, ${payload}::jsonb, ${n.notifiedAt})
      ON CONFLICT (notification_id) DO NOTHING`;
    return inserted > 0;
  });
}
