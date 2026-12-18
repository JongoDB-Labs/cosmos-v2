import { prisma } from "@/lib/db/client";
import { escapeLike } from "@/lib/query/like";
import { findMovedKeys, movedTarget } from "@/lib/projects/moved.server";

const TICKET_KEY_RE = /^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/;

/**
 * A typed ticket key ("ACME-12") → the ticket's id, among `allowedProjectIds`.
 *
 * `undefined` when `ref` is not shaped like a key (the caller treats it as an
 * id); `null` when it is a key that opens nothing for this viewer.
 *
 * Shared by the item deep link (`work-items/[itemId]/row`) and
 * `findReadableWorkItem`, so the rule can't drift between them:
 *  - a key only within readable projects, and an ambiguous one (two readable
 *    projects with that key) not at all;
 *  - the key of a moved project (src/lib/projects/moved.ts) opens the moved
 *    ticket, when its number moved and the new project is readable. It never
 *    falls back to the bare number.
 *
 * The caller still reads the ticket through the same readable set.
 */
export async function resolveTicketKey(
  orgId: string,
  allowedProjectIds: readonly string[],
  ref: string,
): Promise<string | null | undefined> {
  const key = TICKET_KEY_RE.exec(ref.trim());
  if (!key) return undefined;
  const n = Number(key[2]);
  const moved = (await findMovedKeys(prisma, orgId, [key[1]])).get(key[1].toLowerCase());
  if (moved) {
    const readable = new Set(allowedProjectIds.map((id) => id.toLowerCase()));
    const target = movedTarget(moved, n, (id) => readable.has(id));
    if (!target) return null;
    const hit = await prisma.workItem.findFirst({ where: { orgId, ...target }, select: { id: true } });
    return hit?.id ?? null;
  }
  // Two steps, because WorkItem has no `project` RELATION — only the scalar
  // projectId — so the key cannot be matched in one where clause.
  const projects = await prisma.project.findMany({
    where: { orgId, id: { in: [...allowedProjectIds] }, key: { equals: escapeLike(key[1]), mode: "insensitive" } },
    select: { id: true },
    take: 2,
  });
  if (projects.length !== 1) return null;
  const hit = await prisma.workItem.findFirst({
    where: { orgId, projectId: projects[0].id, ticketNumber: n },
    select: { id: true },
  });
  return hit?.id ?? null;
}
