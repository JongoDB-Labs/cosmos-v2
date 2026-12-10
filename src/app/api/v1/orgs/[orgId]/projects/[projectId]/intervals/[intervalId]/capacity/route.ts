import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requireProjectManage } from "@/lib/rbac/require-project-manage";
import { assertRefsInScope } from "@/lib/rbac/foreign-refs";
import { requireProjectRead, requireProjectVisible } from "@/lib/rbac/require-project-read";
import { Permission } from "@/lib/rbac/permissions";
import { success, handleApiError, readJsonBody } from "@/lib/api-helpers";
import { memberDisclosure, type MemberDisclosure } from "@/lib/members/scoped-roster.server";
import type { AuthContext } from "@/lib/rbac/check";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";

type RouteParams = { params: Promise<{ orgId: string; projectId: string; intervalId: string }> };

type CapacityRow = { userId: string; user: { id: string; displayName: string; email: string; avatarUrl: string | null } };

/**
 * Each row's person only inside the caller's roster ceiling, with an email only
 * for members:read, and the stored `data:` avatar swapped for a URL the browser
 * fetches once, where this caller can fetch it.
 */
async function disclose<T extends CapacityRow>(ctx: AuthContext, orgId: string, rows: T[], people: MemberDisclosure) {
  const shown = rows.filter((r) => people.inRoster(r.userId));
  const avatars = await avatarSrcs(ctx, orgId, shown.map((r) => r.user), { roster: people.roster });
  return shown.map(({ user, ...row }) => {
    const { email, ...rest } = withAvatar(user, avatars);
    return { ...row, user: people.emails ? { ...rest, email } : rest };
  });
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, projectId, intervalId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    await requireProjectRead(ctx, projectId, "SPRINT_READ");

    // The sprint must belong to the project the access check just passed:
    // matching on the interval id alone answered for any sprint, in any project.
    const capacities = await prisma.intervalCapacity.findMany({
      where: { intervalId, interval: { projectId, orgId: ctx.orgId } },
      include: {
        user: { select: { id: true, displayName: true, email: true, avatarUrl: true } },
      },
      orderBy: { user: { displayName: "asc" } },
    });

    return success(await disclose(ctx, orgId, capacities, await memberDisclosure(ctx)));
  } catch (e) {
    return handleApiError(e);
  }
}

const upsertSchema = z.object({
  entries: z.array(z.object({
    userId: z.string().uuid(),
    capacity: z.number().nonnegative(),
    notes: z.string().max(500).nullish(),
  })).min(0).max(100),
});

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, projectId, intervalId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    await requireProjectVisible(ctx, projectId);
    await requireProjectManage(ctx, projectId, Permission.SPRINT_UPDATE);

    const interval = await prisma.interval.findFirst({
      where: { id: intervalId, orgId: ctx.orgId, projectId },
    });
    if (!interval) return new Response("Interval not found", { status: 404 });

    const body = upsertSchema.parse(await readJsonBody(request));

    // Upsert each entry; remove entries not in the payload
    const userIds = body.entries.map((e) => e.userId);
    // Each person must be a current member of the org: a user id belongs to no
    // org, so the foreign key takes anyone's.
    await assertRefsInScope({ orgId: ctx.orgId }, { member: userIds });

    await prisma.$transaction([
      prisma.intervalCapacity.deleteMany({
        where: { intervalId, NOT: { userId: { in: userIds.length > 0 ? userIds : ["00000000-0000-0000-0000-000000000000"] } } },
      }),
      ...body.entries.map((e) =>
        prisma.intervalCapacity.upsert({
          where: { intervalId_userId: { intervalId, userId: e.userId } },
          create: { intervalId, userId: e.userId, capacity: e.capacity, notes: e.notes ?? "" },
          update: { capacity: e.capacity, notes: e.notes ?? "" },
        })
      ),
    ]);

    const updated = await prisma.intervalCapacity.findMany({
      where: { intervalId },
      include: {
        user: { select: { id: true, displayName: true, email: true, avatarUrl: true } },
      },
      orderBy: { user: { displayName: "asc" } },
    });

    return success(await disclose(ctx, orgId, updated, await memberDisclosure(ctx)));
  } catch (e) {
    return handleApiError(e);
  }
}
