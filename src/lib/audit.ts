import { headers } from "next/headers";
import { prisma } from "@/lib/db/client";
import type { Prisma } from "@prisma/client";
import { SESSION_COOKIE } from "@/lib/auth/client";
import { verifiedApiKeyId } from "@/lib/auth/api-key";
import { classifyBearer } from "@/lib/auth/bearer";
import { asOrmWriteError } from "@/lib/db/raw-write-errors";

export interface AuditEntry {
  orgId: string;
  userId?: string;
  action: string;
  entity: string;
  entityId?: string;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string;
}

/** How the request behind an audited action authenticated. */
export type AuthMethod = "session" | "api_key" | "oauth";

/**
 * How the current request authenticated, and with which key. A key acts as the
 * user who minted it, so `userId` alone can't say whether a person did
 * something in the app or a script did it with their key; these fields can.
 *
 * Read from the same request headers authentication reads, so the ~200 call
 * sites of logAudit need no change. Nothing here trusts a header's claim: a
 * key is recorded only when its secret verifies (the check authentication
 * itself makes), so a signed-in user who adds someone's key prefix to a
 * request can't pin their write on that key. A bearer that doesn't verify
 * authenticated nothing, so the cookie decides. Outside a request (a job, a
 * script) there is nothing to record. A connected app's access token is never
 * read past to a cookie sent with it: authentication doesn't, and the row would
 * blame the person's browser for what the app did.
 */
async function requestAuth(orgId: string): Promise<{ authMethod?: AuthMethod; apiKeyId?: string }> {
  let h: Headers;
  try {
    h = await headers();
  } catch {
    return {};
  }
  const keyId = await verifiedApiKeyId(h.get("authorization"), orgId);
  if (keyId) return { authMethod: "api_key", apiKeyId: keyId };
  if (classifyBearer(h.get("authorization")) === "oauth_access") return { authMethod: "oauth" };
  const cookie = h.get("cookie") ?? "";
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=`).test(cookie) ? { authMethod: "session" } : {};
}

const isRecord = (v: unknown): v is Record<string, Prisma.InputJsonValue> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Where an audit row is written. Pass a transaction client to make the row
 *  part of the change it records: if the row can't be written, the change
 *  rolls back with it. */
export type AuditWriter = Pick<Prisma.TransactionClient, "auditLog">;

/** Where `logAuditMany` writes: it needs only raw statements. */
export type AuditBulkWriter = Pick<Prisma.TransactionClient, "$executeRaw">;

/**
 * Many audit rows in one statement, for an action that changes many things at
 * once (a batch commit), all in one org. The caller's attribution is resolved once. Every
 * audit insert takes the audit chain's instance-wide lock until its
 * transaction ends, so a caller inside a long transaction writes these last.
 *
 * The same rows as one logAudit per entry: rows go in entry order (`seq`
 * follows it), and the hash-chain trigger fills `prev_hash` and `row_hash` as
 * for any insert. One raw statement instead of Prisma's multi-row insert keeps
 * the batch commit's lock short (USMCPO-86); raw-insert-columns.db.test.ts
 * holds the column list.
 */
export async function logAuditMany(entries: readonly AuditEntry[], db: AuditBulkWriter = prisma) {
  if (entries.length === 0) return;
  const orgId = entries[0].orgId;
  if (entries.some((e) => e.orgId !== orgId)) throw new Error("logAuditMany: every entry must be in the same org");
  const auth = await requestAuth(orgId);
  const metadata = entries.map((entry) =>
    entry.metadata === undefined || isRecord(entry.metadata) ? { ...auth, ...(entry.metadata ?? {}) } : entry.metadata,
  );
  const at = new Date().toISOString();
  await asOrmWriteError(
    "AuditLog",
    db.$executeRaw`
      INSERT INTO audit_logs (org_id, user_id, action, entity, entity_id, metadata, ip_address, created_at)
      SELECT a.org_id, a.user_id, a.action, a.entity, a.entity_id, a.metadata::jsonb, a.ip_address,
             ${at}::timestamptz AT TIME ZONE 'UTC'
      FROM unnest(${entries.map((e) => e.orgId)}::uuid[], ${entries.map((e) => e.userId ?? null)}::uuid[],
                  ${entries.map((e) => e.action)}::text[], ${entries.map((e) => e.entity)}::text[],
                  ${entries.map((e) => e.entityId ?? null)}::text[], ${metadata.map((m) => JSON.stringify(m))}::text[],
                  ${entries.map((e) => e.ipAddress ?? null)}::text[])
           WITH ORDINALITY AS a(org_id, user_id, action, entity, entity_id, metadata, ip_address, ord)
      ORDER BY a.ord
    `,
  );
}

export async function logAudit(entry: AuditEntry, db: AuditWriter = prisma) {
  const auth = await requestAuth(entry.orgId);
  // Recorded beside the caller's own metadata, which wins on a clash; a
  // non-object metadata value is kept as it was.
  const metadata = entry.metadata === undefined || isRecord(entry.metadata)
    ? { ...auth, ...(entry.metadata ?? {}) }
    : entry.metadata;
  await db.auditLog.create({
    data: {
      orgId: entry.orgId,
      userId: entry.userId ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      metadata,
      ipAddress: entry.ipAddress ?? null,
    },
  });
}
