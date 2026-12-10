import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";

/**
 * Who uploaded a file, resolved for display.
 *
 * `Document.uploadedById` is a bare uuid with no foreign key, and that is correct:
 * the row has to outlive the account it names. A file uploaded three years ago must
 * still say who uploaded it after they leave, so a hard FK is wrong in both
 * directions — SetNull would erase the attribution, Restrict would make a departure
 * un-processable. The cost is that nothing joins, so a name has to be resolved here.
 */
export interface Uploader {
  id: string;
  displayName: string | null;
  avatarUrl: string | null;
}

/** Shown where the account behind an id no longer exists. Not "Unknown": the id IS
 *  known and auditable, it is the person who is gone, and saying so is the honest
 *  reading of a file uploaded by somebody who has since left. */
export const FORMER_MEMBER: Omit<Uploader, "id"> = {
  displayName: "Former member",
  avatarUrl: null,
};

/**
 * One batched lookup for every uploader on a page, mirroring how the activity feed
 * hydrates its actors. Never N+1: callers pass the whole page.
 *
 * Avatars are stored as `data:` URIs; each person's is swapped for a URL to the
 * avatar endpoint where this caller can fetch it (`avatarSrcs`), so a page of
 * files does not carry the same picture once per row.
 */
export async function uploadersByIds(
  ctx: AuthContext,
  orgId: string,
  ids: readonly string[],
): Promise<Map<string, Uploader>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, displayName: true, avatarUrl: true },
  });
  const avatars = await avatarSrcs(ctx, orgId, users);
  return new Map(users.map((u) => [u.id, withAvatar(u, avatars)]));
}

/**
 * Attach `uploadedBy` to a page of documents and drop the raw id from the response.
 *
 * The id is deliberately NOT returned: a list of user uuids is a roster, and this
 * route is readable by anyone who can read the org. The uploader object carries the
 * id for the rows the caller may already see a name for, which is the same exposure
 * the activity feed already has.
 */
export async function withUploaders<T extends { uploadedById: string }>(
  ctx: AuthContext,
  orgId: string,
  docs: readonly T[],
): Promise<Array<Omit<T, "uploadedById"> & { uploadedBy: Uploader }>> {
  const byId = await uploadersByIds(ctx, orgId, docs.map((d) => d.uploadedById));
  return docs.map((d) => {
    const { uploadedById, ...rest } = d;
    return {
      ...rest,
      uploadedBy: byId.get(uploadedById) ?? { id: uploadedById, ...FORMER_MEMBER },
    };
  });
}
