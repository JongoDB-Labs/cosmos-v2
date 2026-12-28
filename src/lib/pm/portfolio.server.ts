import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { countsInSprint } from "@/lib/intervals/sprint-items";
import { allocationStatus } from "./allocation";
import { nameableProjectIds, readAllocations, sumAllocations } from "./allocation-totals.server";
import { classifyStatus, emptyCounts, isOpenBucket, type PortfolioCounts, type PortfolioStatus } from "./portfolio-counts";
import { sprintHealth } from "./portfolio-health";
import type { PortfolioCard, PortfolioCardLoad, PortfolioPerson, PortfolioTeam } from "./portfolio-types";

export type { PortfolioCard, PortfolioCardLoad, PortfolioPerson, PortfolioTeam } from "./portfolio-types";

/**
 * The Portfolio page's Projects and People views (USMCPO-60).
 *
 * Who is named follows the staffing screen's rule (USMCPO-59): a project is
 * named only when the viewer can see it AND passes PROJECT_READ and
 * ANALYTICS_READ on it. Every other project's % is summed into one "Other"
 * number, and nothing else about it -- name, key, id, team, its own % --
 * reaches the browser. Sprint and PI facts also need SPRINT_READ, as the
 * project's own sprint pages ask.
 */

export interface PortfolioProject {
  id: string;
  key: string;
  name: string;
}

export interface PortfolioScope {
  /** Every project the viewer may name, by name. Feeds the picker. */
  nameable: PortfolioProject[];
  nameableIds: Set<string>;
  /** Of those, the ones whose sprints the viewer may read. */
  sprintReadable: Set<string>;
  /** The picked project, when `?project=` names one the viewer may name. */
  selected: PortfolioProject | null;
  /** The picked project, or every nameable one. */
  scopeIds: string[];
}

/**
 * The projects in scope. Permissions are read once here, before any data, as
 * on every server page.
 */
export async function portfolioScope(ctx: AuthContext, requestedKey: string | null): Promise<PortfolioScope> {
  // SCOPING NOTE — narrowed below: `nameableProjectIds` keeps only projects
  // that pass PROJECT_READ and ANALYTICS_READ (visibility and team scoping
  // included), asked once per action for the whole org, not per project.
  const all = await prisma.project.findMany({
    where: { orgId: ctx.orgId, archived: false },
    select: { id: true, key: true, name: true },
    orderBy: { name: "asc" },
  });
  const [nameableIds, sprintIds] = await Promise.all([
    nameableProjectIds(
      ctx,
      all.map((p) => p.id),
    ),
    getReadableProjectIds(ctx, "SPRINT_READ"),
  ]);
  const nameable = all.filter((p) => nameableIds.has(p.id));
  const sprintOk = new Set(sprintIds);
  const sprintReadable = new Set(nameable.filter((p) => sprintOk.has(p.id)).map((p) => p.id));
  const selected = requestedKey ? (nameable.find((p) => p.key === requestedKey) ?? null) : null;
  return {
    nameable,
    nameableIds,
    sprintReadable,
    selected,
    scopeIds: selected ? [selected.id] : nameable.map((p) => p.id),
  };
}

// ─── People ────────────────────────────────────────────────────────────────

/**
 * Everyone on a project in scope, with their allocation across the org.
 *
 * A person is listed only when the snapshot that gives their totals also has
 * them on a project in scope, so someone removed between the two reads is not
 * listed with a total that names nothing in scope.
 */
