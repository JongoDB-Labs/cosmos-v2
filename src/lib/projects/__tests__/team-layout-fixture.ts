// One shared Team layout fixture (USMCPO-58 1b), run through the three real
// callers of the resolver: the project root redirect, the slot page and the
// header. Each asserts the same Sprint board href, so the three cannot drift.
import type { LayoutBoard, LayoutTabsInput } from "../team-layout";
import type { TeamLayoutLoad } from "../team-layout.server";

export const FX_BASE = "/acme/projects/PROJ";
export const FX_ORG_ID = "11111111-1111-4111-8111-111111111111";
export const FX_PROJECT_ID = "22222222-2222-4222-8222-222222222222";
export const FX_TEAM_A = "aaaaaaaa-0000-4000-8000-00000000000a";
export const FX_TEAM_B = "bbbbbbbb-0000-4000-8000-00000000000b";

const board = (
  n: number,
  name: string,
  type: string,
  teamId: string | null,
  slug: string,
): LayoutBoard => ({ id: `0000000${n}-0000-4000-8000-000000000000`, name, type, slug, teamId, sortOrder: n });

export const FX_BOARDS = {
  sprintA: board(1, "Sprint A", "SCRUM", FX_TEAM_A, "sprint-a"),
  sprintB: board(2, "Sprint B", "SCRUM", FX_TEAM_B, "sprint-b"),
  sprintShared: board(3, "Sprint", "SCRUM", null, "sprint"),
  backlogA: board(4, "Backlog A", "BACKLOG", FX_TEAM_A, "backlog-a"),
  kanban: board(5, "Kanban", "KANBAN", null, "kanban"),
  dashboard: board(6, "Dashboard", "DASHBOARD", null, "dashboard"),
};

/** The header team is B, so the Sprint slot opens team B's board. */
export const FX_SPRINT_HREF = `${FX_BASE}/boards/sprint-b`;

export function fxTabsInput(over: Partial<LayoutTabsInput> = {}): LayoutTabsInput {
  return {
    base: FX_BASE,
    boards: Object.values(FX_BOARDS),
    enabledFeatures: ["goal", "kpi"],
    featureTabLabels: {},
    headerTeamId: FX_TEAM_B,
    layoutHiddenIds: [],
    layoutMoreOrder: [],
    defaults: { userDefaultTab: null, userDefaultBoardId: null, projectDefaultTab: null, projectDefaultBoardId: null },
    ...over,
  };
}

export function fxLoad(over: Partial<LayoutTabsInput> = {}): TeamLayoutLoad {
  const tabsInput = fxTabsInput(over);
  return {
    tabsInput,
    flags: { isProjectManager: false, canManageBoards: false, canCreateBoards: false, ownedBoardIds: [] },
    teams: [
      { id: FX_TEAM_A, name: "Team A" },
      { id: FX_TEAM_B, name: "Team B" },
    ],
    initialPrefs: {
      teamId: tabsInput.headerTeamId,
      standup: false,
      layoutHiddenIds: tabsInput.layoutHiddenIds,
      layoutMoreOrder: tabsInput.layoutMoreOrder,
    },
  };
}
