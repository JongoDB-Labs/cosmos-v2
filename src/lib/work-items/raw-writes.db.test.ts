// @vitest-environment node
//
// The one-statement writers a batch commit uses under the ticket lock
// (USMCPO-86), against a real database: the event writer matches the
// per-row one, the tag mirror only touches new untagged items, every time is
// the writer's own moment in UTC whatever the session's time zone, and every
// foreign-key failure carries the code the ORM gave before.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { logAuditMany } from "@/lib/audit";
import { handleApiError } from "@/lib/api-helpers";
import { createWorkItemRows, rebuildTagMirror, setTagMirrorOfNewItems } from "./write.server";
import { RECORDED_BY_CALLER, recordEvents, recordEventsInOneStatement, type DomainEventInput, type WriteMeta } from "./events.server";
import { insertAssigneeRows, insertCreatedActivities } from "./batch/rows.server";
import { makeBatchWorld, type BatchWorld } from "./batch/__tests__/world";
import { addLabelsToNewItems, resolveLabels, setLabelsForMany } from "./labels";

let w: BatchWorld;
let status = "";
let ticket = 5000;

const META: WriteMeta = { actorId: null, source: "IMPORT" };

beforeAll(async () => {
  w = await makeBatchWorld({ people: 2, tag: "rw" });
  status = (await prisma.workflowStatus.findFirstOrThrow({ where: { projectId: w.projectId }, select: { key: true } })).key;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

const row = (over: Record<string, unknown> = {}) => ({
  orgId: w.orgId, projectId: w.projectId, workItemTypeId: w.types.epic, title: "Item", description: "", columnKey: status,
  priority: "MEDIUM" as const, ticketNumber: ++ticket, sortOrder: 0, createdById: w.owner, ...over,
});

const newItems = (n: number) => createWorkItemRows(prisma, Array.from({ length: n }, () => row()), META);

/** The org's events written after `afterId`, in id order. */
async function eventsAfter(afterId: bigint) {
  return prisma.domainEvent.findMany({ where: { orgId: w.orgId, id: { gt: afterId } }, orderBy: { id: "asc" } });
}
const lastEventId = async () => (await prisma.domainEvent.aggregate({ _max: { id: true } }))._max.id ?? BigInt(0);

describe("recordEventsInOneStatement writes what recordEvents writes", () => {
  const events = (subjects: string[]): DomainEventInput[] => [
    { orgId: w.orgId, projectId: w.projectId, type: "work_item.created", subjectId: subjects[0], payload: { ticketNumber: 1, parentId: null } },
    { orgId: w.orgId, projectId: null, type: "work_item.updated", subjectId: subjects[1], payload: { changes: { tags: { from: null, to: null } } } },
    { orgId: w.orgId, projectId: w.projectId, type: "work_item.transitioned", subjectId: subjects[2], payload: { from: "a", to: "b", note: "Ünï “q” \\ $1" } },
  ];
  const metas: [string, WriteMeta][] = [
    ["full meta", { actorId: randomUUID(), source: "AUTOMATION", correlationId: randomUUID(), depth: 2, causedByRuleId: randomUUID() }],
    ["no correlation", { actorId: randomUUID(), source: "IMPORT" }],
    ["empty correlation", { actorId: randomUUID(), source: "IMPORT", correlationId: "" }],
    ["no actor, system", { actorId: null, source: "SYSTEM" }],
  ];
  for (const [label, meta] of metas) {
    it(label, async () => {
      const subjects = [randomUUID(), randomUUID(), randomUUID()];
      const start = await lastEventId();
      await prisma.$transaction((tx) => recordEventsInOneStatement(tx, meta, events(subjects)));
      const mid = await lastEventId();
      await prisma.$transaction((tx) => recordEvents(tx, meta, events(subjects)));
      const [one, many] = [(await eventsAfter(start)).filter((e) => e.id <= mid), (await eventsAfter(mid))];
      expect(one).toHaveLength(3);
      expect(many).toHaveLength(3);
      expect(one.map((e) => e.subjectId)).toEqual(subjects);
      expect(one[0].id < one[1].id && one[1].id < one[2].id).toBe(true);
      const keep = (e: (typeof one)[number]) => ({ ...e, id: 0, createdAt: 0, correlationId: meta.correlationId ? e.correlationId : 0 });
      expect(one.map(keep)).toEqual(many.map(keep));
      if (!meta.correlationId) {
        // Unset: each row its own fresh uuid, as the column default gives.
        expect(new Set(one.map((e) => e.correlationId)).size).toBe(3);
        expect(one.every((e) => /^[0-9a-f-]{36}$/.test(e.correlationId))).toBe(true);
      } else {
        expect(one.every((e) => e.correlationId === meta.correlationId)).toBe(true);
      }
    });
  }

  it("no events: no statement", async () => {
    const start = await lastEventId();
    await recordEventsInOneStatement(prisma, META, []);
    expect(await eventsAfter(start)).toEqual([]);
  });
});

/** A label of the org, and its join row on the item. */
async function label(itemId: string, name: string) {
  const l =
    (await prisma.label.findFirst({ where: { orgId: w.orgId, name } })) ?? (await prisma.label.create({ data: { orgId: w.orgId, name } }));
  await prisma.workItemLabel.create({ data: { orgId: w.orgId, workItemId: itemId, labelId: l.id } });
}

const tagsOf = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id } })).tags;

