// @vitest-environment node
//
// USMCPO-58 1b: the board affordances both project strips show, in one place.
// `canManageProject` (a manager of this project) and `canManageBoardsInProject`
// (org grant, or MANAGER/LEAD, never VIEWER) are their own tested helpers; this
// pins how they combine.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OrgRole } from "@prisma/client";
import { Permission } from "@/lib/rbac/permissions";

const { canManageProject, canManageBoardsInProject } = vi.hoisted(() => ({
  canManageProject: vi.fn(),
  canManageBoardsInProject: vi.fn(),
}));
vi.mock("@/lib/rbac/scope", () => ({ canManageProject }));
vi.mock("@/lib/rbac/project-role", () => ({ canManageBoardsInProject }));

import { boardManageFlags } from "./board-manage-flags.server";

const USER = "33333333-3333-4333-8333-333333333333";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const ctx = (permissions: bigint) =>
  ({ userId: USER, orgId: "o", orgRole: OrgRole.MEMBER, permissions, basePermissions: permissions, abacRules: [] }) as never;
const boards = [
  { id: "mine-dash", type: "DASHBOARD", ownerId: USER },
  { id: "mine-kanban", type: "KANBAN", ownerId: USER },
  { id: "theirs", type: "DASHBOARD", ownerId: "someone" },
];

beforeEach(() => vi.clearAllMocks());

describe("boardManageFlags", () => {
  it("a project manager manages and creates boards", async () => {
    canManageProject.mockResolvedValue(true);
    canManageBoardsInProject.mockResolvedValue(true);
    expect(await boardManageFlags(ctx(Permission.PROJECT_READ), PROJECT, boards)).toEqual({
      isProjectManager: true,
      canManageBoards: true,
      canCreateBoards: true,
      ownedBoardIds: ["mine-dash"],
    });
  });

  it("an org BOARD_DELETE holder with board rights here manages boards without being a manager", async () => {
    canManageProject.mockResolvedValue(false);
    canManageBoardsInProject.mockResolvedValue(true);
    const f = await boardManageFlags(ctx(Permission.BOARD_DELETE), PROJECT, []);
    expect(f).toEqual({ isProjectManager: false, canManageBoards: true, canCreateBoards: true, ownedBoardIds: [] });
  });

  it("a project VIEWER holding the org bit gets nothing (board rights refused here)", async () => {
    canManageProject.mockResolvedValue(false);
    canManageBoardsInProject.mockResolvedValue(false);
    const f = await boardManageFlags(ctx(Permission.BOARD_DELETE | Permission.BOARD_CREATE), PROJECT, boards);
    expect(f).toEqual({ isProjectManager: false, canManageBoards: false, canCreateBoards: false, ownedBoardIds: [] });
  });

  it("a board owner who may create boards owns only their own widget boards", async () => {
    canManageProject.mockResolvedValue(false);
    canManageBoardsInProject.mockResolvedValue(true);
    const f = await boardManageFlags(ctx(Permission.BOARD_CREATE), PROJECT, boards);
    expect(f).toEqual({ isProjectManager: false, canManageBoards: false, canCreateBoards: true, ownedBoardIds: ["mine-dash"] });
  });
});
