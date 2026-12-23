/**
 * Tests only: make a real lock cycle between a "holder" transaction and the
 * code under test, in a fixed order, so the code under test is the side
 * Postgres aborts (USMCPO-99).
 *
 * 1. The holder opens a transaction with `deadlock_timeout` 30 s, runs `hold`
 *    (takes a row the code under test will need), and signals "holding".
 * 2. Only then is the code under test started (`start`). The helper polls
 *    until a backend is blocked by the holder: the code under test now waits.
 * 3. The holder runs `then` (takes what the waiting side already holds). If
 *    that closes a cycle, the waiting side's own deadlock check (1 s default)
 *    runs long before the holder's (30 s), so Postgres aborts the waiting side.
 * 4. The holder commits or rolls back (`finish`).
 *
 * Every failure path (the holder fails to set up, the code under test ends
 * before it waits, the wait is never seen) aborts the holder and waits for
 * both sides, so nothing is left open.
 */
import { prisma } from "@/lib/db/client";
import type { Prisma } from "@prisma/client";

export type HolderEnd = "committed" | "rolledBack";

const ROLLBACK = "lock-cycle: the holder rolls back";

/** Poll until some backend is blocked by `pid`; false after `ms` or once `stopped()` is true. */
async function blockedBy(pid: number, ms: number, stopped: () => boolean): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !stopped()) {
    // The root client is autocommit: each poll is a fresh read.
    const rows = await prisma.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
    if (rows.length > 0) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}

export async function withLockCycle<T>(opts: {
  hold: (tx: Prisma.TransactionClient) => Promise<unknown>;
  then: (tx: Prisma.TransactionClient) => Promise<unknown>;
  finish: "commit" | "rollback";
  /** Started once the holder holds; gets the holder's end, to await (e.g. before a retry). */
  start: (holderEnd: Promise<HolderEnd>) => Promise<T>;
}): Promise<{ result: PromiseSettledResult<T>; holderEnd: HolderEnd }> {
  let holding!: (pid: number) => void;
  const held = new Promise<number>((r) => (holding = r));
  let go!: (g: "then" | "abort") => void;
  const gate = new Promise<"then" | "abort">((r) => (go = r));

  const holder: Promise<HolderEnd> = prisma
    .$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL deadlock_timeout = '30s'`;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await opts.hold(tx);
        holding(pid);
        if ((await gate) === "abort") throw new Error(ROLLBACK);
        await opts.then(tx);
        if (opts.finish === "rollback") throw new Error(ROLLBACK);
      },
      { timeout: 10_000, maxWait: 10_000 },
    )
    .then(
      (): HolderEnd => "committed",
      (e: unknown): HolderEnd => {
        if (e instanceof Error && e.message === ROLLBACK) return "rolledBack";
        throw e;
      },
    );

  // A setup error in the holder fails at once, not after a timeout.
  const endedEarly = holder.then(() => {
    throw new Error("lock-cycle: the holder ended before it held its row");
  });
  endedEarly.catch(() => undefined); // read only by the race below
  const pid = await Promise.race([held, endedEarly]);

  const started = opts.start(holder);
  let failure: unknown = null;
  let done = false;
  try {
    const finishedEarly = started.then(() => {
      throw new Error("lock-cycle: the code under test finished before it waited on the holder");
    });
    finishedEarly.catch(() => undefined); // read only by the race below
    const waiting = await Promise.race([blockedBy(pid, 5_000, () => done), finishedEarly]);
    if (!waiting) throw new Error("lock-cycle: the code under test never waited on the holder");
    go("then");
  } catch (e) {
    failure = e;
    go("abort");
  } finally {
    done = true;
  }
  const [result, end] = await Promise.allSettled([started, holder]);
  if (failure) throw failure;
  if (end.status === "rejected") throw end.reason;
  return { result, holderEnd: end.value };
}
