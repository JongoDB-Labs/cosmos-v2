import type { AuthContext } from "@/lib/rbac/check";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";

/**
 * What a deliverable response carries beside the row: its owner and its sprint.
 * The list, create and update routes share it, so a PATCH response can replace
 * a cached row without the sprint name disappearing from the table. The tracker
 * renders the sprint's NAME; `intervalId` alone would put a uuid on the screen.
 */
export const deliverableInclude = {
  ownerUser: { select: { id: true, displayName: true, avatarUrl: true } },
  interval: { select: { id: true, number: true, name: true } },
};

type Owner = { id: string; displayName: string; avatarUrl: string | null };

/**
 * The deliverables with each owner's stored `data:` avatar swapped for a URL to
 * the avatar endpoint, where this caller can fetch it (`avatarSrcs`). Call it
 * on what a route returns, after any write. Never throws: a failed lookup keeps
 * the stored value.
 */
export async function withOwnerAvatars<T extends { ownerUser: Owner | null }>(
  ctx: AuthContext,
  orgId: string,
  rows: T[],
): Promise<T[]> {
  const avatars = await avatarSrcs(ctx, orgId, rows.flatMap((d) => (d.ownerUser ? [d.ownerUser] : [])));
  return rows.map((d) => (d.ownerUser ? { ...d, ownerUser: withAvatar(d.ownerUser, avatars) } : d));
}
