// @vitest-environment node
//
// The many-row work-item writer against the one-row Prisma writer: the same
// data makes the same row, column for column (values, defaults and NULLs), and
// a refused write gets the same HTTP answer as before (USMCPO-86).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { handleApiError } from "@/lib/api-helpers";
import { createWorkItemRow, createWorkItemRows } from "./write.server";
import type { WriteMeta } from "./events.server";
import { makeBatchWorld, type BatchWorld } from "./batch/__tests__/world";

let w: BatchWorld;
let status = "";
let parentId = "";
let ticket = 1000;

const META: WriteMeta = { actorId: null, source: "IMPORT" };

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "raw" });
  status = (await prisma.workflowStatus.findFirstOrThrow({ where: { projectId: w.projectId }, select: { key: true } })).key;
  [parentId] = await createWorkItemRows(prisma, [base({ title: "Parent" })], META);
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

/** A row with every field the batch writes; `over` replaces any of them. */
function base(over: Record<string, unknown> = {}) {
  return {
    orgId: w.orgId,
    projectId: w.projectId,
    workItemTypeId: w.types.story,
    title: "Plain",
    description: "",
    columnKey: status,
    priority: "MEDIUM" as const,
    ticketNumber: ++ticket,
    sortOrder: 0,
    createdById: w.owner,
    ...over,
  };
}

/** Every nullable field set, a non-ASCII title with quotes, a backslash and SQL-looking text. */
const full = () =>
  base({
    title: "Ünïcödé “quoted” 'single' \\ $1; DROP TABLE x; 日本",
    description: "Line one\nLine two ✓",
    priority: "HIGH" as const,
    assigneeId: w.people[0],
    parentId,
    intervalId: w.sprintId,
    teamId: w.teamId,
    storyPoints: 5,
    originalEstimate: 7200,
    startDate: new Date("2027-01-05T00:00:00.000Z"),
    dueDate: new Date("2027-07-20T00:00:00.000Z"),
    columnEnteredAt: new Date("2026-12-22T10:11:12.345Z"),
    sortOrder: 7,
  });

/** Every nullable field null. */
const empty = () =>
  base({
    assigneeId: null, parentId: null, intervalId: null, teamId: null, storyPoints: null, originalEstimate: null,
    startDate: null, dueDate: null, columnEnteredAt: null,
  });

/** The whole row as the database holds it, minus what differs by design between two creates. */
async function stored(id: string) {
  const [r] = await prisma.$queryRaw<{ j: Record<string, unknown> }[]>`
    SELECT to_jsonb(w) - 'id' - 'ticket_number' - 'created_at' - 'updated_at' AS j FROM work_items w WHERE w.id = ${id}::uuid`;
  return r.j;
}

/** The same data through the one-row Prisma writer. */
async function viaPrisma(data: ReturnType<typeof base>) {
  const row = await createWorkItemRow(prisma, { data: { ...data, ticketNumber: ++ticket } as Prisma.WorkItemUncheckedCreateInput }, META);
  return row.id;
}

