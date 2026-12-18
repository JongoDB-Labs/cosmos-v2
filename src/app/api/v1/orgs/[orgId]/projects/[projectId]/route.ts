import { NextRequest } from "next/server";
import { withStatusCategories } from "@/lib/workflow/column-categories.server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { inKeyProjectScope, requirePermission } from "@/lib/rbac/check";
import { requireProjectRead, requireProjectVisible } from "@/lib/rbac/require-project-read";
import { Permission } from "@/lib/rbac/permissions";
import { canManageProject } from "@/lib/rbac/scope";
import { requireProjectManage } from "@/lib/rbac/require-project-manage";
import { assertRefsInScope } from "@/lib/rbac/foreign-refs";
import { noContent, handleApiError, getIpAddress } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { revalidateOrgProjects } from "@/lib/cache/queries";
import { Prisma } from "@prisma/client";
import { isToggleableFeature } from "@/lib/project-features";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { problem } from "@/lib/openapi/problem";
import {
  movedToOf,
  sameProjectId,
  withoutMovedTo,
  PROJECT_MOVED_DELETE_TEXT,
  PROJECT_MOVED_TARGET_DELETE_TEXT,
} from "@/lib/projects/moved";
import { orgContext } from "@/lib/openapi/org-context";
import { getProject, updateProject } from "./route.contract";
import { boardForReader } from "@/lib/boards/board-dto";
import { avatarSrcs, withAvatar } from "@/lib/users/avatar-srcs.server";
import { isPlainObject } from "@/lib/projects/team-layout";
import { isDeepStrictEqual } from "node:util";

// Project features that drive the optional board tabs (see board-tabs.tsx).
// Toggleable from Project Settings; validated here so only known flags persist.
// The list itself lives in @/lib/project-features so the settings UI and the org
// template editor validate against the same keys this route accepts — three
// hand-synced copies is what let "risk"/"decision"/"meeting_note" ship.
export { TOGGLEABLE_FEATURES } from "@/lib/project-features";

// `status` used to live in this JSON blob. The migration moved it to a column
// and removed the key; a client still round-tripping an old settings object
// would otherwise put it straight back, leaving a stale string sitting next to
// the column that superseded it. Dropped on write rather than rejected, since
// the caller is echoing what we once gave it, not asking for anything.
function stripLegacyKeys(settings: Record<string, unknown>): Record<string, unknown> {
  if (!("status" in settings)) return settings;
  const rest = { ...settings };
  delete rest.status;
  return rest;
}

