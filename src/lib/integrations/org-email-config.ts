import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { openSecret } from "@/lib/crypto/vault";

/**
 * Per-org transactional-email (Resend) config resolution.
 *
 * The org's provider API key is SEALED with the cosmos vault (AES-256-GCM keyring,
 * `{ sealed: <ciphertext> }` in the `OrgEmailSettings.apiKey` Json column) and is
 * unsealed ONLY here, server-side, at send time — mirroring how the org's Claude
 * connection resolves its sealed token (see src/lib/ai/ai-credentials.ts). The key
 * is never logged and never leaves this process except in the outbound Resend
 * Authorization header built by the sender.
 *
 * Resolution TOLERATES failure by returning null (a DB hiccup, a disabled row, an
 * incomplete config, or a corrupt/rotated/tampered sealed key all degrade to null),
 * so a broken per-org credential can never crash a send — the sender then falls
 * back to env RESEND_API_KEY/EMAIL_FROM, and finally to the inviter's Gmail.
 */

export interface OrgEmailConfig {
  apiKey: string;
  from: string;
  provider: string;
}

/** The `{ sealed }` Json shape the API-key column is persisted in. */
function isSealedRecord(value: unknown): value is { sealed: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "sealed" in value &&
    typeof (value as { sealed: unknown }).sealed === "string"
  );
}

/**
 * Does this Json value hold a sealed API key? A STATUS-only check (never unseals),
 * used by the GET route to report `configured` without touching the plaintext key.
 */
export function hasSealedApiKey(value: unknown): boolean {
  return isSealedRecord(value);
}

/** Open a `{ sealed }` Json value to plaintext, or null on absence/tamper. */
function unsealApiKey(value: unknown): string | null {
  if (isSealedRecord(value)) {
    try {
      return openSecret(value.sealed);
    } catch {
      return null; // corrupt / rotated / tampered → degrade, never throw
    }
  }
  return null;
}

/**
 * Resolve the org's transactional-email config, or null when it isn't usable.
 * Returns the unsealed config ONLY when the row is `enabled`, the sealed `apiKey`
 * opens successfully, AND a `fromAddress` is set; otherwise null.
 */
export async function getOrgEmailConfig(
  orgId: string,
  opts?: { includeDisabled?: boolean },
): Promise<OrgEmailConfig | null> {
  let settings: {
    provider: string;
    apiKey: unknown;
    fromAddress: string | null;
    enabled: boolean;
  } | null;
  try {
    settings = await prisma.orgEmailSettings.findUnique({
      where: { orgId },
      select: { provider: true, apiKey: true, fromAddress: true, enabled: true },
    });
  } catch {
    return null; // a DB hiccup degrades to the env/Gmail fallback — never throws
  }

  // `includeDisabled` is for the owner's "Send test" only: it lets an owner verify a
  // just-saved key BEFORE flipping Enabled on (real sends always require enabled).
  // A key + From are still mandatory — you can't send without them.
  if (!settings || (!opts?.includeDisabled && !settings.enabled) || !settings.fromAddress)
    return null;

  const apiKey = unsealApiKey(settings.apiKey);
  if (!apiKey) return null;

  return { apiKey, from: settings.fromAddress, provider: settings.provider };
}

/**
 * The org's own sender, for notification email, with no fallback and no
 * hiding of why: `ok` with the key and From; `not_configured` (no row,
 * disabled, no From, or no key stored); `unreadable` (a key is stored but
 * won't open). A database error THROWS, so the caller can retry rather than
 * read it as "not configured".
 *
 * `version` identifies the stored sender (a SHA-256 of the sealed key's JSON
 * text and the From, computed in SQL the one way every caller computes it), so
 * a failure seen with one key never acts on a sender an owner has since
 * changed. Pass a transaction client to read inside a transaction.
 */
export type StrictOrgEmailConfig =
  | { kind: "ok"; config: { apiKey: string; from: string }; version: string }
  | { kind: "not_configured" }
  | { kind: "unreadable"; version: string };

/**
 * The SQL for an org's sender version, over `org_email_settings` columns. Same
 * text everywhere it is compared. A fixed string: no input is ever spliced in.
 */
export const SENDER_VERSION_SQL = Prisma.raw(
  `encode(sha256(convert_to(coalesce(api_key::text, '') || '|' || coalesce(from_address, ''), 'UTF8')), 'hex')`,
);

export async function getOrgEmailConfigStrict(
  orgId: string,
  db: Pick<typeof prisma, "$queryRaw"> = prisma,
): Promise<StrictOrgEmailConfig> {
  const rows = await db.$queryRaw<{ enabled: boolean; from_address: string | null; api_key: unknown; version: string }[]>`
    SELECT enabled, from_address, api_key, ${SENDER_VERSION_SQL} AS version
    FROM org_email_settings WHERE org_id = ${orgId}::uuid`;
  const row = rows[0];
  if (!row || !row.enabled || !row.from_address?.trim() || !isSealedRecord(row.api_key)) return { kind: "not_configured" };
  const apiKey = unsealApiKey(row.api_key);
  if (!apiKey) return { kind: "unreadable", version: row.version };
  return { kind: "ok", config: { apiKey, from: row.from_address }, version: row.version };
}
