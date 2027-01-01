import { NextRequest } from "next/server";
import { getIpAddress, handleApiError } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { revalidateOrgProjects } from "@/lib/cache/queries";
import { findImportedProject, runLinearImport } from "@/lib/import/linear/run.server";
import { orgContext } from "@/lib/openapi/org-context";
import { problem } from "@/lib/openapi/problem";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { ForbiddenError } from "@/lib/rbac/check";
import { requireKeyMay, roleCountsFor } from "@/lib/rbac/key-role";
import { Permission } from "@/lib/rbac/permissions";
import { isOrgAdministrator } from "@/lib/rbac/project-access";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { publishToOrg } from "@/lib/realtime/broker";
import { importLinear } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string }> };

/** Under Next's 10 MB cap on a proxied body, past which it would arrive cut short. */
const MAX_BYTES = 8 * 1024 * 1024;

/** POST: import one slice of a Linear team. See lib/import/linear/run.server.ts. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, importLinear);
    // It writes items and comments under other members' names, so it is for the
    // people who run the org, by role and not by a permission that can be
    // delegated. An API key needs the scope to create and edit items, and a creator who
    // could do this in the app: no scope carries the two session bits.
    if (!isOrgAdministrator(ctx.orgRole) || !roleCountsFor(ctx, Permission.ITEM_CREATE)) {
      throw new ForbiddenError("Only an organization owner or admin can import from Linear");
    }
    requireKeyMay(ctx, "ITEM_CREATE", "PROJECT_CREATE");
    requireKeyMay(ctx, "ITEM_UPDATE", "ORG_IMPORT");

    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) {
      return problem(400, "invalid_request", "Send at most 8 MB at a time", { request });
    }
    const { params: { orgId }, body } = await parseRequest(importLinear, request, params);
    // The project an earlier run made, if any: one this caller can see, and,
    // for a key limited to some projects, one of those. The import then asks
    // the org's access policies about every row before it writes one.
    const existing = await findImportedProject(orgId, body.team.id);
    if (existing) await requireProjectVisible(ctx, existing.id);
    const report = await runLinearImport(ctx, body, existing);

    if (body.mode === "commit") {
      await logAudit({
        orgId,
        userId: ctx.userId,
        action: "project.linear_imported",
        entity: "project",
        entityId: report.project.id ?? undefined,
        metadata: {
          key: report.project.key,
          step: report.step,
          projectCreated: report.project.created,
          teamScopedAccess: body.project.teamScopedAccess,
          itemsCreated: report.items.created,
          itemsUpdated: report.items.updated,
          commentsCreated: report.comments.created,
          commentsUpdated: report.comments.updated,
          linksCreated: report.relations.linksCreated,
          documentsCreated: report.documents.created,
          conflicts: report.conflicts.length,
          errors: report.errors.length,
        },
        ipAddress: getIpAddress(request),
      });
      if (report.project.created) revalidateOrgProjects(orgId);
      if (report.project.id) publishToOrg(orgId, "work-item.created", { projectId: report.project.id });
    }
    return respond(importLinear, 200, report);
  } catch (error) {
    return handleApiError(error, request);
  }
}
