/**
 * Email notifications: the constants and small pure rules shared by the
 * queue, the sender job, the routes and the Profile/Integrations screens.
 *
 * Notifications are emailed only through the org's own email sender (the
 * owner's Settings > Organization > Email delivery), never the instance's,
 * and only to people who turned them on themselves. Client-safe: no server
 * imports here.
 */

/** The notifications a person can have emailed, as in Slack. */
export const EMAIL_NOTIFY_TYPES = ["assigned", "mentioned"] as const;
export type EmailNotifyType = (typeof EMAIL_NOTIFY_TYPES)[number];

/** Cosmos notification type -> the email choice that covers it. */
export const EMAIL_TYPE_OF_NOTIFICATION: Readonly<Record<string, EmailNotifyType>> = {
  "work_item.assigned": "assigned",
  "comment.mentioned": "mentioned",
};

export const isEmailNotifyType = (v: unknown): v is EmailNotifyType =>
  typeof v === "string" && (EMAIL_NOTIFY_TYPES as readonly string[]).includes(v);

/** At most this many notification emails per person per rolling hour, across all orgs. */
export const EMAIL_NOTIFY_HOURLY_CAP = 20;

/** A canonical UUID (any version), lower or upper case. */
export const isCanonicalUuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** How an address is stored and compared: trimmed and lower-cased. */
export const normalizeAddress = (email: string): string => email.trim().toLowerCase();

/** Domains that never receive mail: reserved names and Cosmos's own placeholders. */
const UNSENDABLE_TLDS = new Set(["invalid", "local", "localhost", "test"]);

/**
 * Whether an account email can receive notification email: exactly one bare
 * address (`local@domain.tld`: no spaces, commas, angle brackets, quotes or
 * control characters, at most 254 characters), and not a placeholder.
 * Placeholders are SSO accounts whose address wasn't trusted (`@sso.local`),
 * deleted accounts (`@deleted.invalid`), bots (`@<org>.cosmos.local`) and test
 * fixtures (`.test`, `.local`). One rule for the Profile screen, the opt-in
 * and the send.
 */
export function isSendableAddress(email: string | null | undefined): boolean {
  if (typeof email !== "string") return false;
  const a = normalizeAddress(email);
  if (a.length === 0 || a.length > 254) return false;
  // One @, a non-empty local part, a dotted domain; none of: whitespace, control
  // characters, , ; < > " ' ( ) [ ] \ or a second @.
  const m = /^([^\s@,;<>"'()[\]\\\u0000-\u001f\u007f]+)@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/.exec(a);
  if (!m) return false;
  const tld = m[2].slice(m[2].lastIndexOf(".") + 1);
  return !UNSENDABLE_TLDS.has(tld);
}

/** The person's stored choices, with types that are no longer offered dropped. */
export const cleanTypes = (v: readonly string[] | null | undefined): EmailNotifyType[] =>
  (v ?? []).filter(isEmailNotifyType);

/**
 * When each type was last turned on, from the stored JSON. Anything malformed
 * reads as missing, which the sender treats as "not on".
 */
export function typeOnAtOf(v: unknown, type: EmailNotifyType): Date | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const raw = (v as Record<string, unknown>)[type];
  if (typeof raw !== "string") return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The types the person has on, as GET shows them: none when the address they
 * opted in with is no longer their account's.
 */
export function effectiveTypes(
  prefs: { notifyTypes: readonly string[]; optedInEmail: string | null } | null,
  accountEmail: string,
): EmailNotifyType[] {
  if (!prefs) return [];
  if (prefs.optedInEmail !== normalizeAddress(accountEmail)) return [];
  return cleanTypes(prefs.notifyTypes);
}
