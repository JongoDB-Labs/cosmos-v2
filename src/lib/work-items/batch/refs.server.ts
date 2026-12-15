/**
 * Loads what `validateBatch` compares a batch against, all of it this
 * project's, in a fixed number of queries (never one per row).
 *
 * Two views come out of one load:
 *  - `refs`, for the checks. Sprints, parents and people are limited to what
 *    the caller may read, so the warnings a person ticks are computed from
 *    what they were shown. Every id is still checked against this project.
 *  - `view`, for the page: names and dates, with people narrowed by the
 *    caller's roster ceiling (memberDisclosure).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { canReadInProject } from "@/lib/rbac/require-project-read";
import { memberDisclosure } from "@/lib/members/scoped-roster.server";
import { matchingItemIds } from "@/lib/query/execute.server";
import { escapeLike } from "@/lib/query/like";
import { assignableMembersWhere } from "@/lib/work-items/apply-change.server";
import { workflowResolver } from "@/lib/workflow/engine.server";
import type { BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";
import { cleanTags, tagFold, type BatchRefs, type RefType } from "./validate";

type Db = Prisma.TransactionClient | typeof prisma;

export interface BatchRefsView {
  types: { id: string; key: string; name: string; defaultParentTypeKey: string | null }[];
  teams: { id: string; name: string }[];
  people: { userId: string; displayName: string; teamIds: string[] }[];
  intervals: { id: string; name: string; kind: string; parentId: string | null; status: string; startDate: string; endDate: string }[];
  sprintAccess: boolean;
  /** False without PROJECT_READ: no teams or people are listed. */
  projectAccess: boolean;
  parents: { id: string; ticketNumber: number; title: string; workItemTypeId: string }[];
}

