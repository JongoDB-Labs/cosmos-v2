import type { Prisma, PrismaClient } from "@prisma/client";
import { ProblemError } from "@/lib/openapi/problem";
import { escapeLike } from "@/lib/query/like";
import { movedToOf, movedNumber, PROJECT_MOVED_TEXT, type MovedTo } from "./moved";

type Db = PrismaClient | Prisma.TransactionClient;

/** A typed project key that belongs to a moved project. */
export type MovedKey = {
  /** The old project. */
  projectId: string;
  /** The old project's key, as stored. */
  key: string;
  marker: MovedTo;
};

/**
 * The moved projects among typed project keys (`ACME`, without a number),
 * keyed by the typed key in lower case.
 *
 * SCOPING NOTE: looks in the WHOLE org, archived projects included, on purpose.
 * A viewer or API key that can read only the new project must still be able to
 * use an old id, so the old project cannot be filtered to what they can read.
 * The result never leaves server code: callers use it only to find the moved
 * ticket inside the new project, behind their usual read checks.
 *
 * An unmarked project always wins its own key: if any project without a marker
 * has the key in any letter case, or two marked ones do, the key counts as not
 * moved and today's lookup decides.
 *
 * One project query for the whole batch, none when there are no keys.
 */
export async function findMovedKeys(db: Db, orgId: string, keys: Iterable<string>): Promise<Map<string, MovedKey>> {
  const wanted = [...new Set([...keys].map((k) => k.trim().toLowerCase()).filter(Boolean))];
  const out = new Map<string, MovedKey>();
  if (wanted.length === 0) return out;
  const rows = await db.project.findMany({
    where: { orgId, OR: wanted.map((k) => ({ key: { equals: escapeLike(k), mode: "insensitive" as const } })) },
    select: { id: true, key: true, settings: true },
  });
  const byKey = new Map<string, { id: string; key: string; marker: MovedTo | null }[]>();
  for (const r of rows) {
    const k = r.key.toLowerCase();
    const list = byKey.get(k) ?? [];
    list.push({ id: r.id, key: r.key, marker: movedToOf(r.settings) });
    byKey.set(k, list);
  }
  for (const k of wanted) {
    const list = byKey.get(k) ?? [];
    if (list.length !== 1 || !list[0].marker) continue;
    out.set(k, { projectId: list[0].id, key: list[0].key, marker: list[0].marker });
  }
  return out;
}

/**
 * Where an old ticket id points: the new project and number, when the key is
 * moved, the number moved, and the viewer may read the new project. Null in
 * every other case, so a caller never falls back to the bare number.
 */
export function movedTarget(
  moved: MovedKey,
  n: number,
  canRead: (projectId: string) => boolean,
): { projectId: string; ticketNumber: number } | null {
  const ticketNumber = movedNumber(moved.marker, n);
  if (ticketNumber === null || !canRead(moved.marker.projectId)) return null;
  return { projectId: moved.marker.projectId, ticketNumber };
}

/** True when the project carries a marker. A missing project is not moved. */
export async function isProjectMoved(db: Db, where: { orgId: string; projectId: string }): Promise<boolean> {
  const p = await db.project.findFirst({ where: { id: where.projectId, orgId: where.orgId }, select: { settings: true } });
  return !!p && movedToOf(p.settings) !== null;
}

/** Throws the 409 `project_moved` for a moved project. */
export async function assertNotMoved(db: Db, where: { orgId: string; projectId: string }): Promise<void> {
  if (await isProjectMoved(db, where)) throw new ProblemError(409, "project_moved", PROJECT_MOVED_TEXT);
}
