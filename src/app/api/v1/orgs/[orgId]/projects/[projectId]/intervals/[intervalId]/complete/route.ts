import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requireProjectManage } from "@/lib/rbac/require-project-manage";
import { Permission } from "@/lib/rbac/permissions";
import { success, handleApiError, getIpAddress, readJsonBody } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { isDoneStatus } from "@/lib/work-items/done-state";
import { loadStatusCategories } from "@/lib/boards/status-categories.server";
import { updateWorkItems } from "@/lib/work-items/write.server";
import { buildIntervalReport } from "@/lib/intervals/interval-report";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { assertRefsInScope } from "@/lib/rbac/foreign-refs";
import { writeIntervalChange } from "@/lib/intervals/pi-lifecycle.server";
import { sprintItemsWhere } from "@/lib/intervals/sprint-items";
import { claimForCompletion } from "@/lib/intervals/claim-completion.server";

const completeSchema = z.object({
  moveIncompleteToIntervalId: z.string().uuid().nullable().optional(),
});

type RouteParams = { params: Promise<{ orgId: string; projectId: string; intervalId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, projectId, intervalId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    await requireProjectVisible(ctx, projectId);
    await requireProjectManage(ctx, projectId, Permission.SPRINT_COMPLETE);

    // The items are read later, inside the transaction (USMCPO-84).
    const interval = await prisma.interval.findFirst({ where: { id: intervalId, projectId, orgId } });

    if (!interval) return new Response("Not found", { status: 404 });

    if (interval.status !== "ACTIVE") {
      return new Response(
        JSON.stringify({ error: "Only active intervals can be completed" }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }

    const body = await readJsonBody(request, { orElse: {} });
    const data = completeSchema.parse(body);
    // The sprint the unfinished items move into is one of this project's.
    await assertRefsInScope({ orgId, projectId }, { interval: data.moveIncompleteToIntervalId });

    // The Program Increment rules, through the same function as PUT and the
    // agent: a PI completes only once every interval inside it has.
    const completed = await writeIntervalChange({ auth: ctx, action: "SPRINT_COMPLETE" }, interval, { status: "COMPLETED" }, () => prisma.$transaction(async (tx) => {
      await claimForCompletion(tx, { id: intervalId, orgId, projectId });
      // Read here, after the claim, so the report and the moves see the items
      // as they are now (USMCPO-84). Only this project's own items: an older,
      // unchecked write may have left another org's or project's item pointing
      // at this sprint, and completing must not count or move it. Archived
      // items stay in this sprint, uncounted.
      const items = await tx.workItem.findMany({ where: { ...sprintItemsWhere(orgId, projectId), intervalId } });
      // Done is the status's CATEGORY, so a team-named done lane counts.
      const statuses = await loadStatusCategories(tx, projectId);
      const incompleteItems = items.filter((i) => !isDoneStatus(i.columnKey, statuses));

      // Built BEFORE the reassignment below, and it records which items carried.
      // Completing the sprint severs their link to it, so after this transaction
      // nothing else can answer "what rolled into the next sprint" — the review
      // board would derive an empty list.
      const report = buildIntervalReport(items, new Date().toISOString(), statuses);

      if (incompleteItems.length > 0) {
        await updateWorkItems(
          tx,
          incompleteItems.map((i) => i.id),
          { intervalId: data.moveIncompleteToIntervalId ?? null },
          { actorId: ctx.userId, source: "API" },
        );
      }

      const row = await tx.interval.update({
        where: { id: intervalId },
        data: {
          status: "COMPLETED",
          report: report as unknown as Prisma.InputJsonValue,
        },
        include: { _count: { select: { workItems: { where: sprintItemsWhere(orgId, projectId) } } } },
      });
      return { row, totalItems: items.length };
    }));

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "interval.completed",
      entity: "interval",
      entityId: intervalId,
      metadata: {
        name: interval.name,
        number: String(interval.number),
        totalItems: String(completed.totalItems),
      } as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    return success(completed.row);
  } catch (error) {
    return handleApiError(error);
  }
}
