// @vitest-environment node
//
// asOrmWriteError: a raw statement's foreign-key, unique and deadlock failures
// come back with the codes the ORM raises for them, so callers and
// handleApiError answer as before. The metas are the ones Prisma 7 with the pg
// adapter gave for real raw statements (captured against Postgres 16).
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { asOrmWriteError, isWriteConflict } from "./raw-write-errors";
import { handleApiError } from "@/lib/api-helpers";

const raw = (cause: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError("Raw query failed.", {
    code: "P2010",
    clientVersion: Prisma.prismaVersion.client,
    meta: { driverAdapterError: { name: "DriverAdapterError", cause } },
  });

const FK_STATUS = {
  originalCode: "23503",
  originalMessage: 'insert or update on table "work_items" violates foreign key constraint "work_items_project_id_column_key_fkey"',
  kind: "ForeignKeyConstraintViolation",
  constraint: { index: "work_items_project_id_column_key_fkey" },
};
const FK_PARENT = {
  originalCode: "23503",
  originalMessage: 'insert or update on table "work_items" violates foreign key constraint "work_items_parent_id_fkey"',
  kind: "ForeignKeyConstraintViolation",
  constraint: { index: "work_items_parent_id_fkey" },
};
const UNIQUE = {
  originalCode: "23505",
  originalMessage: 'duplicate key value violates unique constraint "work_items_org_id_project_id_ticket_number_key"',
  kind: "UniqueConstraintViolation",
  constraint: { index: "work_items_org_id_project_id_ticket_number_key" },
  table: "work_items",
};
const DEADLOCK = { originalCode: "40P01", originalMessage: "deadlock detected", kind: "TransactionWriteConflict" };

async function caught(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as Prisma.PrismaClientKnownRequestError;
  }
  throw new Error("expected a failure");
}

describe("asOrmWriteError", () => {
  it("passes a result through", async () => {
    expect(await asOrmWriteError("WorkItem", Promise.resolve(3))).toBe(3);
  });

  it("a foreign key: P2003 with the model and the original meta, the original kept as cause; the HTTP answer is today's", async () => {
    const original = raw(FK_STATUS);
    const e = await caught(asOrmWriteError("WorkItem", Promise.reject(original)));
    expect(e).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(e.code).toBe("P2003");
    expect(e.meta).toEqual({ modelName: "WorkItem", driverAdapterError: { name: "DriverAdapterError", cause: FK_STATUS } });
    expect(e.cause).toBe(original);
    expect(e.message).toBe(original.message);
    const res = handleApiError(e);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "That status doesn't exist in this project." });

    const parent = await caught(asOrmWriteError("WorkItem", Promise.reject(raw(FK_PARENT))));
    expect(parent.code).toBe("P2003");
    const res2 = handleApiError(parent);
    expect(res2.status).toBe(400);
    expect((await res2.json()).detail).toBe("This refers to something that no longer exists.");
  });

  it("a unique key: P2002, a 409", async () => {
    const e = await caught(asOrmWriteError("WorkItem", Promise.reject(raw(UNIQUE))));
    expect(e.code).toBe("P2002");
    expect(e.meta).toMatchObject({ modelName: "WorkItem" });
    expect(handleApiError(e).status).toBe(409);
  });

  it("a deadlock or write conflict: P2034, a 409 (and the batch commit's retry sees it)", async () => {
    const e = await caught(asOrmWriteError("AuditLog", Promise.reject(raw(DEADLOCK))));
    expect(e.code).toBe("P2034");
    expect(e.meta).toMatchObject({ modelName: "AuditLog" });
    expect(handleApiError(e).status).toBe(409);
    const serial = await caught(asOrmWriteError("AuditLog", Promise.reject(raw({ ...DEADLOCK, originalCode: "40001" }))));
    expect(serial.code).toBe("P2034");
  });

  it("anything else unchanged: another raw failure, another Prisma code, a plain error", async () => {
    const other = raw({ originalCode: "22P02", originalMessage: "invalid input syntax for type uuid", kind: "postgres" });
    expect(await caught(asOrmWriteError("WorkItem", Promise.reject(other)))).toBe(other);
    const p2025 = new Prisma.PrismaClientKnownRequestError("x", { code: "P2025", clientVersion: Prisma.prismaVersion.client });
    expect(await caught(asOrmWriteError("WorkItem", Promise.reject(p2025)))).toBe(p2025);
    const plain = new Error("plain");
    expect(await caught(asOrmWriteError("WorkItem", Promise.reject(plain)))).toBe(plain);
    const noMeta = new Prisma.PrismaClientKnownRequestError("x", { code: "P2010", clientVersion: Prisma.prismaVersion.client });
    expect(await caught(asOrmWriteError("WorkItem", Promise.reject(noMeta)))).toBe(noMeta);
  });
});

describe("isWriteConflict: a deadlock or serialization failure, from the ORM or a raw statement", () => {
  const known = (code: string, meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError("x", { code, clientVersion: Prisma.prismaVersion.client, meta });

  it("true: P2034, and a raw P2010 deadlock or serialization failure (Prisma 7's real meta)", () => {
    expect(isWriteConflict(known("P2034"))).toBe(true);
    expect(isWriteConflict(raw(DEADLOCK))).toBe(true);
    expect(isWriteConflict(raw({ ...DEADLOCK, originalCode: "40001" }))).toBe(true);
  });

  it("false: any other raw failure, P2010 with no meta or the old fake meta.code, other codes, non-Prisma values", () => {
    expect(isWriteConflict(raw(FK_STATUS))).toBe(false);
    expect(isWriteConflict(raw(UNIQUE))).toBe(false);
    expect(isWriteConflict(known("P2010"))).toBe(false);
    expect(isWriteConflict(known("P2010", { code: "40P01" }))).toBe(false);
    expect(isWriteConflict(known("P2025"))).toBe(false);
    expect(isWriteConflict(new Error("P2034"))).toBe(false);
    expect(isWriteConflict({ code: "P2034" })).toBe(false);
    expect(isWriteConflict(null)).toBe(false);
  });

  it("handleApiError answers an unwrapped raw deadlock with 409 conflict", async () => {
    const res = handleApiError(raw(DEADLOCK));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("conflict");
  });
});
