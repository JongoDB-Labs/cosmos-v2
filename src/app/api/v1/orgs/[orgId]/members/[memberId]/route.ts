import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requirePermission } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import {
  HELD_WORK_ROLES,
  currentAccessRefusal,
  heldBeyondRole,
  orgRoleGrantRefusal,
} from "@/lib/rbac/grant-ceiling";
import { success, handleApiError, noContent, getIpAddress, readJsonBody } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { endMemberCredentialsIn } from "@/lib/members/credentials.server";
import { publishToOrg } from "@/lib/realtime/broker";
import { z } from "zod";
import { OrgRole } from "@prisma/client";
import { ProblemError } from "@/lib/openapi/problem";
import { escapeLike } from "@/lib/query/like";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";

const updateMemberSchema = z.object({
  role: z.nativeEnum(OrgRole),
});

const forbidden = (error: string) =>
  new Response(JSON.stringify({ error }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });

type RouteParams = { params: Promise<{ orgId: string; memberId: string }> };

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, memberId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.ORG_MANAGE_MEMBERS);

    const member = await prisma.orgMember.findUnique({
      where: { id: memberId },
      include: { workRoles: HELD_WORK_ROLES },
    });
    if (!member || member.orgId !== orgId) {
      return new Response("Not found", { status: 404 });
    }

    if (member.role === "OWNER" && ctx.orgRole !== "OWNER") {
      return new Response(
        JSON.stringify({ error: "Cannot modify the org owner" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
    // The ceiling on current role: the caller may change only a member whose
    // current access (role, stored override and work roles) they could have
    // granted. Otherwise a member who manages members through a work role could
    // demote an admin. The new role is checked below. See grant-ceiling.ts.
    const current = currentAccessRefusal(ctx, member.role, heldBeyondRole(member));
    if (current) return forbidden(current);

    const body = await readJsonBody(request);
    const data = updateMemberSchema.parse(body);

    // Only an OWNER may grant the OWNER role, and nobody may grant a role with
    // permissions beyond their own base permissions. Without the first, an ADMIN
    // holding ORG_MANAGE_MEMBERS could promote anyone (incl. themselves) to OWNER
    // and gain the OWNER-only bits (ORG_DELETE, ORG_MANAGE_BILLING). Without the
    // second, a member given ORG_MANAGE_MEMBERS by a work role could make
    // someone an ADMIN. One rule for every path; see grant-ceiling.ts.
    const refusal = orgRoleGrantRefusal(ctx, data.role);
    if (refusal) {
      return new Response(
        JSON.stringify({ error: refusal }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }

    // You can't change your own role (prevents self-promotion and self-lockout).
    if (member.userId === ctx.userId) {
      return new Response(
        JSON.stringify({ error: "You can't change your own role" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      // An org always keeps an owner. No one can change their own role (above),
      // so a single request can't demote the last one; but two owners demoting
      // each other at once could. Lock the org's owner rows first, always in the
      // same order so two requests can't deadlock: the second waits, then
      // counts after the first has landed.
      if (member.role === "OWNER" && data.role !== "OWNER") {
        await tx.$queryRaw`SELECT id FROM org_members WHERE org_id = ${orgId}::uuid AND role = 'OWNER' AND removed_at IS NULL ORDER BY id FOR UPDATE`;
        const otherOwners = await tx.orgMember.count({
          where: { orgId, role: "OWNER", removedAt: null, id: { not: memberId } },
        });
        if (otherOwners === 0) {
          throw new ProblemError(409, "conflict", "An organization needs at least one owner");
        }
      }
      return tx.orgMember.update({
        where: { id: memberId },
        data: { role: data.role },
        select: {
          id: true,
          orgId: true,
          userId: true,
          role: true,
          joinedAt: true,
          user: {
            select: { id: true, email: true, displayName: true, avatarUrl: true },
          },
        },
      });
    });

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "member.role_changed",
      entity: "org_member",
      entityId: memberId,
      metadata: { oldRole: member.role, newRole: data.role } as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    // Live-update the open members/roles views in this org (COSMOS-130).
    // Best-effort; org-scoped by the topic.
    try {
      publishToOrg(orgId, "member.updated", { orgId, memberId, role: data.role });
    } catch {
      /* never let a broker error break the update response */
    }

    // Avatars are stored as `data:` URIs; send a URL the browser fetches once.
    // After the transaction: the lookup uses its own connection.
    const avatars = await avatarSrcs(ctx, orgId, [updated.user]);
    return success({ ...updated, user: withAvatar(updated.user, avatars) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, memberId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.ORG_MANAGE_MEMBERS);

    const member = await prisma.orgMember.findUnique({
      where: { id: memberId },
      include: { workRoles: HELD_WORK_ROLES, user: { select: { email: true } } },
    });
    if (!member || member.orgId !== orgId) {
      return new Response("Not found", { status: 404 });
    }

    // You can't remove yourself (prevents self-lockout — mirrors the PUT guard).
    // Leaving an org is a separate, deliberate flow, not the admin members table.
    if (member.userId === ctx.userId) {
      return new Response(
        JSON.stringify({ error: "You can't remove yourself from the organization" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }

    if (member.role === "OWNER") {
      return new Response(
        JSON.stringify({ error: "Cannot remove the org owner" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
    // The ceiling on current role, as in PUT: remove only a member whose access
    // the caller could have granted. Removing them ends their work roles too, so
    // those count, against the same ceiling as taking a work role away directly:
    // the caller's base before the org's restrictions (grant-ceiling.ts).
    const current = currentAccessRefusal(ctx, member.role, heldBeyondRole(member));
    if (current) return forbidden(current);

    // Soft delete: the row is RETAINED so this person's comments, assignments and
    // audit trail stay attributable to a name instead of decaying to a bare id, and
    // so their project_members / org_member_work_roles rows (which cascade from this
    // one) are not destroyed. Reads filter `removedAt: null` by default in
    // src/lib/db/client.ts, so they stop counting as a member everywhere at once.
    //
    // Their API keys in this org are DELETED with it, and their calendar links
    // revoked, in one transaction. A removed member's keys and links already
    // stop working, but only because the membership is hidden: re-adding them,
    // or an SSO sign-in the identity provider still vouches for, clears
    // `removedAt` on this same row, and every key and link they ever made would
    // work again.
    //
    // Their invitations to this org end with it too, expired ones included
    // (resending revives one): accepting an invitation reinstates a removed
    // member, and one sent before the removal must not undo it. Matched as
    // acceptance matches them: the exact address, ignoring case.
    const invitationsEnded = await prisma.$transaction(async (tx) => {
      await tx.orgMember.update({
        where: { id: memberId },
        data: { removedAt: new Date() },
      });
      await endMemberCredentialsIn(tx, {
        orgId,
        userId: member.userId,
        memberId,
        actorUserId: ctx.userId,
        reason: "removed",
        ipAddress: getIpAddress(request),
      });
      const ended = await tx.invitation.deleteMany({
        where: { orgId, email: { equals: escapeLike(member.user.email), mode: "insensitive" } },
      });
      return ended.count;
    });
    // Nothing more goes to their Teams chat from this org (COSMOS-202 T2).
    await prisma.teamsConversation.deleteMany({ where: { orgId, userId: member.userId } });

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "member.removed",
      entity: "org_member",
      entityId: memberId,
      // The membership row survives, so nothing about it needs snapshotting here to
      // keep the removal reversible. `role` is recorded only so the event reads on its
      // own. The permission mask is deliberately NOT copied in — see the note on
      // OrgMember.permissions in prisma/schema.prisma.
      metadata: {
        targetUserId: member.userId,
        role: member.role,
        invitationsEnded: String(invitationsEnded),
      } as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    // Live-update the open members/roles views in this org (COSMOS-130).
    try {
      publishToOrg(orgId, "member.updated", { orgId, memberId, removed: true });
    } catch {
      /* never let a broker error break the delete response */
    }

    return noContent();
  } catch (error) {
    return handleApiError(error);
  }
}
