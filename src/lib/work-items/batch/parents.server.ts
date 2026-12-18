/**
 * The existing-parent picker's search: items of the batch's project the
 * caller can read, by ticket number or title.
 *
 * Only items the CQL scope admits (readable, not archived), and only in this
 * project. The scope is ANDed with the project, never spread: its own
 * top-level `projectId: { in: readable }` must stay, or a caller who can
 * create in this project but not read it would see its items.
 */
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { ProblemError } from "@/lib/openapi/problem";
import { scopedWhereCql } from "@/lib/query/execute.server";
import { escapeLike } from "@/lib/query/like";
import { parseTicketQuery } from "@/lib/mentions/ticket-query";
import { findMovedKeys } from "@/lib/projects/moved.server";
import { movedNumber, sameProjectId } from "@/lib/projects/moved";
import { BATCH_PARENT_QUERY_MAX, BATCH_PARENT_RESULTS_MAX } from "@/lib/openapi/schemas/work-item-batch";
import { batchGate, loadOwnBatch, type BatchKey } from "./access.server";

export interface ParentMatch {
  id: string;
  ticketNumber: number;
  title: string;
  workItemTypeId: string;
}

const select = { id: true, ticketNumber: true, title: true, workItemTypeId: true } as const;

export async function searchParents(ctx: AuthContext, key: BatchKey, rawQ: string): Promise<ParentMatch[]> {
  await batchGate(ctx, key.projectId);
  // The caller's own batch only; anyone else's is "not found".
  await loadOwnBatch(prisma, ctx, key);
  const q = rawQ.trim();
  if (q.length > BATCH_PARENT_QUERY_MAX) {
    throw new ProblemError(400, "invalid_request", `Search for at most ${BATCH_PARENT_QUERY_MAX} characters.`);
  }
  if (!q) return [];

  const scope = await scopedWhereCql(ctx, { cql: "" });
  if (!scope) return [];

  const project = await prisma.project.findFirstOrThrow({ where: { id: key.projectId, orgId: key.orgId }, select: { key: true } });
  const ticket = parseTicketQuery(q);
  // The number to look for in this project: the typed one for this project's
  // own key (or none), the moved one for the key of a project that moved INTO
  // this one (src/lib/projects/moved.ts), nothing otherwise.
  let number: number | null = null;
  if (ticket.ticketNumber !== undefined) {
    if (!ticket.projectKey || ticket.projectKey === project.key.toUpperCase()) {
      number = ticket.ticketNumber;
    } else {
      const moved = (await findMovedKeys(prisma, key.orgId, [ticket.projectKey])).get(ticket.projectKey.toLowerCase());
      if (moved && sameProjectId(moved.marker.projectId, key.projectId)) number = movedNumber(moved.marker, ticket.ticketNumber);
    }
  }
  const byNumber =
    number !== null
      ? await prisma.workItem.findFirst({
          where: { AND: [scope, { projectId: key.projectId }, { ticketNumber: number }] },
          select,
        })
      : null;

  const byTitle = await prisma.workItem.findMany({
    where: {
      AND: [
        scope,
        { projectId: key.projectId },
        { title: { contains: escapeLike(q), mode: "insensitive" } },
        ...(byNumber ? [{ id: { not: byNumber.id } }] : []),
      ],
    },
    select,
    orderBy: [{ title: "asc" }, { ticketNumber: "asc" }],
    take: BATCH_PARENT_RESULTS_MAX - (byNumber ? 1 : 0),
  });
  return byNumber ? [byNumber, ...byTitle] : byTitle;
}
