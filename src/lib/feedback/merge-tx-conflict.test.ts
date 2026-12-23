// @vitest-environment node
//
// isTxConflict: the feedback merge answers "busy" (not a 500) when Postgres
// gave up on its transaction, whether the deadlock came from an ORM write
// (P2034) or a raw statement (P2010 with Prisma 7's real meta; USMCPO-99).
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { isTxConflict } from "./merge.server";

const rawDeadlock = new Prisma.PrismaClientKnownRequestError("Raw query failed.", {
  code: "P2010",
  clientVersion: Prisma.prismaVersion.client,
  meta: {
    driverAdapterError: {
      name: "DriverAdapterError",
      cause: { originalCode: "40P01", originalMessage: "deadlock detected", kind: "TransactionWriteConflict" },
    },
  },
});

describe("isTxConflict", () => {
  it("a raw deadlock is a conflict", () => {
    expect(isTxConflict(rawDeadlock)).toBe(true);
  });

  it("P2034, as a Prisma error or a plain object, is still a conflict", () => {
    expect(isTxConflict(new Prisma.PrismaClientKnownRequestError("x", { code: "P2034", clientVersion: Prisma.prismaVersion.client }))).toBe(true);
    expect(isTxConflict({ code: "P2034" })).toBe(true);
  });

  it("anything else is not", () => {
    expect(isTxConflict(new Prisma.PrismaClientKnownRequestError("x", { code: "P2010", clientVersion: Prisma.prismaVersion.client }))).toBe(false);
    expect(isTxConflict(new Error("boom"))).toBe(false);
    expect(isTxConflict(null)).toBe(false);
  });
});
