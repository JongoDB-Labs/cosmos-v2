import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { Permission, hasPermission } from "@/lib/rbac/permissions";
import { clientHost } from "./clients.server";

/** The live connections this person may see and end: their own, or with SECURITY_MANAGE the whole org's. */
export function visibleGrants(ctx: Pick<AuthContext, "orgId" | "userId" | "permissions">) {
  return {
    orgId: ctx.orgId, revokedAt: null, expiresAt: { gt: new Date() },
    ...(hasPermission(ctx.permissions, Permission.SECURITY_MANAGE) ? {} : { userId: ctx.userId }),
  };
}

export async function listGrantsFor(ctx: Pick<AuthContext, "orgId" | "userId" | "permissions">) {
  const rows = await prisma.oAuthGrant.findMany({
    where: visibleGrants(ctx),
    include: {
      client: { select: { name: true, clientId: true, registrationType: true } },
      user: { select: { displayName: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return rows.map((g) => ({
    id: g.id, clientName: g.client.name, clientHost: clientHost(g.client), userId: g.userId, userName: g.user.displayName,
    scopes: g.scopes, projectCount: g.projectIds.length,
    createdAt: g.createdAt.toISOString(), lastUsedAt: g.lastUsedAt?.toISOString() ?? null, expiresAt: g.expiresAt.toISOString(),
  }));
}
export type ConnectedApp = Awaited<ReturnType<typeof listGrantsFor>>[number];
