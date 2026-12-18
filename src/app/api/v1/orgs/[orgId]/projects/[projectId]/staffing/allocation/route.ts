import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { handleApiError } from "@/lib/api-helpers";
import { NotFoundError } from "@/lib/rbac/check";
import { canReadProject } from "@/lib/rbac/project-access";
import { requireProjectRead } from "@/lib/rbac/require-project-read";
import { loadAllocationTotals } from "@/lib/pm/allocation-totals.server";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { orgContext } from "@/lib/openapi/org-context";
import { getStaffingAllocation } from "./route.contract";

/**
 * GET …/staffing/allocation (USMCPO-59)
 *
 * For the staffing screen: every current member of THIS project, with their
 * allocation % summed across the org's active projects. No ids parameter, so
 * nobody can ask about a person outside the project.
 *
 * The gates are the staffing screen's: the page's `canReadProject` (else 404)
 * and the staffing GET's ANALYTICS_READ. Every check runs on the DATABASE
 * project id, never the path's spelling of it: ABAC compares ids with `===`.
 */

type RouteParams = { params: Promise<{ orgId: string; projectId: string }> };

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, getStaffingAllocation);
    const {
      params: { projectId },
    } = await parseRequest(getStaffingAllocation, request, params);

    const project = await prisma.project.findFirst({
      where: { id: projectId, orgId: ctx.orgId, archived: false },
      select: { id: true },
    });
    if (!project) throw new NotFoundError("Not found");
    const pid = project.id;

    if (!(await canReadProject(ctx, pid))) throw new NotFoundError("Not found");
    await requireProjectRead(ctx, pid, "ANALYTICS_READ");

    // This project's current members: the people the staffing GET lists.
    const members = await prisma.projectMember.findMany({
      where: { projectId: pid, orgMember: { orgId: ctx.orgId, removedAt: null } },
      select: { orgMemberId: true },
    });
    const totals = await loadAllocationTotals(
      ctx,
      pid,
      members.map((m) => m.orgMemberId),
    );
    // Only people still on this project by the loader's own read.
    const rows = [...totals.values()]
      .filter((t) => t.projectMemberId !== null)
      .map((t) => ({ ...t, projectMemberId: t.projectMemberId! }));
    return respond(getStaffingAllocation, 200, rows, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error, request);
  }
}
