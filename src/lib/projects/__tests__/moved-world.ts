/**
 * Fixtures for the moved-project DB specs (USMCPO-63): an org of its own (the
 * batch world: an OWNER, members, org types), and pairs of projects, an OLD one
 * whose tickets moved and the NEW one they moved into. The marker is written
 * straight to the database, as the move script writes it.
 */
import { Prisma } from "@prisma/client";
import { createWorkItemRow } from "@/lib/work-items/write.server";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";

let seq = 0;

/** A project with the fixture statuses and one kanban board with a To Do column. */
export async function makeProject(orgId: string, name: string, keyPrefix = "ACME") {
  seq += 1;
  const key = `${keyPrefix}${Math.random().toString(36).slice(2, 6).toUpperCase()}${seq}`;
  const p = await prisma.project.create({
    data: {
      orgId,
      name,
      key,
      boards: {
        create: {
          orgId,
          name: "Board",
          type: "KANBAN",
          sortOrder: 0,
          columns: { create: [{ name: "To Do", key: "todo", category: "TODO", sortOrder: 0 }] },
        },
      },
    },
  });
  await ensureFixtureStatuses(p.id);
  return p;
}

export type Marker = { projectId: string; offset: number; maxNumber: number };

/** Write `settings.movedTo` straight to the database, keeping other settings. */
export async function setMarker(projectId: string, movedTo: Marker | null | unknown) {
  const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { settings: true } });
  const settings = (p.settings && typeof p.settings === "object" ? p.settings : {}) as Record<string, unknown>;
  await prisma.project.update({
    where: { id: projectId },
    data: { settings: { ...settings, movedTo: movedTo as Prisma.InputJsonValue } },
  });
}

/** An OLD project (marked, moved into NEW) and a NEW one. */
export async function movedPair(orgId: string, marker: Partial<Omit<Marker, "projectId">> = {}) {
  const oldP = await makeProject(orgId, "Acme old", "ACME");
  const newP = await makeProject(orgId, "New home", "NEW");
  await setMarker(oldP.id, { projectId: newP.id, offset: marker.offset ?? 100, maxNumber: marker.maxNumber ?? 50 });
  return { oldP, newP };
}

/**
 * A ticket with a chosen number, as the move script leaves it. Written through
 * the single work-item writer (single-writer.arch.test.ts), as a migration.
 */
export async function ticket(
  orgId: string,
  projectId: string,
  ticketNumber: number,
  typeId: string,
  createdById: string,
  over: Partial<Prisma.WorkItemUncheckedCreateInput> = {},
) {
  const { id } = await createWorkItemRow(
    prisma,
    { data: { orgId, projectId, ticketNumber, title: `Ticket ${ticketNumber}`, columnKey: "todo", workItemTypeId: typeId, createdById, ...over } },
    { actorId: null, source: "MIGRATION" },
  );
  return prisma.workItem.findUniqueOrThrow({ where: { id } });
}

export function jsonRequest(method: string, body?: unknown, url = "http://localhost/x") {
  const text = body === undefined ? undefined : JSON.stringify(body);
  return new NextRequest(url, {
    method,
    ...(text !== undefined && { body: text }),
    headers: { "content-type": "application/json", ...(text !== undefined && { "content-length": String(Buffer.byteLength(text)) }) },
  });
}

/** Poll until `sql` (a count) is at least 1, so a test knows a statement is waiting on a lock. */
export async function waitUntil(sql: Prisma.Sql, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const [r] = await prisma.$queryRaw<{ n: bigint }[]>(sql);
    if (Number(r.n) > 0) return;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("timed out waiting for a lock wait");
}

/** A promise with its resolve outside. */
export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

export const MOVED_TEXT = "This project moved to another project. Its old ticket ids still work.";
