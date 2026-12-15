// @vitest-environment node
//
// USMCPO-58 1b: the Team layout loader. Which boards a viewer gets (the real
// `narrowBoards`, with the roster mocked), which team the header starts on
// (`resolveCeremonyTeam`), and where More starts (the manager's list until the
// viewer saves their own).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OrgRole } from "@prisma/client";
import { Permission } from "@/lib/rbac/permissions";

const { prisma, teamIdsForActor, canManageProject, canManageBoardsInProject, canReadInProject } = vi.hoisted(() => ({
  prisma: {
    board: { findMany: vi.fn() },
    organization: { findUnique: vi.fn() },
    userPreferences: { findUnique: vi.fn() },
    team: { findMany: vi.fn() },
    teamMember: { findMany: vi.fn() },
  },
  teamIdsForActor: vi.fn(),
  canManageProject: vi.fn(),
  canManageBoardsInProject: vi.fn(),
  canReadInProject: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/rbac/team-membership", () => ({ teamIdsForActor }));
vi.mock("@/lib/rbac/scope", () => ({ canManageProject }));
vi.mock("@/lib/rbac/project-role", () => ({ canManageBoardsInProject }));
vi.mock("@/lib/rbac/require-project-read", () => ({ canReadInProject }));

import { loadTeamLayoutInput } from "./team-layout.server";
import { ALL_TEAMS } from "@/lib/teams/ceremony-team-scope";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";
const BASE = "/acme/projects/PROJ";

const ctx = {
  userId: USER,
  orgId: ORG,
  orgRole: OrgRole.MEMBER,
  permissions: Permission.PROJECT_READ | Permission.BOARD_READ,
  basePermissions: Permission.PROJECT_READ | Permission.BOARD_READ,
  abacRules: [],
} as never;

const row = (id: string, type: string, teamId: string | null, sortOrder: number, ownerId: string | null = null) => ({
  id,
  name: `${type} ${id}`,
  type,
  slug: null,
  teamId,
  sortOrder,
  ownerId,
});
const SHARED = "00000000-0000-4000-8000-000000000001";
const ON_A = "00000000-0000-4000-8000-000000000002";
const ON_C = "00000000-0000-4000-8000-000000000003";

function project(settings: Record<string, unknown> = {}) {
  return { id: PROJECT, enabledFeatures: ["goal"], settings: { teamLayout: true, ...settings } };
}
function prefs(tp: Record<string, unknown>, defaultBoardId: string | null = null) {
  prisma.userPreferences.findUnique.mockResolvedValue({ tabPrefs: { [PROJECT]: tp }, defaultBoardId });
}
function memberOf(...rows: { teamId: string; isLead: boolean }[]) {
  prisma.teamMember.findMany.mockResolvedValue(rows);
}
const load = (settings?: Record<string, unknown>) => loadTeamLayoutInput(ctx, project(settings), BASE);

beforeEach(() => {
  vi.clearAllMocks();
  prisma.board.findMany.mockResolvedValue([row(SHARED, "SCRUM", null, 0), row(ON_A, "SCRUM", A, 1), row(ON_C, "KANBAN", C, 2)]);
  prisma.organization.findUnique.mockResolvedValue({ settings: {} });
  prisma.userPreferences.findUnique.mockResolvedValue(null);
  prisma.team.findMany.mockResolvedValue([
    { id: A, name: "Alpha" },
    { id: B, name: "Bravo" },
    { id: C, name: "Charlie" },
  ]);
  memberOf();
  teamIdsForActor.mockResolvedValue([A]);
  canManageProject.mockResolvedValue(false);
  canManageBoardsInProject.mockResolvedValue(false);
  canReadInProject.mockResolvedValue(true);
});

describe("loadTeamLayoutInput: boards", () => {
  it("a board locked to a team the viewer is not on is absent (real narrowBoards, roster mocked)", async () => {
    const { tabsInput } = await load();
    expect(tabsInput.boards.map((b) => b.id)).toEqual([SHARED, ON_A]);
  });

  it("without BOARD_READ the viewer gets no boards", async () => {
    canReadInProject.mockResolvedValue(false);
    const { tabsInput } = await load();
    expect(tabsInput.boards).toEqual([]);
    expect(canReadInProject).toHaveBeenCalledWith(ctx, PROJECT, "BOARD_READ");
  });

  it("tabsInput.boards carries no ownerId", async () => {
    prisma.board.findMany.mockResolvedValue([row(SHARED, "DASHBOARD", null, 0, USER)]);
    canManageBoardsInProject.mockResolvedValue(true);
    const { tabsInput, flags } = await load();
    expect(tabsInput.boards).toHaveLength(1);
    expect(Object.keys(tabsInput.boards[0])).not.toContain("ownerId");
    // ...while who made it still reaches the flags as a yes/no.
    expect(flags.ownedBoardIds).toEqual([SHARED]);
  });

  it("adds the Filters feature when the org's query language is on, not when it is off", async () => {
    expect((await load()).tabsInput.enabledFeatures).toEqual(["goal", "filters"]);
    prisma.organization.findUnique.mockResolvedValue({ settings: { cql: { enabled: false } } });
    expect((await load()).tabsInput.enabledFeatures).toEqual(["goal"]);
  });
});

describe("loadTeamLayoutInput: header team", () => {
  it("a saved team that is not in the project falls back to the default", async () => {
    prefs({ teamId: "99999999-9999-4999-8999-999999999999" });
    memberOf({ teamId: A, isLead: true });
    expect((await load()).tabsInput.headerTeamId).toBe(A);
  });

  it("a saved non-uuid string other than All teams falls back to the default", async () => {
    prefs({ teamId: "nonsense" });
    memberOf({ teamId: B, isLead: false });
    expect((await load()).tabsInput.headerTeamId).toBe(B);
  });

  it("saved All teams → null", async () => {
    prefs({ teamId: ALL_TEAMS });
    memberOf({ teamId: A, isLead: true });
    const l = await load();
    expect(l.tabsInput.headerTeamId).toBeNull();
    expect(l.initialPrefs.teamId).toBeNull();
  });

  it("a saved team of this project wins", async () => {
    prefs({ teamId: C });
    memberOf({ teamId: A, isLead: true });
    expect((await load()).tabsInput.headerTeamId).toBe(C);
  });

  it("the one team led", async () => {
    memberOf({ teamId: A, isLead: false }, { teamId: B, isLead: true });
    expect((await load()).tabsInput.headerTeamId).toBe(B);
  });

  it("no lead and a single membership: that team", async () => {
    memberOf({ teamId: A, isLead: false });
    expect((await load()).tabsInput.headerTeamId).toBe(A);
  });

  it("two led teams: All teams", async () => {
    memberOf({ teamId: A, isLead: true }, { teamId: B, isLead: true });
    expect((await load()).tabsInput.headerTeamId).toBeNull();
  });

  it("asks for current memberships only (removedAt: null)", async () => {
    await load();
    expect(prisma.teamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { team: { projectId: PROJECT }, projectMember: { orgMember: { userId: USER, removedAt: null } } },
      }),
    );
  });
});

describe("loadTeamLayoutInput: prefs and defaults", () => {
  it("reads the viewer's More lists, standup and defaults; labels user over project", async () => {
    prefs(
      { layoutHiddenIds: ["board:x"], layoutMoreOrder: ["feature:kpi"], standup: true, defaultTab: "feature:goal", featureTabLabels: { goal: "Mine" } },
      ON_A,
    );
    const l = await load({ defaultTab: `board:${SHARED}`, defaultBoardId: SHARED, featureTabLabels: { goal: "Project" } });
    expect(l.initialPrefs).toEqual({ teamId: null, standup: true, layoutHiddenIds: ["board:x"], layoutMoreOrder: ["feature:kpi"] });
    expect(l.tabsInput.defaults).toEqual({
      userDefaultTab: "feature:goal",
      userDefaultBoardId: ON_A,
      projectDefaultTab: `board:${SHARED}`,
      projectDefaultBoardId: SHARED,
    });
    expect(l.tabsInput.featureTabLabels).toEqual({ goal: "Mine" });
  });

  it("garbage prefs read as empty", async () => {
    prisma.userPreferences.findUnique.mockResolvedValue({ tabPrefs: { [PROJECT]: ["nope"] }, defaultBoardId: null });
    const l = await load();
    expect(l.initialPrefs).toEqual({ teamId: null, standup: false, layoutHiddenIds: [], layoutMoreOrder: [] });
  });

  // Owner answer (Noa, 15 Dec): More starts from the manager's list.
  describe("More starts from the manager's list", () => {
    it("boards in the project's hiddenBoardIds start hidden in More", async () => {
      const l = await load({ hiddenBoardIds: [SHARED, ON_A] });
      expect(l.initialPrefs.layoutHiddenIds).toEqual([`board:${SHARED}`, `board:${ON_A}`]);
      expect(l.tabsInput.layoutHiddenIds).toEqual([`board:${SHARED}`, `board:${ON_A}`]);
    });

    it("the viewer's own saved layoutHiddenIds wins once saved, even when empty", async () => {
      prefs({ layoutHiddenIds: [] });
      expect((await load({ hiddenBoardIds: [SHARED] })).initialPrefs.layoutHiddenIds).toEqual([]);
      prefs({ layoutHiddenIds: [`board:${ON_A}`] });
      expect((await load({ hiddenBoardIds: [SHARED] })).initialPrefs.layoutHiddenIds).toEqual([`board:${ON_A}`]);
    });

    it("the viewer's OLD strip hiddenBoardIds is not used", async () => {
      prefs({ hiddenBoardIds: [ON_A] });
      expect((await load()).initialPrefs.layoutHiddenIds).toEqual([]);
    });

    it("non-string entries in the manager's list are ignored", async () => {
      expect((await load({ hiddenBoardIds: [SHARED, 7, null] })).initialPrefs.layoutHiddenIds).toEqual([`board:${SHARED}`]);
    });
  });
});
