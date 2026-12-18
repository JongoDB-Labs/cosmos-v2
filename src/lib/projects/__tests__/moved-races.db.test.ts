// @vitest-environment node
//
// USMCPO-63: the move script and the app, at the same moment. The script holds
// the ticket lock (and the project row) while it writes the marker; a create,
// a delete or a list that overlaps it must see the marker, not slip past it.
// Plus the assistant: its create and both list tools give the fixed text.
// Real database; each race is forced with a second connection and pg_locks.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { ProblemError } from "@/lib/openapi/problem";
import { makeBatchWorld, type BatchWorld } from "@/lib/work-items/batch/__tests__/world";
import { PROJECT_MOVED_TEXT } from "@/lib/projects/moved";
import { refusalForModel } from "@/lib/ai/egress/refusal";
import { deferred, jsonRequest, makeProject, movedPair, setMarker, ticket, waitUntil, MOVED_TEXT } from "./moved-world";

vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));
const h = vi.hoisted(() => ({
  ctx: null as unknown,
  /** Runs once, where the assistant's create checks the sprint rule: after its early marker check. */
  afterEarlyCheck: null as null | (() => Promise<void>),
  /** Thrown once from the shared row writer, inside the create transaction. */
  writerThrows: null as null | Error,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/cache/queries", async (orig) => ({ ...(await orig<object>()), revalidateOrgProjects: vi.fn() }));
vi.mock("@/lib/work-items/interval-required.server", async (orig) => {
  const m = await orig<typeof import("@/lib/work-items/interval-required.server")>();
  return {
    ...m,
    intervalRequirementError: async (...a: Parameters<typeof m.intervalRequirementError>) => {
      const hook = h.afterEarlyCheck;
      h.afterEarlyCheck = null;
      if (hook) await hook();
      return m.intervalRequirementError(...a);
    },
  };
});
vi.mock("@/lib/work-items/write.server", async (orig) => {
  const m = await orig<typeof import("@/lib/work-items/write.server")>();
  return {
    ...m,
    createWorkItemRow: (async (...a: unknown[]) => {
      const e = h.writerThrows;
      h.writerThrows = null;
      if (e) throw e;
      return (m.createWorkItemRow as (...x: unknown[]) => unknown)(...a);
    }) as unknown as typeof m.createWorkItemRow,
  };
});

import { allocateTicketNumber } from "@/lib/work-items/allocate";
import { GET as listRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/work-items/route";
import { DELETE as deleteRoute } from "@/app/api/v1/orgs/[orgId]/projects/[projectId]/route";
import { createWorkItem, listWorkItems } from "@/lib/ai/executors/work-items";
import { executeTool } from "@/lib/ai/tool-executor";

let w: BatchWorld;
let owner: AuthContext;

beforeAll(async () => {
  w = await makeBatchWorld({ people: 1, tag: "mvr" });
  owner = (await loadMemberAuthContext(w.orgId, w.owner))!;
  h.ctx = owner;
}, 60_000);

afterAll(async () => {
  await w?.cleanup();
});

const p = (projectId: string) => ({ params: Promise.resolve({ orgId: w.orgId, projectId }) });
const tool = () => ({ orgId: w.orgId, userId: w.owner, auth: owner });
const markerJson = (projectId: string) => JSON.stringify({ movedTo: { projectId, offset: 100, maxNumber: 50 } });

/** The move script's transaction: ticket lock from the lower-case id, then the marker, held until `release`. */
function moveHoldingLock(oldId: string, newId: string) {
  const locked = deferred<number>();
  const release = deferred();
  const done = prisma.$transaction(
    async (tx) => {
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(8471::int, hashtext(${oldId.toLowerCase()}))`;
      await tx.$executeRaw`UPDATE projects SET settings = COALESCE(settings, '{}'::jsonb) || ${markerJson(newId)}::jsonb WHERE id = ${oldId}::uuid`;
      locked.resolve(pid);
      await release.promise;
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
  return { locked: locked.promise, release: release.resolve, done };
}

describe("race: create while the marker is written", () => {
  it.each([
    ["lower-case id", (id: string) => id],
    ["upper-case id", (id: string) => id.toUpperCase()],
  ])("a create that waited on the lock is refused after the commit (%s)", async (_l, spell) => {
    const oldP = await makeProject(w.orgId, "Acme old", "ACME");
    const newP = await makeProject(w.orgId, "New home", "NEW");
    const move = moveHoldingLock(oldP.id, newP.id);
    const pid = await move.locked;
    const create = prisma
      .$transaction((tx) => allocateTicketNumber(tx, { orgId: w.orgId, projectId: spell(oldP.id) }), { maxWait: 10_000, timeout: 30_000 })
      .then((n) => ({ n }), (e: unknown) => ({ e }));
    await waitUntil(Prisma.sql`SELECT count(*)::bigint AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 8471 AND ${pid}::int = ANY(pg_blocking_pids(pid))`);
    move.release();
    await move.done;
    const out = await create;
    expect(out).toHaveProperty("e");
    expect((out as { e: ProblemError }).e).toMatchObject({ status: 409, code: "project_moved" });
  });
});

describe("race: delete while the marker is written", () => {
  /** Statements of this test waiting behind `blocker` (another spec's waits don't count). */
  const rowLockWaiters = (blocker: number, like: string) =>
    Prisma.sql`SELECT count(*)::bigint AS n FROM pg_stat_activity
                WHERE ${blocker}::int = ANY(pg_blocking_pids(pid)) AND query ILIKE ${like}`;

  it("a delete that waits behind the marker write answers 409, and the project stays", async () => {
    const oldP = await makeProject(w.orgId, "Acme old", "ACME");
    const newP = await makeProject(w.orgId, "New home", "NEW");
    const move = moveHoldingLock(oldP.id, newP.id);
    const pid = await move.locked;
    const res = deleteRoute(jsonRequest("DELETE"), p(oldP.id));
    await waitUntil(rowLockWaiters(pid, "%FOR UPDATE%"));
    move.release();
    await move.done;
    expect((await res).status).toBe(409);
    expect(await prisma.project.count({ where: { id: oldP.id } })).toBe(1);
  });

  it("the other way round: the delete goes first, and the marker update changes 0 rows", async () => {
    const oldP = await makeProject(w.orgId, "Acme old", "ACME");
    const newP = await makeProject(w.orgId, "New home", "NEW");
    // Hold the row so both queue on it, the delete first.
    const held = deferred<number>();
    const release = deferred();
    const blocker = prisma.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`SELECT 1 FROM projects WHERE id = ${oldP.id}::uuid FOR UPDATE`;
        held.resolve(pid);
        await release.promise;
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
    const pid = await held.promise;
    const res = deleteRoute(jsonRequest("DELETE"), p(oldP.id));
    await waitUntil(rowLockWaiters(pid, "%FOR UPDATE%"));
    // `.then` starts it: a Prisma query runs only once it is awaited.
    const marker = prisma.$executeRaw`UPDATE projects SET settings = COALESCE(settings, '{}'::jsonb) || ${markerJson(newP.id)}::jsonb WHERE id = ${oldP.id}::uuid`.then((n) => n);
    // Queued behind the blocker or behind the delete, which holds the tuple lock first.
    await waitUntil(Prisma.sql`SELECT count(*)::bigint AS n FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0 AND query ILIKE '%UPDATE projects SET settings%'
        AND (${pid}::int = ANY(pg_blocking_pids(pid)) OR EXISTS (
          SELECT 1 FROM pg_stat_activity d WHERE d.pid = ANY(pg_blocking_pids(pg_stat_activity.pid)) AND ${pid}::int = ANY(pg_blocking_pids(d.pid))))`);
    release.resolve();
    await blocker;
    expect((await res).status).toBe(204);
    expect(await marker).toBe(0);
    expect(await prisma.project.count({ where: { id: oldP.id } })).toBe(0);
  });
});

describe("race: list while the move commits", () => {
  /** The move script's commit: tickets into the new project and the marker, together. */
  async function move(oldId: string, newId: string) {
    await prisma.$transaction([
      prisma.$executeRaw`UPDATE work_items SET project_id = ${newId}::uuid, ticket_number = ticket_number + 100 WHERE project_id = ${oldId}::uuid`,
      prisma.$executeRaw`UPDATE projects SET settings = COALESCE(settings, '{}'::jsonb) || ${markerJson(newId)}::jsonb WHERE id = ${oldId}::uuid`,
    ]);
  }

  /** Commit the move just before the next ticket query runs. */
  function moveBeforeNextTicketQuery(oldId: string, newId: string) {
    const orig = prisma.workItem.findMany.bind(prisma.workItem);
    const spy = vi.spyOn(prisma.workItem, "findMany").mockImplementationOnce((async (args: unknown) => {
      await move(oldId, newId);
      return orig(args as never);
    }) as never);
    return spy;
  }

  async function pair() {
    const oldP = await makeProject(w.orgId, "Acme old", "ACME");
    const newP = await makeProject(w.orgId, "New home", "NEW");
    await ticket(w.orgId, oldP.id, 1, w.types.epic, w.owner);
    return { oldP, newP };
  }

  it("the list route: 409, not an empty 200", async () => {
    const { oldP, newP } = await pair();
    const spy = moveBeforeNextTicketQuery(oldP.id, newP.id);
    try {
      h.ctx = owner;
      const res = await listRoute(jsonRequest("GET"), p(oldP.id));
      expect(res.status).toBe(409);
    } finally {
      spy.mockRestore();
    }
  });

  it("the assistant's list_work_items", async () => {
    const { oldP, newP } = await pair();
    const spy = moveBeforeNextTicketQuery(oldP.id, newP.id);
    try {
      expect(await listWorkItems({ projectId: oldP.id }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    } finally {
      spy.mockRestore();
    }
  });

  it("the assistant's query_work_items", async () => {
    const { oldP, newP } = await pair();
    const spy = moveBeforeNextTicketQuery(oldP.id, newP.id);
    try {
      expect(await executeTool("query_work_items", { projectId: oldP.id }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the assistant and a moved project", () => {
  it("the fixed text equals PROJECT_MOVED_TEXT", () => {
    expect(MOVED_TEXT).toBe(PROJECT_MOVED_TEXT);
  });

  it("create returns the text, also with a parent given", async () => {
    const { oldP, newP } = await movedPair(w.orgId);
    const parent = await ticket(w.orgId, newP.id, 101, w.types.epic, w.owner);
    expect(await createWorkItem({ projectId: oldP.id, title: "x", workItemTypeId: w.types.epic }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(
      await createWorkItem({ projectId: oldP.id, title: "x", workItemTypeId: w.types.feature, parentId: parent.id }, tool()),
    ).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(await prisma.workItem.count({ where: { projectId: oldP.id } })).toBe(0);
  });

  it("both list tools return the text, also for an unknown type or a foreign team", async () => {
    const { oldP } = await movedPair(w.orgId);
    const other = await makeProject(w.orgId, "Other", "ACME");
    const team = await prisma.team.create({ data: { orgId: w.orgId, projectId: other.id, name: "Elsewhere" } });
    expect(await listWorkItems({ projectId: oldP.id }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(await listWorkItems({ projectId: oldP.id, type: "no-such-type" }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(await listWorkItems({ projectId: oldP.id, teamId: team.id }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(await executeTool("query_work_items", { projectId: oldP.id }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(await executeTool("query_work_items", { projectId: oldP.id, teamId: team.id }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
  });

  it("a marker set after the early check still gives the text", async () => {
    const oldP = await makeProject(w.orgId, "Acme old", "ACME");
    const newP = await makeProject(w.orgId, "New home", "NEW");
    h.afterEarlyCheck = () => setMarker(oldP.id, { projectId: newP.id, offset: 100, maxNumber: 50 });
    expect(await createWorkItem({ projectId: oldP.id, title: "x", workItemTypeId: w.types.epic }, tool())).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(h.afterEarlyCheck).toBeNull();
    expect(await prisma.workItem.count({ where: { projectId: oldP.id } })).toBe(0);
  });

  it("another refusal inside the create is thrown, as before", async () => {
    const proj = await makeProject(w.orgId, "Plain", "ACME");
    h.writerThrows = new ProblemError(409, "conflict", "something else");
    await expect(createWorkItem({ projectId: proj.id, title: "x", workItemTypeId: w.types.epic }, tool())).rejects.toMatchObject({ code: "conflict" });
    h.writerThrows = new Error("boom");
    await expect(createWorkItem({ projectId: proj.id, title: "x", workItemTypeId: w.types.epic }, tool())).rejects.toThrow("boom");
  });

  it("on a withheld result the model still gets the same text", async () => {
    const { oldP } = await movedPair(w.orgId);
    const result = await createWorkItem({ projectId: oldP.id, title: "x", workItemTypeId: w.types.epic }, tool());
    expect(refusalForModel(result, "create_work_item")).toEqual({ error: PROJECT_MOVED_TEXT });
    expect(refusalForModel(await listWorkItems({ projectId: oldP.id }, tool()), "list_work_items")).toEqual({ error: PROJECT_MOVED_TEXT });
  });
});
