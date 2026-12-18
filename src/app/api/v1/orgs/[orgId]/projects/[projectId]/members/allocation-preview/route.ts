import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { handleApiError } from "@/lib/api-helpers";
import { ConflictError, NotFoundError } from "@/lib/rbac/check";
import { requireProjectInOrg, requireRosterManage } from "@/lib/projects/membership.server";
import { loadAllocationTotals, toTotalOnly } from "@/lib/pm/allocation-totals.server";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { orgContext } from "@/lib/openapi/org-context";
import { getAllocationPreview } from "./route.contract";

/**
 * GET …/members/allocation-preview?orgMemberId= (USMCPO-59)
 *
 * For the Members "Add" row: one person's total across the org's active
 * projects, so the row can warn before they pass 100%. Gated like the Add
 * itself (`requireRosterManage`), not on ANALYTICS_READ, so everyone who may
 * add people gets the warning; in exchange it answers with ONE number and
 * whether anything is set, never a project name or a split.
 *
 * Only for someone NOT on this project (409 otherwise), decided from the
 * loader's own read, so eligibility and the total come from one snapshot.
 */

type RouteParams = { params: Promise<{ orgId: string; projectId: string }> };

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getAllocationPreview);
    const {
      params: { projectId },
      query: { orgMemberId },
    } = await parseRequest(getAllocationPreview, request, params);

    // The stored id from here on; archived projects have no Add row.
    const project = await prisma.project.findFirst({
      where: { id: projectId, orgId: ctx.orgId, archived: false },
      select: { id: true },
    });
    if (!project) throw new NotFoundError("Not found");
    const pid = project.id;
    await requireProjectInOrg(ctx, pid);
    await requireRosterManage(ctx, pid);

    const totals = await loadAllocationTotals(ctx, pid, [orgMemberId.toLowerCase()], { totalOnly: true });
    const t = totals.get(orgMemberId.toLowerCase());
    if (!t) throw new NotFoundError("Not found");
    if (t.projectMemberId !== null) throw new ConflictError("That person is already on this project.");
    return respond(getAllocationPreview, 200, toTotalOnly(t), { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error, request);
  }
}
