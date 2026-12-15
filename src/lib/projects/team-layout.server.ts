import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { narrowBoards } from "@/lib/rbac/board-access";
import { canReadInProject } from "@/lib/rbac/require-project-read";
import { cqlEnabled } from "@/lib/query/flag";
import { boardManageFlags, type BoardManageFlags } from "@/lib/boards/board-manage-flags.server";
import { ALL_TEAMS, resolveCeremonyTeam, type ViewerTeam } from "@/lib/teams/ceremony-team-scope";
import { isPlainObject, type LayoutBoard, type LayoutTabsInput, type TeamLayoutPrefs } from "./team-layout";

export interface TeamLayoutLoad {
  tabsInput: LayoutTabsInput;
  flags: BoardManageFlags;
  teams: { id: string; name: string }[];
  initialPrefs: TeamLayoutPrefs;
}

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strMap = (v: unknown): Record<string, string> | undefined =>
  isPlainObject(v) ? (v as Record<string, string>) : undefined;

/**
 * Everything the Team layout header, the root redirect and the slot page need,
 * for one viewer. Call it only when the switch is on, and only after the
 * caller's `canReadProject` check.
 */
export async function loadTeamLayoutInput(
  ctx: AuthContext,
  project: { id: string; enabledFeatures: string[]; settings: unknown },
  base: string,
): Promise<TeamLayoutLoad> {
  const projectId = project.id;
  const settings = isPlainObject(project.settings) ? project.settings : {};

  // Boards: the ones this viewer may see, and none without BOARD_READ (the
  // boards API refuses them, board-service.server.ts listBoards).
  const rows = await prisma.board.findMany({
    where: { projectId, orgId: ctx.orgId },
    orderBy: { sortOrder: "asc" },
    select: { id: true, name: true, type: true, slug: true, teamId: true, sortOrder: true, ownerId: true },
  });
  const visible = (await canReadInProject(ctx, projectId, "BOARD_READ"))
    ? await narrowBoards(ctx, projectId, rows)
    : [];
  const flags = await boardManageFlags(ctx, projectId, visible);
  // `ownerId` stops here: who made a board reaches the client only as `ownedBoardIds`.
  const boards: LayoutBoard[] = visible.map((b) => ({
    id: b.id,
    name: b.name,
    type: b.type,
    slug: b.slug,
    teamId: b.teamId,
    sortOrder: b.sortOrder,
  }));

  // The "Filters" tab comes with the org's query language switch.
  const org = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } });
  const enabledFeatures = cqlEnabled(org?.settings) ? [...project.enabledFeatures, "filters"] : project.enabledFeatures;

  // The viewer's prefs, with the project layout's shape guards.
  const userPrefs = await prisma.userPreferences.findUnique({
    where: { userId: ctx.userId },
    select: { tabPrefs: true, defaultBoardId: true },
  });
  const allTabPrefs = isPlainObject(userPrefs?.tabPrefs) ? userPrefs.tabPrefs : {};
  const tp = isPlainObject(allTabPrefs[projectId]) ? allTabPrefs[projectId] : {};

  const teams = await prisma.team.findMany({
    where: { projectId },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const memberships = await prisma.teamMember.findMany({
    where: { team: { projectId }, projectMember: { orgMember: { userId: ctx.userId, removedAt: null } } },
    select: { teamId: true, isLead: true },
  });
  const viewerTeams: ViewerTeam[] = memberships.flatMap((m) => {
    const team = teams.find((t) => t.id === m.teamId);
    return team ? [{ id: team.id, name: team.name, isLead: m.isLead }] : [];
  });

  // A saved team counts only if it is All teams or still one of this project's.
  const saved = str(tp.teamId);
  const selectedTeamId = saved === ALL_TEAMS || (saved && teams.some((t) => t.id === saved)) ? saved : null;
  const headerTeamId = resolveCeremonyTeam({ boardTeamId: null, selectedTeamId, viewerTeams }).teamId;

  // More starts from the manager's list (owner answer, 15 Dec): boards in the
  // project's `settings.hiddenBoardIds` ("Default Boards") start hidden in More
  // until this person saves their own `layoutHiddenIds`, which then wins. More
  // never writes the project's list.
  const savedHidden = strings(tp.layoutHiddenIds);
  const layoutHiddenIds = savedHidden ?? (strings(settings.hiddenBoardIds) ?? []).map((id) => `board:${id}`);
  const layoutMoreOrder = strings(tp.layoutMoreOrder) ?? [];

  const tabsInput: LayoutTabsInput = {
    base,
    boards,
    enabledFeatures,
    featureTabLabels: strMap(tp.featureTabLabels) ?? strMap(settings.featureTabLabels) ?? {},
    headerTeamId,
    layoutHiddenIds,
    layoutMoreOrder,
    defaults: {
      userDefaultTab: str(tp.defaultTab),
      userDefaultBoardId: str(userPrefs?.defaultBoardId),
      projectDefaultTab: str(settings.defaultTab),
      projectDefaultBoardId: str(settings.defaultBoardId),
    },
  };

  return {
    tabsInput,
    flags,
    teams,
    initialPrefs: { teamId: headerTeamId, standup: tp.standup === true, layoutHiddenIds, layoutMoreOrder },
  };
}
