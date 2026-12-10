import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { mayUseChat, visibleChannelWhere } from "@/lib/chat/access";
import { success, created, handleApiError, readJsonBody } from "@/lib/api-helpers";
import { checkRateLimit } from "@/lib/rate-limit/guard";
import { logAudit } from "@/lib/audit";
import { getBus } from "@/lib/realtime/bus";
import { topics } from "@/lib/realtime/topics";
import { z } from "zod";
import { roleCountsFor } from "@/lib/rbac/key-role";
import { Permission, hasPermission } from "@/lib/rbac/permissions";
import { foreignRef } from "@/lib/rbac/foreign-refs";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";

type RouteParams = { params: Promise<{ orgId: string }> };

// ─── GET /channels — list channels the auth'd user can see ────────────────
export async function GET(_req: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });
    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    if (!mayUseChat(ctx)) return new Response("Forbidden", { status: 403 });

    // Membership alone doesn't list a channel whose project the caller can't
    // see (lib/chat/access.ts): it drops out of the sidebar until they can.
    const memberships = await prisma.chatChannelMember.findMany({
      where: { userId: ctx.userId, channel: { orgId, archivedAt: null, AND: [await visibleChannelWhere(ctx)] } },
      include: {
        channel: {
          select: {
            id: true,
            kind: true,
            name: true,
            slug: true,
            description: true,
            topic: true,
            isPrivate: true,
            isGeneral: true,
            projectId: true,
            dmKey: true,
            lastMessageAt: true,
            members: {
              select: { userId: true },
              take: 5,
            },
          },
        },
      },
      orderBy: [{ channel: { lastMessageAt: "desc" } }],
    });

    // Hydrate display names of DM/GROUP_DM participants for the sidebar.
    const dmUserIds = Array.from(
      new Set(
        memberships
          .filter((m) => m.channel.kind !== "CHANNEL")
          .flatMap((m) => m.channel.members.map((cm) => cm.userId))
          .filter((id) => id !== ctx.userId),
      ),
    );
    const dmUsers = dmUserIds.length
      ? await prisma.user.findMany({
          where: { id: { in: dmUserIds } },
          select: { id: true, displayName: true, avatarUrl: true },
        })
      : [];
    // Avatars are stored as `data:` URIs; send a URL the browser fetches once.
    const avatars = await avatarSrcs(ctx, orgId, dmUsers);
    const usersById = new Map(dmUsers.map((u) => [u.id, withAvatar(u, avatars)]));

    // A channel is manageable (rename / topic / archive) by org OWNER/ADMIN or a
    // channel ADMIN — and only real CHANNELs, never DMs. Surfaced so the client
    // can gate the channel-settings gear without a second round-trip.
    // A key's role counts only when its scopes grant CHAT_USE (lib/rbac/key-role.ts).
    const roleCounts = roleCountsFor(ctx, Permission.CHAT_USE);
    const orgIsAdmin = roleCounts && (ctx.orgRole === "OWNER" || ctx.orgRole === "ADMIN");

    const channels = memberships.map((m) => ({
      id: m.channel.id,
      kind: m.channel.kind,
      name: m.channel.name,
      slug: m.channel.slug,
      description: m.channel.description,
      topic: m.channel.topic,
      isPrivate: m.channel.isPrivate,
      isGeneral: m.channel.isGeneral,
      canManage:
        m.channel.kind === "CHANNEL" && roleCounts && (orgIsAdmin || m.role === "ADMIN"),
      projectId: m.channel.projectId,
      lastMessageAt: m.channel.lastMessageAt,
      notificationPref: m.notificationPref,
      lastReadMessageId: m.lastReadMessageId,
      otherParticipants:
        m.channel.kind === "CHANNEL"
          ? []
          : m.channel.members
              .filter((cm) => cm.userId !== ctx.userId)
              .map(
                (cm) =>
                  usersById.get(cm.userId) ?? {
                    id: cm.userId,
                    displayName: "User",
                    avatarUrl: null,
                  },
              ),
    }));

    return success({ channels });
  } catch (e) {
    return handleApiError(e);
  }
}

// ─── POST /channels — create a public channel ────────────────────────────
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

const createSchema = z.object({
  name: z.string().min(1).max(32),
  slug: z.string().regex(SLUG_RE).optional(),
  description: z.string().max(512).optional(),
  // Phase 2: private channels are fully supported.
  isPrivate: z.boolean().default(false),
  projectId: z.string().uuid().optional(),
  initialMemberIds: z.array(z.string().uuid()).max(50).default([]),
});

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });
    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    // Chat writes need CHAT_USE, as the Chat page itself does. An API key never
    // holds it (no scope grants it), so a key can't create channels or post.
    if (!hasPermission(ctx.permissions, Permission.CHAT_USE)) {
      return new Response("Forbidden", { status: 403 });
    }

    const limited = checkRateLimit(req, "chat.channel.create", ctx.userId, {
      capacity: 5,
      refillPerSecond: 0.2,
    });
    if (limited) return limited;

    const json = await readJsonBody(req, { orElse: null });
    const parsed = createSchema.safeParse(json);
    if (!parsed.success) {
      return new Response(
        JSON.stringify({ error: "invalid_input", details: parsed.error.flatten() }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }

    const data = parsed.data;
    const slug =
      data.slug ??
      data.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    if (!SLUG_RE.test(slug)) {
      return new Response(JSON.stringify({ error: "invalid_slug" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }

    // Verify initialMemberIds are all org members
    if (data.initialMemberIds.length > 0) {
      const present = await prisma.orgMember.count({
        where: { orgId, userId: { in: data.initialMemberIds } },
      });
      if (present !== data.initialMemberIds.length) {
        return new Response(JSON.stringify({ error: "members_not_in_org" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
    }

    // The project must be one of this org's that the creator can see: a
    // channel tied to a team-scoped project is that project's conversation.
    if (data.projectId) {
      if (await foreignRef(prisma, { orgId, viewer: ctx }, { project: data.projectId })) {
        return new Response(JSON.stringify({ error: "invalid_project" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
    }

    const initialMemberIds = Array.from(new Set([ctx.userId, ...data.initialMemberIds]));

    const channel = await prisma.$transaction(async (tx) => {
      const c = await tx.chatChannel.create({
        data: {
          orgId,
          kind: "CHANNEL",
          name: data.name,
          slug,
          description: data.description,
          isPrivate: data.isPrivate,
          isGeneral: false,
          projectId: data.projectId,
          createdById: ctx.userId,
        },
      });
      await tx.chatChannelMember.createMany({
        data: initialMemberIds.map((userId) => ({
          channelId: c.id,
          userId,
          role: userId === ctx.userId ? "ADMIN" : "MEMBER",
        })),
      });
      return c;
    });

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "chat.channel.created",
      entity: "chat_channel",
      entityId: channel.id,
      metadata: { name: channel.name, slug },
    });

    // Tell each new member to add this channel topic to their interest set.
    for (const userId of initialMemberIds) {
      void getBus().publish(topics.user(userId), "chat.channel.joined", { channelId: channel.id });
    }

    return created(channel);
  } catch (e) {
    return handleApiError(e);
  }
}