type RouteParams = { params: Promise<{ orgId: string; projectId: string }> };

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getProject);
    const { params: { orgId, projectId } } = await parseRequest(getProject, request, params);
    await requireProjectRead(ctx, projectId, "PROJECT_READ");

    const project = await prisma.project.findFirst({
      where: { id: projectId, orgId },
      include: {
        boards: {
          include: { columns: { orderBy: { sortOrder: "asc" } } },
          orderBy: { sortOrder: "asc" },
        },
        intervals: { orderBy: { number: "desc" } },
        // Current members only: a nested relation load does not pass through the
        // removed-member extension in src/lib/db/client.ts, so the filter is
        // written out here, and in the count below.
        members: {
          where: { orgMember: { removedAt: null } },
          include: {
            orgMember: {
              select: {
                id: true,
                role: true,
                user: {
                  select: { id: true, email: true, displayName: true, avatarUrl: true },
                },
              },
            },
          },
        },
        _count: { select: { boards: true, intervals: true, members: { where: { orgMember: { removedAt: null } } } } },
      },
    });

    if (!project) return problem(404, "not_found", undefined, { request });

    // Each status column's category is its status's (column-categories.server.ts).
    const boards = (await withStatusCategories(prisma, projectId, project.boards)).map((b) =>
      boardForReader(b, ctx.userId),
    );
    // Avatars are stored as `data:` URIs; send a URL the browser fetches once.
    const avatars = await avatarSrcs(ctx, orgId, project.members.map((m) => m.orgMember.user));
    const members = project.members.map((m) => ({
      ...m,
      orgMember: { ...m.orgMember, user: withAvatar(m.orgMember.user, avatars) },
    }));
    return respond(getProject, 200, { ...project, boards, members }, { ctx });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, updateProject);
    const { params: { orgId, projectId }, body } = await parseRequest(updateProject, request, params);
    // Visibility first: a team-scoped project is closed to non-members, and a
    // project-scoped key reaches only its projects, whatever bit or standing
    // the caller has. Then the inheriting authority: an org-wide
    // PROJECT_UPDATE holder OR a MANAGER of THIS project may edit it, so a
    // project-admin can run their own project without org-wide grants.
    // `requireProjectManage` applies the key ceiling again before either.
    await requireProjectVisible(ctx, projectId);
    await requireProjectManage(ctx, projectId, Permission.PROJECT_UPDATE);

    const existing = await prisma.project.findFirst({ where: { id: projectId, orgId } });
    if (!existing) return problem(404, "not_found", undefined, { request });

    const data = {
      ...body,
      // Keep only the known toggleable features; see the contract.
      ...(body.enabledFeatures && { enabledFeatures: body.enabledFeatures.filter(isToggleableFeature) }),
    };

    // The client and the link types must be this org's (a type may be built in).
    await assertRefsInScope(
      { orgId },
      { client: data.clientId, workItemType: [data.krLinkTypeId, data.objectiveLinkTypeId] },
    );

    // teamScopedAccess needs MORE than the gate above. That gate admits an
    // org-wide PROJECT_UPDATE holder, but this flag decides who can SEE the
    // project — flipping it on can hide a live project from everyone who is not
    // a member. Restrict it to the people who administer this project.
    if (data.teamScopedAccess !== undefined && !(await canManageProject(ctx, projectId, Permission.PROJECT_MANAGE))) {
      return problem(403, "forbidden", "Only a project manager or org admin can change who this project is visible to.", { request });
    }

    // eventVisibility takes the SAME gate, and for the mirror-image reason.
    // `teamScopedAccess` can hide a project from non-members; this one can
    // expose a project's whole calendar to every member of the org. Both are
    // decisions about audience, so both belong to whoever administers the
    // project rather than to any org-wide PROJECT_UPDATE holder.
    if (data.eventVisibility !== undefined && !(await canManageProject(ctx, projectId, Permission.PROJECT_MANAGE))) {
      return problem(403, "forbidden", "Only a project manager or org admin can change who this project's calendar is visible to.", { request });
    }

    // Team layout (USMCPO-58) changes how the whole project is laid out for
    // everyone, so it takes the same project-manager gate as the two above,
    // and an API key can never change it, even if a future scope grants
    // PROJECT_MANAGE. Sending back the stored value unchanged (a client
    // round-tripping the whole settings object) is not a change: it is
    // dropped, never refused and never written. So a non-manager's PUT can
    // never write the key, and a non-manager's stale echo can never flip it
    // back. A manager's stale value is not an echo: it is written.
    // `movedTo` is written only by the move script (src/lib/projects/moved.ts):
    // dropped here, silently, so a save can't add, change or clear it. The
    // merge below keeps the stored value, as it keeps every key not sent.
    const settingsIn = data.settings ? withoutMovedTo({ ...data.settings }) : undefined;
    if (settingsIn && Object.hasOwn(settingsIn, "teamLayout")) {
      const next = settingsIn.teamLayout;
      const storedRaw = isPlainObject(existing.settings) ? existing.settings.teamLayout : undefined;
      const isEcho = isDeepStrictEqual(next, storedRaw) || (next === false && storedRaw === undefined);
      if (!isEcho) {
        if (ctx.isApiKey || !(await canManageProject(ctx, projectId, Permission.PROJECT_MANAGE))) {
          return problem(403, "forbidden", "Only a project manager or org admin can turn Team layout on or off.", { request });
        }
        if (typeof next !== "boolean") {
          return problem(400, "invalid_request", "teamLayout must be true or false.", { request });
        }
      } else {
        delete settingsIn.teamLayout;
      }
    }

    if (data.number && data.number !== existing.number) {
      const taken = await prisma.project.findFirst({ where: { orgId, number: data.number, id: { not: projectId } }, select: { id: true } });
      if (taken) return problem(409, "conflict", "Project number already exists", { request });
    }

    const projectData = {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.description !== undefined && { description: data.description ?? "" }),
      ...(data.clientId !== undefined && { clientId: data.clientId }),
      ...(data.status !== undefined && { status: data.status }),
      ...(data.archived !== undefined && { archived: data.archived }),
      ...(data.enabledFeatures !== undefined && { enabledFeatures: data.enabledFeatures }),
      ...(data.krLinkTypeId !== undefined && { krLinkTypeId: data.krLinkTypeId }),
      ...(data.objectiveLinkTypeId !== undefined && {
        objectiveLinkTypeId: data.objectiveLinkTypeId,
      }),
      ...(data.teamScopedAccess !== undefined && { teamScopedAccess: data.teamScopedAccess }),
      ...(data.eventVisibility !== undefined && { eventVisibility: data.eventVisibility }),
      ...(data.number !== undefined && { number: data.number }),
    };
    const include = {
      _count: { select: { boards: true, intervals: true, members: { where: { orgMember: { removedAt: null } } } } },
    } satisfies Prisma.ProjectInclude;

    let updated;
    if (data.settings === undefined && data.disabledBoardTypes === undefined) {
      updated = await prisma.project.update({ where: { id: projectId }, data: projectData, include });
    } else {
      // MERGE settings (don't clobber): a partial patch like
      // `{ settings: { defaultBoardId } }` keeps every other setting intact.
      // The merge runs IN the database, in one statement, so a key another
      // caller wrote after our read above is kept rather than overwritten
      // with our stale copy. Top-level merge, right side wins, like the old
      // JS spread; a stored `status` goes (see stripLegacyKeys); stored
      // settings that are not an object are treated as `{}`.
      const patch = stripLegacyKeys({
        ...settingsIn,
        ...(data.disabledBoardTypes !== undefined && { disabledBoardTypes: data.disabledBoardTypes }),
      });
      // One transaction: if the second step fails (a number clash, say) the
      // merge is rolled back. Limits: 10 s to start, 30 s in all (Prisma's
      // batch defaults are 2 s / 5 s), the same as the work-item batch
      // commit. A save still running after 30 s is rolled back and the caller
      // gets a 503 (handleApiError) once its current statement ends: a
      // statement waiting on a row lock is not cut short.
      [, updated] = await prisma.$transaction(
        [
          prisma.$executeRaw(Prisma.sql`
            UPDATE projects
               SET settings = (COALESCE(CASE WHEN jsonb_typeof(settings) = 'object' THEN settings END, '{}'::jsonb) - 'status')
                              || ${JSON.stringify(patch)}::jsonb
             WHERE id = ${projectId}::uuid AND org_id = ${orgId}::uuid`),
          // Written by Prisma, not now() in SQL: updated_at is a timestamp
          // without time zone, and Prisma writes it in UTC, as before.
          prisma.project.update({ where: { id: projectId }, data: { ...projectData, updatedAt: new Date() }, include }),
        ],
        { maxWait: 10_000, timeout: 30_000 },
      );
    }

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "project.updated",
      entity: "project",
      entityId: projectId,
      metadata: { changes: Object.keys(data).join(", ") } as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    // Name change or archive toggle both affect the cached project list.
    revalidateOrgProjects(orgId);

    return respond(updateProject, 200, updated);
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, projectId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return problem(404, "not_found", undefined, { request });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return problem(401, "unauthorized", undefined, { request });
    await requireProjectVisible(ctx, projectId);
    requirePermission(ctx, Permission.PROJECT_DELETE);
    // A project-scoped key can't delete a project outside its scope.
    if (!inKeyProjectScope(ctx, projectId)) return problem(403, "forbidden", "Access denied by policy", { request });

    const found = await prisma.project.findFirst({ where: { id: projectId, orgId }, select: { id: true } });
    if (!found) return problem(404, "not_found", undefined, { request });

    // Read and delete in one transaction, the row locked, so the move script
    // can't write the marker in between: if it is writing it right now, the
    // read waits and then sees it. A moved project can't be deleted, because
    // its old ticket ids point into another project. Nor can the project the
    // tickets moved into: that would delete the moved tickets and leave the
    // old project unable to take tickets or be deleted.
    // Limits: 10 s to start, as the settings save; 120 s in all, because a
    // large project's delete cascades (Prisma's defaults are 2 s / 5 s).
    const outcome = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ settings: unknown; name: string; key: string }[]>(Prisma.sql`
          SELECT settings, name, key FROM projects
           WHERE id = ${projectId}::uuid AND org_id = ${orgId}::uuid
             FOR UPDATE`);
        const row = rows[0];
        if (!row) return { gone: true as const };
        if (movedToOf(row.settings)) return { moved: true as const };
        const pointing = await tx.$queryRaw<{ settings: unknown }[]>(Prisma.sql`
          SELECT settings FROM projects
           WHERE org_id = ${orgId}::uuid
             AND lower(settings->'movedTo'->>'projectId') = lower(${projectId})`);
        if (pointing.some((p) => sameProjectId(movedToOf(p.settings)?.projectId ?? "", projectId))) {
          return { target: true as const };
        }
        await tx.project.delete({ where: { id: projectId } });
        return { deleted: row };
      },
      { maxWait: 10_000, timeout: 120_000 },
    );
    if ("gone" in outcome) return problem(404, "not_found", undefined, { request });
    if ("moved" in outcome) return problem(409, "project_moved", PROJECT_MOVED_DELETE_TEXT, { request });
    if ("target" in outcome) return problem(409, "project_moved", PROJECT_MOVED_TARGET_DELETE_TEXT, { request });
    const existing = outcome.deleted;

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "project.deleted",
      entity: "project",
      entityId: projectId,
      metadata: { name: existing.name, key: existing.key } as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    revalidateOrgProjects(orgId);

    return noContent();
  } catch (error) {
    return handleApiError(error, request);
  }
}
