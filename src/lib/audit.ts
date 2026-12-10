import { headers } from "next/headers";
import { prisma } from "@/lib/db/client";
import type { Prisma } from "@prisma/client";
import { SESSION_COOKIE } from "@/lib/auth/client";
import { verifiedApiKeyId } from "@/lib/auth/api-key";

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
export type AuthMethod = "session" | "api_key";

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
 * script) there is nothing to record. OAuth tokens authenticate nothing yet;
 * they get a method of their own when they do.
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
  const cookie = h.get("cookie") ?? "";
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=`).test(cookie) ? { authMethod: "session" } : {};
}

const isRecord = (v: unknown): v is Record<string, Prisma.InputJsonValue> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Where an audit row is written. Pass a transaction client to make the row
 *  part of the change it records: if the row can't be written, the change
 *  rolls back with it. */
export type AuditWriter = Pick<Prisma.TransactionClient, "auditLog">;

/**
 * Many audit rows in one insert, for an action that changes many things at
 * once (a batch commit), all in one org. The caller's attribution is resolved once. Every
 * audit insert takes the audit chain's instance-wide lock until its
 * transaction ends, so a caller inside a long transaction writes these last.
 */
export async function logAuditMany(entries: readonly AuditEntry[], db: AuditWriter = prisma) {
  if (entries.length === 0) return;
  const orgId = entries[0].orgId;
  if (entries.some((e) => e.orgId !== orgId)) throw new Error("logAuditMany: every entry must be in the same org");
  const auth = await requestAuth(orgId);
  await db.auditLog.createMany({
    data: entries.map((entry) => ({
      orgId: entry.orgId,
      userId: entry.userId ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      metadata: entry.metadata === undefined || isRecord(entry.metadata)
        ? { ...auth, ...(entry.metadata ?? {}) }
        : entry.metadata,
      ipAddress: entry.ipAddress ?? null,
    })),
  });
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
