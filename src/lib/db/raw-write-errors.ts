/**
 * A raw SQL write fails with a different Prisma code from the ORM write it
 * replaces: P2010 ("raw query failed") for a foreign key, a unique key or a
 * deadlock alike, where the ORM raised P2003, P2002 or P2034. Callers and
 * `handleApiError` decide on those codes (a 400, a 409, the batch commit's
 * deadlock retry), so a raw write that replaces an ORM one goes through
 * `asOrmWriteError` and fails as it did before (USMCPO-86).
 */
import { Prisma } from "@prisma/client";

/** Prisma 7 with the pg adapter: a raw statement's failure, as `meta.driverAdapterError.cause.kind`. */
const ORM_CODE_OF_KIND: Readonly<Record<string, "P2003" | "P2002" | "P2034">> = {
  ForeignKeyConstraintViolation: "P2003",
  UniqueConstraintViolation: "P2002",
  // Postgres 40P01 (deadlock) and 40001 (serialization failure).
  TransactionWriteConflict: "P2034",
};

function kindOf(meta: unknown): string | undefined {
  const kind = (meta as { driverAdapterError?: { cause?: { kind?: unknown } } } | undefined)?.driverAdapterError?.cause?.kind;
  return typeof kind === "string" ? kind : undefined;
}

/**
 * Postgres gave this transaction up for another's sake (a deadlock, 40P01, or
 * a serialization failure, 40001) and rolled it back: the same work can be
 * run again. From the ORM (or asOrmWriteError) that is P2034; from a raw
 * statement not wrapped in asOrmWriteError (a lock read, an advisory lock) it
 * is P2010 with the adapter's kind. Prisma 7 never sets `meta.code` here.
 */
export function isWriteConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return e.code === "P2034" || (e.code === "P2010" && kindOf(e.meta) === "TransactionWriteConflict");
}

/**
 * Run a raw write; a foreign-key, unique or deadlock/write-conflict failure is
 * rethrown as the P2003 / P2002 / P2034 the ORM would have raised, with the
 * model's name and the original meta (handleApiError reads the database's
 * message from it), and the original error as its `cause`. Anything else is
 * rethrown unchanged.
 */
export async function asOrmWriteError<T>(modelName: string, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2010") throw e;
    const kind = kindOf(e.meta);
    const code = kind === undefined ? undefined : ORM_CODE_OF_KIND[kind];
    if (!code) throw e;
    const mapped = new Prisma.PrismaClientKnownRequestError(e.message, {
      code,
      clientVersion: Prisma.prismaVersion.client,
      meta: { modelName, ...e.meta },
    });
    mapped.cause = e;
    throw mapped;
  }
}
