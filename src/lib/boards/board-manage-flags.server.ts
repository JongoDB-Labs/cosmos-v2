import type { AuthContext } from "@/lib/rbac/check";
import { hasPermission, Permission } from "@/lib/rbac/permissions";
import { canManageProject } from "@/lib/rbac/scope";
import { canManageBoardsInProject } from "@/lib/rbac/project-role";
import { isOwnLayoutBoard } from "@/lib/rbac/board-ownership";

export interface BoardManageFlags {
  isProjectManager: boolean;
  /** May rename, delete and edit the layout of any board (org BOARD_DELETE with board rights, or project MANAGER). */
  canManageBoards: boolean;
  /** May create boards (org BOARD_CREATE or project MANAGER/LEAD). */
  canCreateBoards: boolean;
  /** Boards this person made and may still change (`canManageOwnBoard`'s rule). */
  ownedBoardIds: string[];
}

/**
 * The board affordances both project strips show, computed once on the server
 * (moved verbatim from the project layout so the old strip and the Team layout
 * header follow one rule).
 *
 * `visibleBoards` must already be narrowed to what this person may see.
 */
export async function boardManageFlags(
  ctx: AuthContext,
  projectId: string,
  visibleBoards: { id: string; type: string; ownerId: string | null }[],
): Promise<BoardManageFlags> {
  // Board create/delete inherit like everything else: an org grant holder OR a
  // manager of THIS project. A VIEWER/GUEST (no grant, not a manager) doesn't
  // see the create affordance at all (the POST would 403 anyway).
  const isProjectManager = await canManageProject(ctx, projectId);
  // Board affordances follow the PROJECT role too, so the strip matches what
  // the POST will actually allow: MANAGER/LEAD may, VIEWER may not, everyone
  // else falls back to their org grant.
  const mayManageBoards = await canManageBoardsInProject(ctx, projectId);
  const canManageBoards =
    (hasPermission(ctx.permissions, Permission.BOARD_DELETE) && mayManageBoards) || isProjectManager;
  const canCreateBoards = mayManageBoards;
  // `isOwnLayoutBoard` (you made it, and it is a widget board) AND the same
  // create gate `mayManageBoards` already answered for this project.
  const ownedBoardIds = mayManageBoards
    ? visibleBoards.filter((b) => isOwnLayoutBoard(b, ctx.userId)).map((b) => b.id)
    : [];
  return { isProjectManager, canManageBoards, canCreateBoards, ownedBoardIds };
}
