import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requirePermission } from "@/lib/rbac/check";
import { Permission, hasPermission } from "@/lib/rbac/permissions";
import { getVisibleProjectIds } from "@/lib/rbac/project-access";
import { memberDisclosure } from "@/lib/members/scoped-roster.server";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";
import { success, handleApiError, getIpAddress, noContent, readJsonBody } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { publishToOrg } from "@/lib/realtime/broker";
import { revalidateOrg } from "@/lib/cache/queries";
import { isReservedSlug } from "@/lib/org/reserved-slugs";
import { logoUrlSchema } from "@/lib/security/image-url";
import { z } from "zod";

export const updateOrgSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  // Renaming the slug changes the workspace URL — same format rules as
  // creation. Uniqueness + reserved-word checks happen below.
  slug: z
    .string()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  logoUrl: logoUrlSchema,
  themePrimary: z.string().nullable().optional(),
  themeMode: z.string().nullable().optional(),
});

/**
 * Org settings are not written here. Each settings section has its own route,
 * gated by the permission for that section (finance, workflow, integrations and
 * so on), and the logo's storage location is written only by the logo upload
 * route. A `settings` object here replaced all of them at once under
 * ORG_UPDATE, so it is refused rather than ignored: a caller that sends it
 * learns it was not saved.
 */
const SETTINGS_REFUSED =
  "Organization settings can't be changed here. Use the settings page for that section.";

type RouteParams = { params: Promise<{ orgId: string }> };

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const found = await prisma.organization.findUnique({ where: { id: orgId }, select: { slug: true } });
    if (!found) return new Response("Not found", { status: 404 });

    // This handler used to answer without authenticating anyone: the proxy lets
    // any `Bearer cosmos_…` header through so the route can judge the key, and
    // nothing here judged it, so a made-up token read every member's email.
    const ctx = await getAuthContext(found.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.ORG_READ);

    // NOTE: OrgMember.permissions is a mask, so members are projected through a
    // select that excludes it.
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      include: {
        members: {
          // A nested relation load does not pass through the removed-member extension
          // in src/lib/db/client.ts, so the filter is written out here.
          where: { removedAt: null },
          select: {
            id: true,
            role: true,
            joinedAt: true,
            user: {
              select: { id: true, email: true, displayName: true, avatarUrl: true },
            },
          },
        },
        projects: {
          where: { archived: false },
          select: { id: true, name: true, key: true },
        },
      },
    });
    if (!org) return new Response("Not found", { status: 404 });

    // The same cuts the dedicated endpoints make: projects the caller can see
    // (team scoping and a key's project ceiling), members inside a key's roster
    // ceiling, emails only to a session or a key holding members:read, and
    // settings only to whoever may change them.
    const visible = await getVisibleProjectIds(ctx, org.projects.map((p) => p.id));
    const people = await memberDisclosure(ctx);
    const { settings, dbConnectionId, members, projects, ...rest } = org;
    const shown = members.filter((m) => people.inRoster(m.user.id));
    // Avatars are stored as `data:` URIs; send a URL the browser fetches once.
    const avatars = await avatarSrcs(ctx, orgId, shown.map((m) => m.user), { roster: people.roster });
    return success({
      ...rest,
      ...(hasPermission(ctx.permissions, Permission.ORG_UPDATE) && { settings, dbConnectionId }),
      members: shown.map((m) => {
        const user = withAvatar(m.user, avatars);
        return {
          ...m,
          user: people.emails ? user : { id: user.id, displayName: user.displayName, avatarUrl: user.avatarUrl },
        };
      }),
      projects: projects.filter((p) => visible.has(p.id)),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.ORG_UPDATE);

    const body = await readJsonBody(request);
    if (body && typeof body === "object" && "settings" in body) {
      return Response.json({ error: SETTINGS_REFUSED }, { status: 400 });
    }
    const data = updateOrgSchema.parse(body);

    // Slug rename: validate it's free and not a reserved route segment before
    // we change the workspace URL. Only act when it actually differs.
    const slugChanged = data.slug !== undefined && data.slug !== org.slug;
    if (slugChanged) {
      const slug = data.slug!;
      if (isReservedSlug(slug)) {
        return Response.json(
          { error: "That URL is reserved. Pick a different one." },
          { status: 409 },
        );
      }
      const taken = await prisma.organization.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (taken && taken.id !== orgId) {
        return Response.json(
          { error: "That URL is already taken." },
          { status: 409 },
        );
      }
    }

    const updated = await prisma.organization.update({
      where: { id: orgId },
      data: {
        name: data.name,
        slug: slugChanged ? data.slug : undefined,
        logoUrl: data.logoUrl,
        themePrimary: data.themePrimary,
        themeMode: data.themeMode,
      },
    });

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "org.updated",
      entity: "organization",
      entityId: orgId,
      metadata: data as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    // Bust the cached org row (name/plan/theme) so dashboard headers see
    // updates on next render. On a slug rename, expire BOTH the old and new
    // slug tags — getOrgBySlug is keyed on the slug.
    revalidateOrg({ id: orgId, slug: org.slug });
    if (slugChanged) revalidateOrg({ slug: data.slug });

    // Live-update every open settings view in this org (COSMOS-130). Best-effort:
    // a broker failure must never break the save. Org-scoped by the topic.
    try {
      publishToOrg(orgId, "settings.updated", { orgId, section: "org" });
    } catch {
      /* never let a broker error break the update response */
    }

    return success(updated);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.ORG_DELETE);

    // Defense-in-depth against an accidental/forged delete: the caller must
    // echo the exact org name (the UI requires typing it). Origin-CSRF is
    // already enforced in middleware; this is the second, intentional gate.
    const body = await readJsonBody(request, { orElse: {} });
    const confirmName =
      body && typeof body === "object" ? (body as { confirmName?: unknown }).confirmName : undefined;
    if (confirmName !== org.name) {
      return Response.json(
        { error: "Type the organization name exactly to confirm deletion." },
        { status: 400 },
      );
    }

    // Snapshot for the audit trail BEFORE the cascade wipes the membership.
    const memberCount = await prisma.orgMember.count({ where: { orgId } });

    // Hard delete cascades every org-scoped row. AuditLog has no FK to the org
    // (scalar orgId), so this record survives the deletion as the tombstone.
    await prisma.organization.delete({ where: { id: orgId } });

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "org.deleted",
      entity: "organization",
      entityId: orgId,
      metadata: {
        name: org.name,
        slug: org.slug,
        plan: org.plan,
        memberCount,
      },
      ipAddress: getIpAddress(request),
    });

    revalidateOrg({ id: orgId, slug: org.slug });

    return noContent();
  } catch (error) {
    return handleApiError(error);
  }
}
