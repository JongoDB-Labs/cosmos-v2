import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { isUuid } from "@/lib/ids";
import { ProblemError } from "@/lib/openapi/problem";
import type { TeamRoster } from "@/lib/query/env";
import { teamWorkItemWhere } from "@/lib/teams/item-teams";

import { TEAM_NOT_IN_PROJECT_MESSAGE } from "./team-messages";

export { TEAM_NOT_IN_PROJECT_MESSAGE };

/**
 * COSMOS-204: an item's team must be one of its own project's teams. The FK
 * only proves the team exists somewhere, so without this a crafted request
 * could file work under another project's (or another org's) team. Returns the
 * message to reject with, or null when the team is fine or being cleared.
 */
export async function teamProjectError(args: {
  projectId: string;
  teamId: string | null | undefined;
}): Promise<string | null> {
  if (!args.teamId) return null;
  const team = await prisma.team.findFirst({
    where: { id: args.teamId, projectId: args.projectId },
    select: { id: true },
  });
  return team ? null : TEAM_NOT_IN_PROJECT_MESSAGE;
}

/**
 * Every team in these projects, keyed by id, with its project and the user ids
 * on it: the roster half of the team rule (item-teams.ts), for code that asks
 * the database instead of filtering a board's list.
 *
 * Read the way the board's teams route reads it (team -> members -> project
 * member -> org member), current members only, exactly as on the board. A
 * person removed from the org is on no team, so an item left assigned to them
 * that names no team is no team's work until someone picks it up. The query
 * language and the board must give the same answer for the same rows.
 */
export async function loadTeamRosters(
  db: Pick<Prisma.TransactionClient, "team">,
  orgId: string,
  projectIds: string[],
): Promise<Map<string, TeamRoster>> {
  if (projectIds.length === 0) return new Map();
  const teams = await db.team.findMany({
    where: { orgId, projectId: { in: projectIds } },
    select: {
      id: true,
      projectId: true,
      members: {
        where: { projectMember: { orgMember: { removedAt: null } } },
        select: { projectMember: { select: { orgMember: { select: { userId: true } } } } },
      },
    },
  });
  return new Map(
    teams.map((t) => [
      t.id,
      {
        projectId: t.projectId,
        userIds: [...new Set(t.members.map((m) => m.projectMember.orgMember.userId))].sort(),
      },
    ]),
  );
}

/**
 * USMCPO-65: a team's WORK on the sprint ceremonies (Planning and Review), by
 * the same team rule as the board (`itemMatchesTeam`): items naming the team,
 * plus team-less items assigned to its current members. Also returns the
 * member ids, for the per-person halves (capacity, suggestions).
 *
 * null when no team is asked for ("All teams"). A malformed id is a 400. A
 * well-formed one that does not exist, or is another project's, matches
 * NOTHING: not `teamWorkItemWhere(teamId, [])`, which would still match old
 * items left pointing at that foreign team.
 */
export async function teamItemScope(
  db: Pick<Prisma.TransactionClient, "team">,
  projectId: string,
  teamId: string | null | undefined,
): Promise<{ memberUserIds: string[]; where: Prisma.WorkItemWhereInput } | null> {
  if (!teamId) return null;
  if (!isUuid(teamId)) throw new ProblemError(400, "invalid_request", "teamId isn't a valid id");
  const team = await db.team.findFirst({
    where: { id: teamId, projectId },
    select: {
      // Current members only: a removed person is on no team, and a nested
      // relation load does not pass through the removed-member extension.
      members: {
        where: { projectMember: { orgMember: { removedAt: null } } },
        select: { projectMember: { select: { orgMember: { select: { userId: true } } } } },
      },
    },
  });
  if (!team) return { memberUserIds: [], where: { id: { in: [] } } };
  const memberUserIds = [...new Set(team.members.map((m) => m.projectMember.orgMember.userId))];
  return { memberUserIds, where: teamWorkItemWhere(teamId, memberUserIds) };
}
