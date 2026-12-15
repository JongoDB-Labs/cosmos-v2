import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requireProjectRead } from "@/lib/rbac/require-project-read";
import { success, handleApiError, readJsonBody } from "@/lib/api-helpers";
import { Prisma } from "@prisma/client";
import { escapeLike } from "@/lib/query/like";
import { problem } from "@/lib/openapi/problem";
import { ALL_TEAMS } from "@/lib/teams/ceremony-team-scope";

type RouteParams = { params: Promise<{ orgId: string; projectId: string }> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Per-user tab tailoring for a project. Every key is optional — the client
// PUTs only the slice it changed (e.g. `{ tabOrder }`), and we shallow-merge it
// into the caller's `tabPrefs[projectId]` so untouched keys (and other
// projects' entries) survive. Board NAMES are NOT here — a rename mutates the
// shared board row; only the per-user view (order / hidden / default / labels)
// lives in this store.
const tabPrefsSchema = z.object({
  tabOrder: z.array(z.string()).optional(),
  hiddenBoardIds: z.array(z.string()).optional(),
  hiddenFeatureTabs: z.array(z.string()).optional(),
  featureTabLabels: z.record(z.string(), z.string()).optional(),
  // Nullable so a user can CLEAR their own default (fall back to the project's).
  defaultTab: z.string().nullish(),
  // Team layout (USMCPO-58). The header's team: one of this project's teams,
  // All teams, or null to go back to the default.
  teamId: z.union([z.literal(ALL_TEAMS), z.string().uuid()]).nullish(),
  standup: z.boolean().optional(),
  // More menu tokens (`board:<id>` / `feature:<key>`). The cap is far above any
  // project's board and feature count; it only bounds the row size.
  layoutHiddenIds: z.array(z.string().max(200)).max(2000).optional(),
  layoutMoreOrder: z.array(z.string().max(200)).max(2000).optional(),
});

/**
 * PUT /api/v1/orgs/[orgId]/projects/[projectId]/tab-prefs
 *
 * Save the CALLER'S OWN per-project tab layout (order / hidden tabs / default /
 * feature-tab labels). Any authenticated member who can READ the project may
 * call it — this is a personal-view pref, NOT a manager-only project setting
 * (those still go through PUT …/projects/[projectId] `settings`).
 *
 * Merge semantics: `tabPrefs` is `{ [projectId]: { …keys } }`. We shallow-merge
 * the validated patch INTO the existing `tabPrefs[projectId]`, so a partial PUT
 * like `{ tabOrder }` replaces only that key while keeping this project's other
 * keys and every OTHER project's entry intact. Returns the updated per-project
 * prefs object.
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, projectId } = await params;

    // Resolve the org by id (the client sends the ctx.orgId UUID) or by slug as
    // a fallback, mirroring the insensitive match sibling routes tolerate.
    const org = await prisma.organization.findFirst({
      where: UUID_RE.test(orgId)
        ? { id: orgId }
        : { slug: { equals: escapeLike(orgId), mode: "insensitive" } },
      select: { id: true, slug: true },
    });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    // Any member who can READ the project may tailor their OWN view.
    await requireProjectRead(ctx, projectId, "PROJECT_READ");

    // Resolve the project within this org by id or (insensitive) key.
    const project = await prisma.project.findFirst({
      where: {
        orgId: org.id,
        ...(UUID_RE.test(projectId)
          ? { id: projectId }
          : { key: { equals: escapeLike(projectId), mode: "insensitive" } }),
        archived: false,
      },
      select: { id: true },
    });
    if (!project) return new Response("Not found", { status: 404 });

    const body = await readJsonBody(request);
    const patch = tabPrefsSchema.parse(body);

    // A team id must be a team of THIS project, checked before anything is written.
    if (patch.teamId && patch.teamId !== ALL_TEAMS) {
      const team = await prisma.team.findFirst({
        where: { id: patch.teamId, projectId: project.id, orgId: org.id },
        select: { id: true },
      });
      if (!team) return problem(400, "invalid_request", "That team is not in this project.", { request });
    }

    // Load the caller's existing prefs so we can merge (upsert can't read the
    // current JSON value to merge against).
    const existing = await prisma.userPreferences.findUnique({
      where: { userId: ctx.userId },
      select: { tabPrefs: true },
    });

    const allPrefs =
      existing?.tabPrefs && typeof existing.tabPrefs === "object" && !Array.isArray(existing.tabPrefs)
        ? (existing.tabPrefs as Record<string, unknown>)
        : {};

    const current =
      allPrefs[project.id] &&
      typeof allPrefs[project.id] === "object" &&
      !Array.isArray(allPrefs[project.id])
        ? (allPrefs[project.id] as Record<string, unknown>)
        : {};

    // Shallow-merge only the provided keys into THIS project's slice; keep the
    // project's untouched keys + all other projects' entries.
    const mergedProject: Record<string, unknown> = { ...current };
    if (patch.tabOrder !== undefined) mergedProject.tabOrder = patch.tabOrder;
    if (patch.hiddenBoardIds !== undefined) mergedProject.hiddenBoardIds = patch.hiddenBoardIds;
    if (patch.hiddenFeatureTabs !== undefined) mergedProject.hiddenFeatureTabs = patch.hiddenFeatureTabs;
    if (patch.featureTabLabels !== undefined) mergedProject.featureTabLabels = patch.featureTabLabels;
    if (patch.defaultTab !== undefined) mergedProject.defaultTab = patch.defaultTab;
    if (patch.teamId !== undefined) mergedProject.teamId = patch.teamId;
    if (patch.standup !== undefined) mergedProject.standup = patch.standup;
    if (patch.layoutHiddenIds !== undefined) mergedProject.layoutHiddenIds = patch.layoutHiddenIds;
    if (patch.layoutMoreOrder !== undefined) mergedProject.layoutMoreOrder = patch.layoutMoreOrder;

    const nextPrefs = { ...allPrefs, [project.id]: mergedProject };

    await prisma.userPreferences.upsert({
      where: { userId: ctx.userId },
      create: {
        userId: ctx.userId,
        tabPrefs: nextPrefs as Prisma.InputJsonValue,
      },
      update: {
        tabPrefs: nextPrefs as Prisma.InputJsonValue,
      },
    });

    return success(mergedProject);
  } catch (error) {
    return handleApiError(error);
  }
}