export async function loadPortfolioPeople(
  ctx: AuthContext,
  scope: Pick<PortfolioScope, "scopeIds" | "nameableIds">,
): Promise<{ people: PortfolioPerson[]; teams: PortfolioTeam[] }> {
  const { scopeIds, nameableIds } = scope;
  if (scopeIds.length === 0) return { people: [], teams: [] };

  const [candidates, teamRows] = await Promise.all([
    prisma.projectMember.findMany({
      where: {
        projectId: { in: scopeIds },
        project: { orgId: ctx.orgId },
        orgMember: { orgId: ctx.orgId, removedAt: null },
      },
      select: { orgMemberId: true },
      distinct: ["orgMemberId"],
    }),
    prisma.team.findMany({
      where: { orgId: ctx.orgId, projectId: { in: scopeIds } },
      select: { id: true, name: true, project: { select: { key: true, name: true } } },
      orderBy: [{ project: { name: "asc" } }, { name: "asc" }],
    }),
  ]);

  const { valid, membershipRows } = await readAllocations(
    ctx,
    candidates.map((c) => c.orgMemberId),
    scopeIds,
  );
  const inScope = new Set(scopeIds);
  const eligible = new Set(membershipRows.filter((m) => inScope.has(m.projectId)).map((m) => m.orgMemberId));
  const totals = sumAllocations(valid, membershipRows, nameableIds);

  const teamIdsBy = new Map<string, string[]>();
  for (const m of membershipRows) {
    if (!inScope.has(m.projectId)) continue;
    const list = teamIdsBy.get(m.orgMemberId) ?? [];
    for (const tm of m.teamMembers) {
      // A hand-made team row that crosses projects is ignored.
      if (tm.team.projectId === m.projectId) list.push(tm.team.id);
    }
    teamIdsBy.set(m.orgMemberId, list);
  }

  const people: PortfolioPerson[] = [];
  for (const v of valid) {
    if (!eligible.has(v.id)) continue;
    const t = totals.get(v.id);
    if (!t) continue;
    people.push({
      orgMemberId: v.id,
      userId: v.userId,
      name: v.user.displayName,
      total: t.total,
      anySet: t.anySet,
      projects: t.projects.map((p) => ({ projectId: p.projectId, key: p.key, name: p.name, percent: p.percent })),
      other: t.other,
      teamIds: [...new Set(teamIdsBy.get(v.id) ?? [])].sort(),
    });
  }
  // Highest total first, then by name.
  people.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  return {
    people,
    teams: teamRows.map((t) => ({ teamId: t.id, name: t.name, projectKey: t.project.key })),
  };
}

// ─── Projects ──────────────────────────────────────────────────────────────

/**
 * One card per project in scope. Every query is limited to the cards' own
 * projects; PI and sprint reads only to the ones the viewer may read sprints on.
 */
