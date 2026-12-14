/**
 * The capacity view of a stored draft: loads the sprints, capacity, roster
 * and existing load the caller may read, then hands them to the pure
 * `capacityImpact`. One request reads the roster once, so existing and added
 * load are grouped with the same team list.
 *
 * Gates, each kept as the matching list keeps it:
 *  - the batch gate (browser only, project visible, ITEM_CREATE, own draft);
 *  - SPRINT_READ, as the sprint capacity GET;
 *  - ITEM_READ for existing load, through the CQL scope. Without it, or when
 *    the read times out, load is "unavailable", never zero;
 *  - PROJECT_READ for people and teams. Without it, only sprint totals.
 */
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { ProblemError } from "@/lib/openapi/problem";
import { canReadInProject, requireProjectRead } from "@/lib/rbac/require-project-read";
import { scopedWhereCql } from "@/lib/query/execute.server";
import { CqlError } from "@/lib/query/errors";
import { withStatementTimeout } from "@/lib/query/timeout.server";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { capacityUnitForSector, itemSize } from "@/lib/intervals/sprint-planning";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { batchGate, loadOwnBatch, type BatchKey } from "./access.server";
import { capacityImpact, type CapacityImpact } from "./capacity-impact";

/** The load query's statement budget, as the dashboards' aggregate reads. */
export const CAPACITY_LOAD_TIMEOUT_MS = 5_000;

export interface BatchCapacity extends CapacityImpact {
  revision: number;
}

const isTimeout = (e: unknown) => e instanceof CqlError && e.diagnostics[0]?.code === "CQL_TIMEOUT";

/**
 * Existing load in the kept sprints, sized in `unit`; null when the caller
 * can't read this project's items or the read took too long.
 */
async function existingLoad(
  ctx: AuthContext,
  projectId: string,
  keptIds: string[],
  unit: "points" | "hours",
  timeoutMs: number,
) {
  if (!(await canReadInProject(ctx, projectId, "ITEM_READ"))) return null;
  // The CQL scope must agree that this project is readable; a scope that
  // leaves it out would otherwise read as zero load.
  if (!(await getReadableProjectIds(ctx)).includes(projectId)) return null;
  if (keptIds.length === 0) return [];
  try {
    const scope = await scopedWhereCql(ctx, { cql: "" });
    if (!scope) return null;
    const items = await withStatementTimeout(timeoutMs, (tx) =>
      tx.workItem.findMany({
        where: { AND: [scope, { projectId }, { intervalId: { in: keptIds } }] },
        select: { intervalId: true, assigneeId: true, teamId: true, storyPoints: true, originalEstimate: true },
      }),
    );
    return items.map((i) => ({ intervalId: i.intervalId!, assigneeId: i.assigneeId, teamId: i.teamId, size: itemSize(i, unit) }));
  } catch (e) {
    if (isTimeout(e)) {
      console.warn(`[batch-capacity] existing load timed out after ${timeoutMs} ms (org ${ctx.orgId}, project ${projectId})`);
      return null;
    }
    throw e;
  }
}

export async function batchCapacity(
  ctx: AuthContext,
  key: BatchKey,
  opts: { loadTimeoutMs?: number } = {},
): Promise<BatchCapacity> {
  await batchGate(ctx, key.projectId);
  await requireProjectRead(ctx, key.projectId, "SPRINT_READ");
  const batch = await loadOwnBatch(prisma, ctx, key);
  // Once created, the plan's items would count twice.
  if (batch.status !== "DRAFT") throw new ProblemError(409, "conflict", "This plan is no longer a draft.");
  const rows = (batch.rows ?? []) as unknown as BatchRowDraft[];
  const { orgId, projectId } = key;

  const project = await prisma.project.findFirstOrThrow({
    where: { id: projectId, orgId },
    select: { projectTemplate: { select: { sector: true } } },
  });
  const sector = project.projectTemplate?.sector || null;
  const unit = capacityUnitForSector(sector || "software");

  // The PI counts only when it is a PI of this project.
  const pi = batch.piIntervalId
    ? await prisma.interval.findFirst({
        where: { id: batch.piIntervalId, orgId, projectId, intervalKind: "PROGRAM_INCREMENT" },
        select: { id: true },
      })
    : null;

  const named = [...new Set(rows.map((r) => r.intervalId).filter((id): id is string => !!id))];
  const sprints = named.length
    ? await prisma.interval.findMany({
        where: {
          id: { in: named },
          orgId,
          projectId,
          intervalKind: { not: "PROGRAM_INCREMENT" },
          ...(pi && { parentId: pi.id }),
        },
        select: { id: true, name: true },
        orderBy: [{ startDate: "asc" }, { number: "asc" }],
      })
    : [];
  const keptIds = sprints.map((s) => s.id);

  const projectAccess = await canReadInProject(ctx, projectId, "PROJECT_READ");
  const [capacityRows, members, teams, existing] = await Promise.all([
    keptIds.length
      ? prisma.intervalCapacity.findMany({
          where: { intervalId: { in: keptIds }, interval: { orgId, projectId } },
          select: { intervalId: true, userId: true, capacity: true },
        })
      : Promise.resolve([]),
    projectAccess
      ? prisma.projectMember.findMany({
          where: { projectId, orgMember: { removedAt: null, orgId } },
          select: { orgMember: { select: { userId: true, user: { select: { displayName: true } } } } },
        })
      : Promise.resolve([]),
    projectAccess
      ? prisma.team.findMany({
          where: { projectId, orgId },
          select: {
            id: true,
            name: true,
            members: {
              where: { projectMember: { orgMember: { removedAt: null } } },
              select: { projectMember: { select: { orgMember: { select: { userId: true } } } } },
            },
          },
        })
      : Promise.resolve([]),
    existingLoad(ctx, projectId, keptIds, unit, opts.loadTimeoutMs ?? CAPACITY_LOAD_TIMEOUT_MS),
  ]);

  const impact = capacityImpact({
    projectId,
    unit,
    hasTemplate: !!sector,
    piId: pi?.id ?? null,
    sprints: sprints.map((s) => ({
      id: s.id,
      name: s.name,
      capacity: capacityRows.filter((c) => c.intervalId === s.id).map((c) => ({ userId: c.userId, capacity: c.capacity })),
    })),
    roster: projectAccess
      ? {
          members: members.map((m) => ({ userId: m.orgMember.userId, name: m.orgMember.user.displayName })),
          teams: teams.map((t) => ({ id: t.id, name: t.name, memberUserIds: t.members.map((m) => m.projectMember.orgMember.userId) })),
        }
      : null,
    existing,
    rows,
  });
  return { revision: batch.revision, ...impact };
}
