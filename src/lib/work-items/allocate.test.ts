import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  allocateTicketNumber,
  allocateTicketNumbers,
  allocateSortOrder,
} from "./allocate";

/**
 * `(org_id, project_id, ticket_number)` is UNIQUE and the number is chosen by
 * reading the current maximum and adding one — a read-modify-write that a
 * transaction alone does not make safe. Measured on a scratch database before
 * the lock existed, eight concurrent creates in one project produced two rows
 * and six `P2002` failures.
 *
 * These tests pin the property that fixes it: allocation takes a project-scoped
 * advisory lock BEFORE it reads the maximum. They are deliberately behavioural
 * rather than a real concurrency race — a genuinely concurrent test against the
 * shared suite database would be exactly the kind of timing-dependent spec that
 * produced this bug's symptom in the first place. The 8-way race was run once,
 * by hand, against both the broken and fixed versions; what lives here is the
 * guard that stops the lock being quietly removed.
 */

const SOURCE = readFileSync(join(process.cwd(), "src/lib/work-items/allocate.ts"), "utf8");

/** A transaction client that records the order of what it was asked to do. */
function mockTx(maxTicket: number | null = null, maxSort: number | null = null, settings: unknown = {}) {
  const calls: string[] = [];
  const findFirst = vi.fn(async () => {
    calls.push("marker:project");
    return { settings };
  });
  const executeRaw = vi.fn(async (strings: TemplateStringsArray, ...params: unknown[]) => {
    calls.push(`lock:${strings.join("?").trim()}|${params.join(",")}`);
    return 1;
  });
  const aggregate = vi.fn(async ({ _max }: { _max: Record<string, boolean> }) => {
    calls.push(_max.ticketNumber ? "read:ticket" : "read:sort");
    return { _max: { ticketNumber: maxTicket, sortOrder: maxSort } };
  });
  return {
    calls,
    executeRaw,
    aggregate,
    findFirst,
    tx: { $executeRaw: executeRaw, workItem: { aggregate }, project: { findFirst } } as never,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("allocateTicketNumber locks before it reads", () => {
  it("takes an advisory transaction lock", async () => {
    const m = mockTx(4);
    await allocateTicketNumber(m.tx, { orgId: "o1", projectId: "p1" });
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    expect(m.calls[0]).toContain("pg_advisory_xact_lock");
  });

  it("locks BEFORE reading the maximum — the ordering is the whole point", async () => {
    // A lock taken after the read protects nothing: the stale maximum has
    // already been captured by the time anyone else is excluded.
    const m = mockTx(4);
    await allocateTicketNumber(m.tx, { orgId: "o1", projectId: "p1" });
    expect(m.calls.map((c) => c.split(":")[0])).toEqual(["lock", "marker", "read"]);
  });

  it("hashes the project id as a uuid, so any letter case takes the same lock", async () => {
    const m = mockTx(1);
    await allocateTicketNumber(m.tx, { orgId: "o1", projectId: "p1" });
    expect(m.executeRaw.mock.calls[0][0].join("?")).toContain("hashtext((?::uuid)::text)");
  });
});

describe("a moved project takes no new tickets", () => {
  const moved = { movedTo: { projectId: "1e5fd279-0000-4000-8000-000000000001", offset: 100, maxNumber: 50 } };

  it("reads the marker after the lock and before the maximum, and refuses with 409 project_moved", async () => {
    // The move script writes the marker while holding the same lock. Read
    // before the lock, the marker could be missed by a create that then waits
    // and numbers a ticket into the moved project.
    const m = mockTx(4, null, moved);
    await expect(allocateTicketNumber(m.tx, { orgId: "o1", projectId: "p1" })).rejects.toMatchObject({
      status: 409,
      code: "project_moved",
    });
    expect(m.calls.map((c) => c.split(":")[0])).toEqual(["lock", "marker"]);
  });

  it("refuses the bulk allocation too", async () => {
    await expect(allocateTicketNumbers(mockTx(4, null, moved).tx, { orgId: "o1", projectId: "p1" }, 3)).rejects.toMatchObject({
      code: "project_moved",
    });
  });

  it("a null or malformed marker counts as none", async () => {
    for (const settings of [{ movedTo: null }, { movedTo: { projectId: "x", offset: 1, maxNumber: 1 } }, null]) {
      await expect(allocateTicketNumber(mockTx(4, null, settings).tx, { orgId: "o1", projectId: "p1" })).resolves.toBe(5);
    }
  });

  it("keys the lock on the project, so two projects never block each other", async () => {
    const a = mockTx(1);
    const b = mockTx(1);
    await allocateTicketNumber(a.tx, { orgId: "o1", projectId: "p1" });
    await allocateTicketNumber(b.tx, { orgId: "o1", projectId: "p2" });
    expect(a.executeRaw.mock.calls[0].slice(1)).toContainEqual("p1");
    expect(b.executeRaw.mock.calls[0].slice(1)).toContainEqual("p2");
  });

  it("uses an XACT lock, which releases itself when the transaction ends", async () => {
    // `pg_advisory_lock` (session-scoped) would have to be released by hand and
    // would strand the project for the life of the pooled connection if a
    // caller threw between acquiring and releasing.
    const m = mockTx(1);
    await allocateTicketNumber(m.tx, { orgId: "o1", projectId: "p1" });
    const sql = m.executeRaw.mock.calls[0][0].join("");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).not.toMatch(/pg_advisory_lock\b/);
  });
});

describe("the numbers it returns", () => {
  it("is max + 1", async () => {
    await expect(allocateTicketNumber(mockTx(7).tx, { orgId: "o1", projectId: "p1" }))
      .resolves.toBe(8);
  });

  it("starts an empty project at 1, not 0", async () => {
    await expect(allocateTicketNumber(mockTx(null).tx, { orgId: "o1", projectId: "p1" }))
      .resolves.toBe(1);
  });
});

describe("allocateTicketNumbers, for the bulk callers", () => {
  it("returns the first number of the block", async () => {
    await expect(allocateTicketNumbers(mockTx(3).tx, { orgId: "o1", projectId: "p1" }, 5))
      .resolves.toBe(4);
  });

  it("locks exactly once for the whole block", async () => {
    // The lock is held to end-of-transaction, so one acquisition covers every
    // item the caller goes on to create.
    const m = mockTx(3);
    await allocateTicketNumbers(m.tx, { orgId: "o1", projectId: "p1" }, 10);
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
  });

  it("rejects a count below 1 rather than silently reserving nothing", async () => {
    await expect(allocateTicketNumbers(mockTx(3).tx, { orgId: "o1", projectId: "p1" }, 0))
      .rejects.toThrow(/count must be >= 1/);
  });
});

describe("allocateSortOrder is deliberately NOT locked", () => {
  it("takes no lock", async () => {
    // sortOrder carries no unique constraint: a collision is two items sharing
    // a position, which the list's tie-break resolves. Locking every create in
    // a column to prevent a cosmetic wobble is the wrong trade — this test
    // exists so the asymmetry reads as a decision rather than an oversight.
    const m = mockTx(null, 2);
    await allocateSortOrder(m.tx, { orgId: "o1", projectId: "p1", columnKey: "todo" });
    expect(m.executeRaw).not.toHaveBeenCalled();
  });

  it("appends to the bottom, and starts an empty column at 0", async () => {
    const where = { orgId: "o1", projectId: "p1", columnKey: "todo" };
    await expect(allocateSortOrder(mockTx(null, 2).tx, where)).resolves.toBe(3);
    await expect(allocateSortOrder(mockTx(null, null).tx, where)).resolves.toBe(0);
  });
});

// Every creation path going through the allocator is checked per function, from
// the source, in src/lib/projects/__tests__/moved-guards.test.ts. (It replaced
// a hand-kept list of callers here, which a new path could miss.)

describe("the lock is present in the source", () => {
  it("allocate.ts calls pg_advisory_xact_lock", () => {
    expect(SOURCE).toContain("pg_advisory_xact_lock");
  });

  it("uses $executeRaw, not $queryRaw — the function returns void", () => {
    // $queryRaw tries to deserialize the result column and throws on `void`.
    // The failure mode is vicious: the lock IS taken, then the statement
    // errors, so every create fails and a collision count reads as zero.
    //
    // Comments are stripped first, because the prose in allocate.ts explains
    // this very trap by NAME — an assertion that reads the file whole is
    // defeated by its own documentation.
    const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).toContain("$executeRaw");
    expect(code).not.toContain("$queryRaw");
  });

  it("stripping comments does not also strip the code under test", () => {
    // Positive control for the strip: if the regexes ate the whole file, the
    // assertion above would pass vacuously on an empty string.
    const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).toContain("pg_advisory_xact_lock");
    expect(code).toContain("export async function allocateTicketNumber");
  });
});