export async function loadProjectCards(
  ctx: AuthContext,
  scope: PortfolioScope,
  people: PortfolioPerson[],
  now: Date,
): Promise<PortfolioCard[]> {
  const cardIds = scope.scopeIds;
  if (cardIds.length === 0) return [];
  const sprintIds = cardIds.filter((id) => scope.sprintReadable.has(id));
  const orgId = ctx.orgId;

  const [statuses, byStatus, overdueByStatus, pis, sprints] = await Promise.all([
    // Archived statuses too: live items can sit in them.
    prisma.workflowStatus.findMany({
      where: { orgId, projectId: { in: cardIds } },
      select: { projectId: true, key: true, category: true },
    }),
    prisma.workItem.groupBy({
      by: ["projectId", "columnKey"],
      where: { orgId, projectId: { in: cardIds }, archivedAt: null },
      _count: { _all: true },
    }),
    prisma.workItem.groupBy({
      by: ["projectId", "columnKey"],
      where: { orgId, projectId: { in: cardIds }, archivedAt: null, dueDate: { lt: now } },
      _count: { _all: true },
    }),
    sprintIds.length
      ? prisma.interval.findMany({
          where: { orgId, projectId: { in: sprintIds }, status: "ACTIVE", intervalKind: "PROGRAM_INCREMENT" },
          orderBy: [{ projectId: "asc" }, { number: "desc" }],
          select: { id: true, projectId: true, name: true, startDate: true, endDate: true },
        })
      : Promise.resolve([]),
    sprintIds.length
      ? prisma.interval.findMany({
          where: { orgId, projectId: { in: sprintIds }, status: "ACTIVE", intervalKind: { not: "PROGRAM_INCREMENT" } },
          orderBy: [{ projectId: "asc" }, { number: "desc" }],
          select: {
            id: true,
            projectId: true,
            name: true,
            startDate: true,
            endDate: true,
            status: true,
            report: true,
            parentId: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const statusesBy = new Map<string, PortfolioStatus[]>();
  for (const s of statuses) {
    const list = statusesBy.get(s.projectId) ?? [];
    list.push({ key: s.key, category: s.category });
    statusesBy.set(s.projectId, list);
  }
  const statusesOf = (projectId: string) => statusesBy.get(projectId) ?? [];

  const counts = new Map<string, PortfolioCounts>(cardIds.map((id) => [id, emptyCounts()]));
  for (const g of byStatus) {
    const c = counts.get(g.projectId);
    if (!c) continue;
    const n = g._count._all;
    const bucket = classifyStatus(g.columnKey, statusesOf(g.projectId));
    if (bucket === "done") c.done += n;
    else if (bucket === "cancelled") c.cancelled += n;
    else {
      c.open += n;
      if (bucket === "in_progress") c.inProgress += n;
    }
  }
  for (const g of overdueByStatus) {
    const c = counts.get(g.projectId);
    if (c && isOpenBucket(classifyStatus(g.columnKey, statusesOf(g.projectId)))) c.overdue += g._count._all;
  }

  // The highest-numbered active sprint per project (rows come sorted).
  const sprintBy = new Map<string, (typeof sprints)[number]>();
  for (const s of sprints) if (!sprintBy.has(s.projectId)) sprintBy.set(s.projectId, s);
  const pisBy = new Map<string, (typeof pis)[number][]>();
  for (const p of pis) {
    const list = pisBy.get(p.projectId) ?? [];
    list.push(p);
    pisBy.set(p.projectId, list);
  }

  const activeSprints = [...sprintBy.values()];
  const sprintItems = activeSprints.length
    ? await prisma.workItem.findMany({
        where: {
          orgId,
          projectId: { in: sprintIds },
          intervalId: { in: activeSprints.map((s) => s.id) },
        },
        select: { projectId: true, intervalId: true, columnKey: true, storyPoints: true, archivedAt: true },
      })
    : [];

  const load = new Map<string, PortfolioCardLoad>(cardIds.map((id) => [id, { people: 0, fte: 0, notSet: 0, over: 0 }]));
  for (const person of people) {
    for (const p of person.projects) {
      const l = load.get(p.projectId);
      if (!l) continue;
      l.people += 1;
      if (p.percent == null) l.notSet += 1;
      else l.fte += p.percent;
      // The same rule as the People view and staffing (USMCPO-94).
      if (allocationStatus(person.total) === "over") l.over += 1;
    }
  }

  const byId = new Map(scope.nameable.map((p) => [p.id, p]));
  return cardIds.flatMap((id) => {
    const project = byId.get(id);
    if (!project) return [];
    const l = load.get(id)!;
    const card: PortfolioCard = {
      key: project.key,
      name: project.name,
      counts: counts.get(id)!,
      load: { ...l, fte: Math.round(l.fte / 10) / 10 },
      sprintAccess: scope.sprintReadable.has(id),
      pi: null,
      sprint: null,
    };
    if (!card.sprintAccess) return [card];

    const sprint = sprintBy.get(id) ?? null;
    const projectPis = pisBy.get(id) ?? [];
    const pi = (sprint?.parentId ? projectPis.find((p) => p.id === sprint.parentId) : undefined) ?? projectPis[0];
    if (pi) {
      card.pi = {
        name: pi.name,
        startDate: pi.startDate.toISOString(),
        endDate: pi.endDate.toISOString(),
        moreActive: projectPis.length - 1,
      };
    }
    if (sprint) {
      const cols = statusesOf(id);
      let total = 0;
      let done = 0;
      let estimated = false;
      let ptsTotal = 0;
      let ptsDone = 0;
      for (const item of sprintItems) {
        // Only the sprint's own project's items: nothing ties an item's project
        // to its sprint's, so another project's item can point here.
        if (item.intervalId !== sprint.id || item.projectId !== sprint.projectId) continue;
        if (!countsInSprint(item, sprint)) continue;
        const status = classifyStatus(item.columnKey, cols);
        // Cancelled items are out of the card's sprint total, done count,
        // points and health (USMCPO-91): "3 of 4 items" means 3 of the 4 still
        // in scope. Only this card does this; sprint analytics still count them.
        if (status === "cancelled") continue;
        const isDone = status === "done";
        total += 1;
        if (isDone) done += 1;
        if (item.storyPoints != null) {
          estimated = true;
          ptsTotal += item.storyPoints;
          if (isDone) ptsDone += item.storyPoints;
        }
      }
      const h = sprintHealth({ start: sprint.startDate, end: sprint.endDate, total, done, now });
      card.sprint = {
        name: sprint.name,
        startDate: sprint.startDate.toISOString(),
        endDate: sprint.endDate.toISOString(),
        day: h.day,
        days: h.days,
        total,
        done,
        points: estimated ? { done: ptsDone, total: ptsTotal } : null,
        health: h.health,
      };
    }
    return [card];
  });
}
