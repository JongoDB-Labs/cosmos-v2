import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requireProjectRead } from "@/lib/rbac/require-project-read";
import { teamItemScope } from "@/lib/teams/item-team.server";
import { success, handleApiError } from "@/lib/api-helpers";
import { countsInSprint } from "@/lib/intervals/sprint-items";
import {
  capacityUnitForSector,
  committedTotal,
  suggestMemberCapacity,
  DEFAULT_POINTS_CAPACITY,
  DEFAULT_HOURS_CAPACITY,
} from "@/lib/intervals/sprint-planning";

type RouteParams = {
  params: Promise<{ orgId: string; projectId: string; intervalId: string }>;
};

/**
 * Planning inputs for the Start Sprint flow: the project's capacity unit, the
 * sprint goal, the committed-scope total (from items already in the interval), and
 * per-member capacity suggestions (recent velocity for points projects, a
 * standard constant otherwise) alongside any capacity already saved.
 *
 * The client merges these onto the org member roster; suggestions only carry
 * members with history, so brand-new members fall back to `defaultCapacity`.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, projectId, intervalId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    await requireProjectRead(ctx, projectId, "SPRINT_READ");

    const interval = await prisma.interval.findFirst({
      where: { id: intervalId, orgId, projectId },
      select: { id: true, goal: true, status: true, report: true },
    });
    if (!interval) return new Response("Interval not found", { status: 404 });

    // Resolve the capacity unit from the project's template sector.
    const project = await prisma.project.findFirst({
      where: { id: projectId, orgId },
      select: { projectTemplate: { select: { sector: true } } },
    });
    const unit = capacityUnitForSector(project?.projectTemplate?.sector);

    // Optional team scope. A ceremony belongs to a squad, and a lead planning
    // their own sprint should not be sizing work for people they do not run.
    //
    // Capacity and committed are scoped TOGETHER or not at all. Scoping one and
    // not the other would measure a team's hours against the whole project's
    // commitment and report a headroom that is confidently wrong, which is worse
    // than one that is plainly absent. Capacity is the team's current members;
    // committed is the team's WORK by the board's team rule (itemMatchesTeam).
    // A team that does not exist, or belongs to another project, scopes to
    // NOBODY rather than falling back to the whole project.
    const teamId = request.nextUrl.searchParams.get("teamId");
    const teamScope = await teamItemScope(prisma, projectId, teamId);
    const teamUserIds = teamScope?.memberUserIds ?? null;
    const scopedToTeam = <T,>(map: Record<string, T>): Record<string, T> => {
      if (!teamUserIds) return map;
      const allow = new Set(teamUserIds);
      return Object.fromEntries(Object.entries(map).filter(([u]) => allow.has(u)));
    };

    // Committed scope: everything currently pulled into the sprint, narrowed to
    // the team's work: items naming the team, plus team-less items assigned to
    // its people (USMCPO-65; the same rule as the board's team filter).
    const items = (
      await prisma.workItem.findMany({
        where: { AND: [{ orgId, projectId, intervalId }, teamScope?.where ?? {}] },
        select: { storyPoints: true, originalEstimate: true, archivedAt: true },
      })
    ).filter((i) => countsInSprint(i, interval));
    const committed = {
      total: committedTotal(items, unit),
      itemCount: items.length,
    };

    // Capacity already saved for this interval (userId → capacity).
    const existing = await prisma.intervalCapacity.findMany({
      where: { intervalId },
      select: { userId: true, capacity: true },
    });
    const current: Record<string, number> = {};
    for (const c of existing) current[c.userId] = c.capacity;

    // Per-member suggestion from the last 3 completed sprints (points only —
    // hours projects use a constant, so history isn't needed there).
    const suggestions: Record<string, number> = {};
    if (unit === "points") {
      const completed = await prisma.interval.findMany({
        where: { orgId, projectId, status: "COMPLETED" },
        orderBy: { number: "desc" },
        take: 3,
        select: { id: true, status: true, report: true },
      });
      const completedIds = completed.map((c) => c.id);
      const completedById = new Map(completed.map((c) => [c.id, c]));
      if (completedIds.length > 0) {
        const histItems = await prisma.workItem.findMany({
          where: {
            orgId,
            projectId,
            intervalId: { in: completedIds },
            completedAt: { not: null },
          },
          select: { assigneeId: true, storyPoints: true, intervalId: true, archivedAt: true },
        });
        // userId → (intervalId → completed points in that sprint)
        const perMember = new Map<string, Map<string, number>>();
        for (const it of histItems) {
          if (!it.assigneeId || !countsInSprint(it, completedById.get(it.intervalId!)!)) continue;
          const byInterval = perMember.get(it.assigneeId) ?? new Map<string, number>();
          byInterval.set(
            it.intervalId!,
            (byInterval.get(it.intervalId!) ?? 0) + (it.storyPoints ?? 0),
          );
          perMember.set(it.assigneeId, byInterval);
        }
        for (const [userId, byInterval] of perMember) {
          const recent = completedIds.map((id) => byInterval.get(id) ?? 0);
          suggestions[userId] = suggestMemberCapacity(unit, recent);
        }
      }
    }

    return success({
      unit,
      goal: interval.goal ?? "",
      committed,
      // Both keyed by userId, both narrowed to the team's current members
      // (`committed` is the team's work, by the team rule above).
      current: scopedToTeam(current),
      suggestions: scopedToTeam(suggestions),
      defaultCapacity:
        unit === "points" ? DEFAULT_POINTS_CAPACITY : DEFAULT_HOURS_CAPACITY,
    });
  } catch (e) {
    return handleApiError(e);
  }
}