describe("setTagMirrorOfNewItems", () => {
  it("refuses an item that already has tags, and changes nothing (on the root client)", async () => {
    const [fresh, tagged] = await newItems(2);
    await label(tagged, "Old");
    await rebuildTagMirror(prisma, [tagged], META);
    await label(fresh, "New");
    const before = await prisma.workItem.findMany({ where: { id: { in: [fresh, tagged] } }, orderBy: { id: "asc" } });
    const start = await lastEventId();
    await expect(setTagMirrorOfNewItems(prisma, [fresh, tagged], META)).rejects.toThrow(
      "setTagMirrorOfNewItems: only for items just created, with no tags yet",
    );
    // The fresh item's join row exists, so its tags would have changed had the update committed.
    expect(await prisma.workItem.findMany({ where: { id: { in: [fresh, tagged] } }, orderBy: { id: "asc" } })).toEqual(before);
    expect(await tagsOf(fresh)).toEqual([]);
    expect(await eventsAfter(start)).toEqual([]);
  });

  it("on new items: tags in name order; a tags event only for items whose labels matched, in the order given; updated_at untouched", async () => {
    const [a, none, b] = await newItems(3);
    await label(b, "beta");
    await label(b, "Alpha");
    await label(a, "Gamma");
    const updatedBefore = await prisma.workItem.findMany({ where: { id: { in: [a, none, b] } }, select: { id: true, updatedAt: true }, orderBy: { id: "asc" } });
    const start = await lastEventId();
    await setTagMirrorOfNewItems(prisma, [b, none, a], { actorId: w.owner, source: "IMPORT", correlationId: randomUUID() });
    expect(await tagsOf(b)).toEqual(["Alpha", "beta"]);
    expect(await tagsOf(a)).toEqual(["Gamma"]);
    expect(await tagsOf(none)).toEqual([]);
    const events = await eventsAfter(start);
    expect(events.map((e) => [e.type, e.subjectId, e.orgId, e.projectId, e.payload])).toEqual([
      ["work_item.updated", b, w.orgId, w.projectId, { changes: { tags: { from: null, to: null } } }],
      ["work_item.updated", a, w.orgId, w.projectId, { changes: { tags: { from: null, to: null } } }],
    ]);
    expect(events.every((e) => e.actorId === w.owner && e.source === "IMPORT")).toBe(true);
    expect(await prisma.workItem.findMany({ where: { id: { in: [a, none, b] } }, select: { id: true, updatedAt: true }, orderBy: { id: "asc" } })).toEqual(updatedBefore);
  });

  it("recorded by the caller: the mirror, no events", async () => {
    const [a] = await newItems(1);
    await label(a, "Delta");
    const start = await lastEventId();
    await setTagMirrorOfNewItems(prisma, [a], RECORDED_BY_CALLER);
    expect(await tagsOf(a)).toEqual(["Delta"]);
    expect(await eventsAfter(start)).toEqual([]);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("times: the writer's own moment, stored in UTC whatever the session time zone", () => {
  it("every writer, twice, in a transaction set to America/New_York", async () => {
    const JAN = new Date("2027-01-15T13:14:15.678Z");
    const JUL = new Date("2027-07-15T13:14:15.678Z");
    const windows: Record<string, { before: number; after: number; ids: string[] }[]> = {
      items: [], events: [], assignees: [], activities: [], audit: [],
    };
    const timed = async (kind: string, fn: () => Promise<string[]>) => {
      const before = Date.now();
      const ids = await fn();
      windows[kind].push({ before, after: Date.now(), ids });
      await sleep(5);
    };
    const subjects: string[][] = [];
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL TIME ZONE 'America/New_York'`;
        for (let i = 0; i < 2; i++) {
          await timed("items", () =>
            createWorkItemRows(tx, [row({ columnEnteredAt: JAN, startDate: JAN, dueDate: JUL }), row({ columnEnteredAt: JUL, startDate: JUL, dueDate: JAN })], META),
          );
          const items = windows.items[i].ids;
          subjects.push(items);
          await timed("events", async () => {
            const start = await tx.domainEvent.aggregate({ _max: { id: true } });
            await recordEventsInOneStatement(tx, META, items.map((subjectId) => ({ orgId: w.orgId, projectId: w.projectId, type: "work_item.created" as const, subjectId, payload: {} })));
            const rows = await tx.domainEvent.findMany({ where: { id: { gt: start._max.id ?? BigInt(0) }, orgId: w.orgId }, select: { id: true } });
            return rows.map((r) => String(r.id));
          });
          await timed("assignees", async () => {
            await insertAssigneeRows(tx, [{ workItemId: items[0], userId: w.people[0], sortOrder: 0 }, { workItemId: items[1], userId: w.people[1], sortOrder: 0 }]);
            return (await tx.workItemAssignee.findMany({ where: { workItemId: { in: items } }, select: { id: true } })).map((r) => r.id);
          });
          await timed("activities", async () => {
            await insertCreatedActivities(tx, w.orgId, w.owner, items);
            return (await tx.activity.findMany({ where: { workItemId: { in: items } }, select: { id: true } })).map((r) => r.id);
          });
          await timed("audit", async () => {
            const action = `tz.${randomUUID()}`;
            await logAuditMany(items.map((entityId) => ({ orgId: w.orgId, action, entity: "work_item", entityId })), tx);
            return (await tx.auditLog.findMany({ where: { action }, select: { id: true } })).map((r) => r.id);
          });
        }
      },
      { timeout: 20_000 },
    );

    const createdAt: Record<string, (ids: string[]) => Promise<Date[]>> = {
      items: async (ids) => (await prisma.workItem.findMany({ where: { id: { in: ids } } })).flatMap((r) => [r.createdAt, r.updatedAt]),
      events: async (ids) => (await prisma.domainEvent.findMany({ where: { id: { in: ids.map(BigInt) } } })).map((r) => r.createdAt),
      assignees: async (ids) => (await prisma.workItemAssignee.findMany({ where: { id: { in: ids } } })).map((r) => r.createdAt),
      activities: async (ids) => (await prisma.activity.findMany({ where: { id: { in: ids } } })).map((r) => r.createdAt),
      audit: async (ids) => (await prisma.auditLog.findMany({ where: { id: { in: ids } } })).map((r) => r.createdAt),
    };
    for (const [kind, calls] of Object.entries(windows)) {
      expect(calls, kind).toHaveLength(2);
      const firsts: number[] = [];
      for (const { before, after, ids } of calls) {
        expect(ids.length, kind).toBe(2);
        const times = (await createdAt[kind](ids)).map((d) => d.getTime());
        expect(new Set(times).size, `${kind}: one time per statement`).toBe(1);
        expect(times[0], `${kind}: within the call`).toBeGreaterThanOrEqual(before);
        expect(times[0], `${kind}: within the call`).toBeLessThanOrEqual(after);
        firsts.push(times[0]);
      }
      expect(firsts[1], `${kind}: the second call has its own, later time`).toBeGreaterThan(firsts[0]);
    }

    const items = await prisma.workItem.findMany({ where: { id: { in: subjects.flat() } } });
    for (const i of items) {
      const jan = i.columnEnteredAt!.getTime() === JAN.getTime();
      expect([i.columnEnteredAt, i.startDate, i.dueDate]).toEqual(jan ? [JAN, JAN, JUL] : [JUL, JUL, JAN]);
    }
  });

  it("the tag mirror keeps updated_at and stores tags in name order, in a New York session", async () => {
    const [a] = await newItems(1);
    await label(a, "zulu");
    await label(a, "Echo");
    const before = await prisma.workItem.findUniqueOrThrow({ where: { id: a } });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/New_York'`;
      await setTagMirrorOfNewItems(tx, [a], META);
    });
    const after = await prisma.workItem.findUniqueOrThrow({ where: { id: a } });
    expect(after.tags).toEqual(["Echo", "zulu"]);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.createdAt).toEqual(before.createdAt);
  });
});

/** The failure of a write, with the HTTP answer a route gives for it. */
async function failure(p: Promise<unknown>) {
  let error: unknown;
  try {
    await p;
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  return { code: (error as Prisma.PrismaClientKnownRequestError).code, status: handleApiError(error).status };
}

describe("each raw writer's foreign-key failure is the ORM's P2003 (a 400), never a raw P2010", () => {
  const nobody = () => randomUUID();

  it("createWorkItemRows, an unknown org", async () => {
    expect(await failure(createWorkItemRows(prisma, [row({ orgId: nobody() })], META))).toEqual({ code: "P2003", status: 400 });
  });
  it("recordEventsInOneStatement, an unknown org", async () => {
    const e = { orgId: nobody(), projectId: null, type: "work_item.created" as const, subjectId: randomUUID(), payload: {} };
    expect(await failure(recordEventsInOneStatement(prisma, META, [e]))).toEqual({ code: "P2003", status: 400 });
  });
  it("insertCreatedActivities, an unknown org", async () => {
    const [a] = await newItems(1);
    expect(await failure(insertCreatedActivities(prisma, nobody(), w.owner, [a]))).toEqual({ code: "P2003", status: 400 });
  });
  it("insertAssigneeRows, an unknown user", async () => {
    const [a] = await newItems(1);
    expect(await failure(insertAssigneeRows(prisma, [{ workItemId: a, userId: nobody(), sortOrder: 0 }]))).toEqual({ code: "P2003", status: 400 });
  });
  it("resolveLabels, an unknown org", async () => {
    expect(await failure(resolveLabels(prisma, nobody(), [`fk-${randomUUID()}`]))).toEqual({ code: "P2003", status: 400 });
  });
  it("addLabelsToNewItems, a tag that exists and an unknown item", async () => {
    const tag = `fk-${randomUUID()}`;
    await resolveLabels(prisma, w.orgId, [tag]);
    expect(await failure(addLabelsToNewItems(prisma, w.orgId, [{ workItemId: nobody(), names: [tag] }], META))).toEqual({ code: "P2003", status: 400 });
  });
  it("setLabelsForMany, a tag and an unknown item", async () => {
    expect(await failure(setLabelsForMany(prisma, w.orgId, [nobody()], [`fk-${randomUUID()}`], META))).toEqual({ code: "P2003", status: 400 });
  });
});

describe("resolveLabels in a real deadlock", () => {
  it("the loser gets P2034 (which the commit retries, and is a 409), the other commits", async () => {
    // Each side adds a new label, waits for the other, then adds the other's:
    // the unique check waits on the other's uncommitted row, both ways.
    const [a, b] = [`dl-a-${randomUUID()}`, `dl-b-${randomUUID()}`];
    let arrived = 0;
    let open!: () => void;
    const barrier = new Promise<void>((r) => (open = r));
    const arrive = () => {
      if (++arrived === 2) open();
      return barrier;
    };
    const side = (first: string, second: string) =>
      prisma.$transaction(
        async (tx) => {
          await resolveLabels(tx, w.orgId, [first]);
          await arrive();
          return resolveLabels(tx, w.orgId, [second]);
        },
        { timeout: 10_000, maxWait: 10_000 },
      );
    const settled = await Promise.allSettled([side(a, b), side(b, a)]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const lost = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((lost.reason as Prisma.PrismaClientKnownRequestError).code).toBe("P2034");
    expect(handleApiError(lost.reason).status).toBe(409);
  }, 15_000);
});

describe("logAuditMany's raw insert carries the ORM's error codes", () => {
  // audit_logs has no foreign keys to break, so this reads the source: its one
  // $executeRaw is the write handed to asOrmWriteError.
  it("its $executeRaw sits inside asOrmWriteError(", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../audit.ts", import.meta.url), "utf8");
    const body = source.slice(source.indexOf("export async function logAuditMany"), source.indexOf("export async function logAudit("));
    expect(body.match(/\$executeRaw/g)).toHaveLength(1);
    expect(body).toMatch(/asOrmWriteError\(\s*"AuditLog",\s*db\.\$executeRaw`/);
  });
});
