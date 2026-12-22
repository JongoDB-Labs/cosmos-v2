import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isCanonicalUuid } from "./config";

/**
 * The unsubscribe link in a notification email: `<orgId>.<userId>.<mac>`, the
 * MAC keyed by the person's own random `unsubscribe_key` in that org. It works
 * without signing in, names one person in one org, and stops working when they
 * opt in again (a new opt-in makes a new key). Its own prefix keeps it from
 * ever passing as a filter-email token.
 */

/** A new `unsubscribe_key`: 32 random bytes. */
export const newUnsubscribeKey = (): string => randomBytes(32).toString("base64url");

function mac(key: string, orgId: string, userId: string): string {
  return createHmac("sha256", key).update(`notify-unsubscribe:${orgId.toLowerCase()}:${userId.toLowerCase()}`).digest("base64url");
}

export function notifyUnsubscribeToken(key: string, orgId: string, userId: string): string {
  return `${orgId.toLowerCase()}.${userId.toLowerCase()}.${mac(key, orgId, userId)}`;
}

export interface ParsedNotifyToken {
  orgId: string;
  userId: string;
  mac: string;
}

/** Both ids canonical UUIDs and the MAC a SHA-256 in base64url (43 chars), or null. */
export function parseNotifyUnsubscribeToken(token: string): ParsedNotifyToken | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [orgId, userId, m] = parts;
  if (!isCanonicalUuid(orgId) || !isCanonicalUuid(userId)) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(m)) return null;
  return { orgId: orgId.toLowerCase(), userId: userId.toLowerCase(), mac: m };
}

export function verifyNotifyUnsubscribeMac(key: string, t: ParsedNotifyToken): boolean {
  const want = Buffer.from(mac(key, t.orgId, t.userId));
  const got = Buffer.from(t.mac);
  return want.length === got.length && timingSafeEqual(want, got);
}