describe("createWorkItemRows writes what createWorkItemRow writes", () => {
  it("every column equal (39 of 43: all but id, ticket number and the two times), all nullable fields set or null", async () => {
    const columns = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'work_items'`;
    expect(Number(columns[0].n)).toBe(43);
    for (const make of [full, empty]) {
      const data = make();
      const [id] = await createWorkItemRows(prisma, [data], META);
      const twin = await viaPrisma(data);
      const [a, b] = [await stored(id), await stored(twin)];
      expect(Object.keys(a)).toHaveLength(39);
      expect(a).toEqual(b);
    }
    // The values themselves, not only their equality.
    const [id] = await createWorkItemRows(prisma, [full()], META);
    expect(await stored(id)).toMatchObject({
      title: "Ünïcödé “quoted” 'single' \\ $1; DROP TABLE x; 日本",
      tags: [], custom_fields: {}, work_category: "BUSINESS", priority: "HIGH",
      start_date: "2027-01-05T00:00:00", due_date: "2027-07-20T00:00:00", column_entered_at: "2026-12-22T10:11:12.345",
      archived_at: null, embedding: null, remaining_estimate: null,
    });
  });

  it("two rows with a column NULL in every row (parent, start date) store NULL, and match the Prisma path", async () => {
    const rows = [
      base({ title: "A", parentId: null, startDate: null, dueDate: new Date("2027-02-01T00:00:00.000Z") }),
      base({ title: "B", parentId: null, startDate: null, storyPoints: 3 }),
    ];
    const ids = await createWorkItemRows(prisma, rows, META);
    expect(ids).toHaveLength(2);
    for (const [i, id] of ids.entries()) {
      const a = await stored(id);
      expect(a.parent_id).toBeNull();
      expect(a.start_date).toBeNull();
      expect(a).toEqual(await stored(await viaPrisma(rows[i])));
    }
  });
});

/** The HTTP answer a route gives for the error. */
async function answer(p: Promise<unknown>) {
  let error: unknown;
  try {
    await p;
  } catch (e) {
    error = e;
  }
  expect(error).toBeDefined();
  const res = handleApiError(error);
  return { error: error as Prisma.PrismaClientKnownRequestError, status: res.status, body: await res.json() };
}

describe("createWorkItemRows: a refused write gets today's answer", () => {
  it("a status the project lacks: P2003, 400 with the status message", async () => {
    const r = await answer(createWorkItemRows(prisma, [base({ columnKey: "no-such-status" })], META));
    expect(r.error.code).toBe("P2003");
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "That status doesn't exist in this project." });
  });

  it("a parent that does not exist: P2003, 400 'no longer exists'", async () => {
    const r = await answer(createWorkItemRows(prisma, [base({ parentId: randomUUID() })], META));
    expect(r.error.code).toBe("P2003");
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("This refers to something that no longer exists.");
  });

  it("a ticket number already taken: P2002, 409", async () => {
    const taken = base();
    await createWorkItemRows(prisma, [taken], META);
    const r = await answer(createWorkItemRows(prisma, [base({ ticketNumber: taken.ticketNumber })], META));
    expect(r.error.code).toBe("P2002");
    expect(r.status).toBe(409);
  });

  it("a real deadlock between two writes: the loser gets P2034 (which the commit retries), the other commits", async () => {
    // Each side locks its own item, waits for the other, then writes a child
    // of the other's item: the foreign-key check needs a share lock on it.
    const [x, y] = await createWorkItemRows(prisma, [base({ title: "X" }), base({ title: "Y" })], META);
    let arrived = 0;
    let open!: () => void;
    const barrier = new Promise<void>((r) => (open = r));
    const arrive = () => {
      if (++arrived === 2) open();
      return barrier;
    };
    const side = (mine: string, theirs: string) =>
      prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM work_items WHERE id = ${mine}::uuid FOR UPDATE`;
          await arrive();
          return createWorkItemRows(tx, [base({ title: `child of ${theirs}`, parentId: theirs })], META);
        },
        { timeout: 10_000, maxWait: 10_000 },
      );
    const settled = await Promise.allSettled([side(x, y), side(y, x)]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const lost = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((lost.reason as Prisma.PrismaClientKnownRequestError).code).toBe("P2034");
    expect(handleApiError(lost.reason).status).toBe(409);
  }, 15_000);
});

describe("createWorkItemRows takes only the fields it writes", () => {
  it("a row with any other key (even one set to undefined) is refused, and nothing is written", async () => {
    for (const extra of [{ archivedAt: new Date() }, { customFields: { a: 1 } }, { archivedAt: undefined }, { constructor: "x" }]) {
      const data = { ...base(), ...extra };
      const rows: Parameters<typeof createWorkItemRows>[1] = [data];
      await expect(createWorkItemRows(prisma, rows, META)).rejects.toThrow(/createWorkItemRows/);
      expect(await prisma.workItem.count({ where: { projectId: w.projectId, ticketNumber: data.ticketNumber } })).toBe(0);
    }
  });
});
