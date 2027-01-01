import type { Prisma } from "@prisma/client";
import { deleteMemberKeysIn } from "@/lib/auth/api-key-manage.server";
import { revokeMemberGrantsIn } from "@/lib/auth/oauth/grants.server";
import { revokeMemberCalendarFeedsIn } from "@/lib/calendar/feed-revoke.server";

/**
 * End every credential a member holds in an org that works without them
 * signing in: their API keys (deleted), their calendar links (revoked) and the
 * apps they connected (revoked).
 * Each is audited on their membership, inside `tx`, so the membership change
 * and the credentials it ends commit together.
 *
 * Removing a member calls this, and so does every path that reinstates one:
 * re-adding them (members POST) and an SSO sign-in the identity provider still
 * vouches for (completeSsoLogin). Reinstating clears `removedAt` on the same
 * row, so anything made before the removal would otherwise work again. A new
 * path that writes `removedAt` should call this too.
 *
 * It also ends their email notifications in that org: their choices and any
 * emails still waiting are deleted, so rejoining starts opted out. Callers
 * write the membership row first, then call this, which is the lock order the
 * email sender's last check relies on.
 */
export async function endMemberCredentialsIn(
  tx: Prisma.TransactionClient,
  p: Parameters<typeof deleteMemberKeysIn>[1],
): Promise<{ apiKeys: number; calendarFeeds: number; connectedApps: number }> {
  const apiKeys = await deleteMemberKeysIn(tx, p);
  const calendarFeeds = await revokeMemberCalendarFeedsIn(tx, p);
  const connectedApps = await revokeMemberGrantsIn(tx, p);
  await tx.emailNotifyPrefs.deleteMany({ where: { orgId: p.orgId, userId: p.userId } });
  await tx.emailNotifyOutbox.deleteMany({ where: { orgId: p.orgId, userId: p.userId } });
  return { apiKeys, calendarFeeds, connectedApps };
}