export interface LoadedRefs {
  refs: BatchRefs;
  view: BatchRefsView;
  /** Existing parent ids the caller can read; a commit's reload is limited to them. */
  readableParentIds: string[];
  /**
   * With `withInitialStatus`: per type the rows name, the status a new item
   * starts in (its key, as `refs.initialStatus`, and its name, for display).
   */
  startingStatus: Record<string, { key: string; name: string } | null>;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** The parent ids the rows name that the caller can read (CQL scope envelope). */
export async function readableParents(ctx: AuthContext, projectId: string, rows: readonly BatchRowDraft[]): Promise<string[]> {
  const ids = [...new Set(rows.flatMap((r) => (r.parent && "itemId" in r.parent ? [r.parent.itemId] : [])))];
  if (ids.length === 0) return [];
  return matchingItemIds(ctx, { cql: "" }, { within: ids, projectIds: [projectId], timeoutMs: 5_000 });
}

/**
 * Load the refs. `db` is the root client, or the commit's transaction (then
 * `lockIntervals` reads the intervals the batch uses FOR SHARE, so nobody can
 * move, complete or delete them until the commit ends). `readableParentIds`
 * is passed in on that reload: the readability check runs before the
 * transaction, through the CQL scope, and is not repeated inside it.
 */
export async function loadBatchRefs(
  db: Db,
  ctx: AuthContext,
  args: {
    orgId: string;
    projectId: string;
    piIntervalId: string | null;
    rows: readonly BatchRowDraft[];
    readableParentIds?: readonly string[];
    lockIntervals?: boolean;
    withInitialStatus?: boolean;
  },
): Promise<LoadedRefs> {
  const { orgId, projectId, rows } = args;

  if (args.lockIntervals) {
    const used = [
      ...new Set([args.piIntervalId, ...rows.map((r) => r.intervalId)].filter((id): id is string => !!id)),
    ].sort();
    if (used.length > 0) {
      await db.$queryRaw`SELECT id FROM intervals WHERE id = ANY(${used}::uuid[]) AND project_id = ${projectId}::uuid ORDER BY id FOR SHARE`;
    }
  }

  const project = await db.project.findFirstOrThrow({
    where: { id: projectId, orgId },
    select: { projectTemplate: { select: { sector: true } } },
  });
  const sector = project.projectTemplate?.sector || "software";

  const namedTypeIds = [...new Set(rows.map((r) => r.workItemTypeId).filter((id): id is string => !!id))];
  const assigneeIds = [...new Set(rows.flatMap((r) => r.assigneeIds ?? []))];
  const tagFolds = [...new Set(rows.flatMap((r) => cleanTags(r.tags).map(tagFold)))];
  const parentIds = args.readableParentIds ?? (await readableParents(ctx, projectId, rows));
  const sprintAccess = await canReadInProject(ctx, projectId, "SPRINT_READ");
  // Teams and people keep their own read gate, as the teams and members lists
  // do: without PROJECT_READ none are offered, and a row naming one can't be
  // completed by this caller.
  const projectAccess = await canReadInProject(ctx, projectId, "PROJECT_READ");

  const [types, extraTypes, teams, projectMembers, orgMembers, intervals, intervalCount, labels, parents] = await Promise.all([
    db.workItemType.findMany({
      where: { OR: [{ orgId }, { orgId: null, isBuiltIn: true, key: { startsWith: escapeLike(`${sector}.`) } }] },
      select: { id: true, key: true, name: true, defaultParentTypeKey: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    // A built-in of another sector, named by id: valid (as for single
    // create), but not offered by name.
    namedTypeIds.length
      ? db.workItemType.findMany({
          where: { id: { in: namedTypeIds }, orgId: null, isBuiltIn: true, NOT: { key: { startsWith: escapeLike(`${sector}.`) } } },
          select: { id: true, key: true, name: true, defaultParentTypeKey: true },
        })
      : Promise.resolve([]),
    !projectAccess ? Promise.resolve([]) : db.team.findMany({
      where: { projectId, orgId },
      select: {
        id: true,
        name: true,
        // Current members only, as the board's teams list.
        members: {
          where: { projectMember: { orgMember: { removedAt: null } } },
          select: { projectMember: { select: { orgMember: { select: { userId: true } } } } },
        },
      },
      orderBy: { name: "asc" },
    }),
    !projectAccess ? Promise.resolve([]) : db.projectMember.findMany({
      where: { projectId, orgMember: { removedAt: null, orgId } },
      select: { orgMember: { select: { userId: true, user: { select: { displayName: true } } } }, teamMembers: { select: { teamId: true } } },
    }),
    assigneeIds.length
      ? db.orgMember.findMany({ where: assignableMembersWhere(orgId, assigneeIds), select: { userId: true } })
      : Promise.resolve([]),
    sprintAccess
      ? db.interval.findMany({
          where: { projectId, orgId },
          select: { id: true, name: true, intervalKind: true, parentId: true, status: true, startDate: true, endDate: true },
          orderBy: [{ startDate: "asc" }, { number: "asc" }],
        })
      : Promise.resolve([]),
    db.interval.count({ where: { projectId } }),
    tagFolds.length
      ? db.$queryRaw<{ name: string }[]>`SELECT name FROM labels WHERE org_id = ${orgId}::uuid AND lower(name) = ANY(${tagFolds}::text[])`
      : Promise.resolve([]),
    parentIds.length
      ? db.workItem.findMany({
          where: { id: { in: [...parentIds] }, orgId, projectId },
          select: { id: true, ticketNumber: true, title: true, workItemTypeId: true },
        })
      : Promise.resolve([]),
  ]);

  const refTypes: RefType[] = [
    ...types.map((t) => ({ ...t })),
    ...extraTypes.map((t) => ({ ...t, nameable: false })),
  ];

  let initialStatus: Record<string, string | null> | undefined;
  const startingStatus: LoadedRefs["startingStatus"] = {};
  if (args.withInitialStatus) {
    const live = new Map(
      (await db.workflowStatus.findMany({ where: { projectId, archivedAt: null }, select: { key: true, name: true } })).map((s) => [s.key, s.name]),
    );
    const resolve = workflowResolver(db as Prisma.TransactionClient, orgId, projectId);
    const typeIds = [...new Set(rows.map((r) => r.workItemTypeId).filter((id): id is string => !!id && refTypes.some((t) => t.id === id)))];
    initialStatus = {};
    for (const id of typeIds) {
      const key = (await resolve(id)).compiled.initialStatus;
      initialStatus[id] = key && live.has(key) ? key : null;
      startingStatus[id] = key && live.has(key) ? { key, name: live.get(key)! } : null;
    }
  }

  const people = await memberDisclosure(ctx);

  const refs: BatchRefs = {
    types: refTypes,
    teams: teams.map((t) => ({
      id: t.id,
      memberUserIds: t.members.map((m) => m.projectMember.orgMember.userId),
    })),
    projectMemberIds: projectMembers.map((m) => m.orgMember.userId),
    orgMemberIds: orgMembers.map((m) => m.userId),
    intervals: intervals.map((i) => ({
      id: i.id,
      kind: i.intervalKind,
      parentId: i.parentId,
      status: i.status,
      startDate: day(i.startDate),
      endDate: day(i.endDate),
    })),
    projectHasIntervals: intervalCount > 0,
    labels: labels.map((l) => l.name),
    parents: parents.map((p) => ({ id: p.id, workItemTypeId: p.workItemTypeId })),
    ...(initialStatus && { initialStatus }),
  };

  const view: BatchRefsView = {
    types: types.map((t) => ({ id: t.id, key: t.key, name: t.name, defaultParentTypeKey: t.defaultParentTypeKey })),
    teams: teams.map((t) => ({ id: t.id, name: t.name })),
    people: projectMembers
      .filter((m) => people.inRoster(m.orgMember.userId))
      .map((m) => ({ userId: m.orgMember.userId, displayName: m.orgMember.user.displayName, teamIds: m.teamMembers.map((t) => t.teamId) })),
    intervals: intervals.map((i) => ({
      id: i.id,
      name: i.name,
      kind: i.intervalKind,
      parentId: i.parentId,
      status: i.status,
      startDate: i.startDate.toISOString(),
      endDate: i.endDate.toISOString(),
    })),
    sprintAccess,
    projectAccess,
    parents,
  };

  return { refs, view, readableParentIds: [...parentIds], startingStatus };
}
