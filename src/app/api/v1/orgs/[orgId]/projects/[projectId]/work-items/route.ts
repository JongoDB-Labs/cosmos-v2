import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { createWorkItemRow } from "@/lib/work-items/write.server";
import { assertAssigneesInOrg, assigneeSetData } from "@/lib/work-items/apply-change.server";
import { requireAccessForEach } from "@/lib/abac/require-access";
import { itemCreateRows } from "@/lib/work-items/create-access";
import { requireProjectRead, requireProjectVisible } from "@/lib/rbac/require-project-read";
import { handleApiError, getIpAddress } from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { publishToOrg } from "@/lib/realtime/broker";
import { teamsNotify, escapeHtmlBasic } from "@/lib/integrations/teams-notify";
import { channelPolicy } from "@/lib/integrations/channel-policy.server";
import { storeEmbedding } from "@/lib/rag/embed";
import { setWorkItemLabels } from "@/lib/work-items/labels";
import { teamProjectError } from "@/lib/teams/item-team.server";
import { intervalRequirementError } from "@/lib/work-items/interval-required.server";
import { assertRefsInScope } from "@/lib/rbac/foreign-refs";
import { scopeItemLinks } from "@/lib/work-items/linked-scope.server";
import { avatarSrcs, withAssigneeAvatars } from "@/lib/users/avatar-srcs.server";
import {
  allocateTicketNumber,
  allocateSortOrder,
} from "@/lib/work-items/allocate";
import { Prisma } from "@prisma/client";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { problem, ProblemError } from "@/lib/openapi/problem";
import { movedToOf, PROJECT_MOVED_TEXT } from "@/lib/projects/moved";
import { assertNotMoved } from "@/lib/projects/moved.server";
import { orgContext } from "@/lib/openapi/org-context";
import { escapeLike } from "@/lib/query/like";
import { createWorkItem, listProjectWorkItems } from "./route.contract";

const TYPE_NAME_MAP: Record<string, string> = {
  TASK: "task",
  STORY: "story",
  BUG: "bug",
  EPIC: "epic",
  SUBTASK: "subtask",
};

type RouteParams = { params: Promise<{ orgId: string; projectId: string }> };

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, listProjectWorkItems);
    const { params: { orgId, projectId }, query } = await parseRequest(listProjectWorkItems, request, params);
    // Resource-aware, matching the POST below. This used to be a bare
    // requirePermission(ITEM_READ) — a pure bitmask test that never consults
    // ctx.abacRules — so an `in_project` ITEM_READ deny was honoured by the
    // org-wide Issues surfaces (which narrow via getReadableProjectIds) and
    // silently ignored here, leaving the board readable by URL. Identical to
    // requirePermission until an org authors a policy referencing ITEM_READ.
    await requireProjectRead(ctx, projectId, "ITEM_READ");

    const project = await prisma.project.findFirst({ where: { id: projectId, orgId } });
    if (!project) return problem(404, "not_found", undefined, { request });

    const where: Record<string, unknown> = { orgId, projectId };

    // Archived items are out of the way by default. This route feeds the BOARD
    // surfaces (kanban, table, backlog, timeline), which query it directly
    // rather than through the shared where-builder — so the rule has to be
    // stated in both places, and `archive-filtering.test.ts` pins that it is.
    //
    // Same vocabulary as the shared builder: `?archived=only` selects them,
    // `?archived=all` (or the `?includeArchived=1` alias that shipped first)
    // shows both, anything else means active.
    if (query.archived === "only") where.archivedAt = { not: null };
    else if (query.archived !== "all" && query.includeArchived !== "1")
      where.archivedAt = null;

    // A blank filter is no filter, as before contracts.
    if (query.workItemTypeId) where.workItemTypeId = query.workItemTypeId;
    if (query.priority) where.priority = query.priority;
    if (query.columnKey) where.columnKey = query.columnKey;
    if (query.assigneeId) where.assigneeId = query.assigneeId;
    if (query.intervalId) where.intervalId = query.intervalId;
    if (query.parentId) where.parentId = query.parentId;

    if (query.search) {
      where.title = { contains: escapeLike(query.search), mode: "insensitive" };
    }

    const items = await prisma.workItem.findMany({
      where,
      // Full-text index internals, never part of the response (schemas.test).
      omit: { searchVector: true },
      include: {
        parent: { select: { id: true, title: true, ticketNumber: true, workItemTypeId: true } },
        children: { select: { id: true, title: true, columnKey: true, ticketNumber: true, workItemTypeId: true, completedAt: true } },
        workItemType: { select: { id: true, key: true, name: true, icon: true, color: true } },
        assignees: {
          orderBy: { sortOrder: "asc" },
          select: {
            userId: true,
            user: { select: { id: true, displayName: true, avatarUrl: true } },
          },
        },
        // (No `_count` of comments/activities — the list is fetched on every board
        // load and nothing on a card renders those counts, so the two per-row
        // subqueries were pure cost. Add back a scoped count if a badge needs it.)
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    });
    // A moved project says so instead of showing an empty list. The marker is
    // read AFTER the tickets: the move script moves the tickets and writes the
    // marker in one commit, so a list that came back empty because of the move
    // always sees the marker here. Read before, a move landing in between would
    // answer an empty 200.
    await assertNotMoved(prisma, { orgId, projectId });

    // Avatars are stored as `data:` URIs. Inlined on every assignee of every
    // row, a few users' images were most of a 16 MB board payload, and base64
    // does not compress. Point at the avatar endpoint instead, which the
    // browser fetches once per user and caches.
    const avatars = await avatarSrcs(ctx, orgId, items.flatMap((i) => i.assignees.map((a) => a.user)));
    const withAvatars = items.map((i) => withAssigneeAvatars(i, avatars));

    // A parent or child linked across orgs or into a hidden project before
    // writes were checked reads as no link.
    return respond(listProjectWorkItems, 200, await scopeItemLinks(ctx, orgId, projectId, withAvatars));
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { ctx } = await orgContext((await params).orgId, createWorkItem);
    const { params: { orgId, projectId }, body: data } = await parseRequest(createWorkItem, request, params);
    await requireProjectVisible(ctx, projectId);

    const project = await prisma.project.findFirst({ where: { id: projectId, orgId } });
    if (!project) return problem(404, "not_found", undefined, { request });

    // Full assignee set: explicit list wins; a legacy single assigneeId
    // becomes a one-member set. First member is the primary. The check below
    // and the write both use this one set.
    const assigneeIds = data.assigneeIds ?? (data.assigneeId ? [data.assigneeId] : []);

    // Resource-aware authz: checks ITEM_CREATE in the bitfield AND applies any
    // deny policy that references it, once for each person the item will be
    // assigned to (itemCreateRows), so a rule over the assignee holds for all
    // of them. On create the actor is the creator, so ownership binds
    // trivially. Identical to requirePermission until a policy exists.
    await requireAccessForEach(ctx, "ITEM_CREATE", itemCreateRows(ctx.userId, projectId, assigneeIds));

    // A project whose tickets moved takes no new ones. Answered here, after the
    // permission checks, so the request gets "moved" rather than an error about
    // its parent, team or sprint. The allocator still refuses it if the move
    // lands between here and the create (src/lib/work-items/allocate.ts).
    if (movedToOf(project.settings)) throw new ProblemError(409, "project_moved", PROJECT_MOVED_TEXT);

    // Every row the body names must be this project's (a type: this org's or
    // built in). The foreign keys alone accept another tenant's ids, and the
    // board then prints the parent's title and the sprint's name.
    await assertRefsInScope(
      { orgId, projectId },
      { workItem: data.parentId, interval: data.intervalId, team: data.teamId, workItemType: data.workItemTypeId },
    );

    let resolvedTypeId = data.workItemTypeId;
    if (!resolvedTypeId) {
      const typeName = TYPE_NAME_MAP[(data.type ?? "TASK").toUpperCase()] ?? (data.type ?? "task").toLowerCase();
      const project2 = await prisma.project.findUnique({
        where: { id: projectId },
        select: { projectTemplateId: true },
      });
      let sector = "software";
      if (project2?.projectTemplateId) {
        const tpl = await prisma.projectTemplate.findUnique({
          where: { id: project2.projectTemplateId },
          select: { sector: true },
        });
        if (tpl?.sector) sector = tpl.sector;
      }
      const wit = await prisma.workItemType.findFirst({
        where: {
          isBuiltIn: true,
          key: `${sector}.${typeName}`,
        },
        select: { id: true },
      });
      if (!wit) {
        const fallback = await prisma.workItemType.findFirst({
          where: { isBuiltIn: true, key: { endsWith: escapeLike(`.${typeName}`) } },
          select: { id: true },
        });
        if (!fallback) {
          return problem(400, "invalid_request", `No work item type found for "${data.type ?? "TASK"}"`, { request });
        }
        resolvedTypeId = fallback.id;
      } else {
        resolvedTypeId = wit.id;
      }
    }

    const teamError = await teamProjectError({ projectId, teamId: data.teamId });
    if (teamError) return problem(400, "invalid_request", teamError, { request });

    // A Story or Feature needs an interval in a project that has any (COSMOS-205).
    const needsInterval = await intervalRequirementError({
      projectId,
      workItemTypeId: resolvedTypeId!,
      intervalId: data.intervalId,
    });
    if (needsInterval) return problem(400, "invalid_request", needsInterval, { request });

    // A reason of only spaces is no reason, as on an update.
    const closeEvidenceNote = data.closeEvidenceNote?.trim() || null;

    const item = await prisma.$transaction(async (tx) => {
      const ticketNumber = await allocateTicketNumber(tx, { orgId, projectId });
      const sortOrder = await allocateSortOrder(tx, {
        orgId,
        projectId,
        columnKey: data.columnKey,
      });

      // Every assignee must be in this org: the same 422 for an unknown id and
      // for a user elsewhere (no 500, no cross-tenant assignment).
      await assertAssigneesInOrg(tx, orgId, assigneeIds);

      const created = await createWorkItemRow(tx, {
        // An internal search index, not part of the item.
        omit: { searchVector: true },
        data: {
          orgId,
          projectId,
          workItemTypeId: resolvedTypeId!,
          title: data.title,
          description: data.description ?? "",
          columnKey: data.columnKey,
          ...assigneeSetData(assigneeIds),
          priority: data.priority,
          intervalId: data.intervalId ?? null,
          teamId: data.teamId ?? null,
          parentId: data.parentId ?? null,
          ticketNumber,
          storyPoints: data.storyPoints ?? null,
          sortOrder,
          dueDate: data.dueDate ? new Date(data.dueDate) : null,
          startDate: data.startDate ? new Date(data.startDate) : null,
          // No auto-capture on CREATE: placing an item directly in an in-progress/
          // done column is usually backfilling existing state (import, board setup),
          // NOT a real transition — stamping actualStart/completedAt = now there
          // produced misleading "everything finished today" clusters. Only an explicit
          // value is honored here; a genuine drag-to-done later auto-captures in PUT.
          actualStart: data.actualStart ? new Date(data.actualStart) : null,
          completedAt: data.completedAt ? new Date(data.completedAt) : null,
          columnEnteredAt: new Date(),
          closeEvidenceNote,
          // Left empty here on purpose: setWorkItemLabels below is the only
          // writer of this array, and it needs the item's id to exist first.
          tags: [],
          customFields: (data.customFields ?? {}) as Prisma.InputJsonValue,
          createdById: ctx.userId,
        },
        include: {
          children: { select: { id: true, title: true, columnKey: true, workItemTypeId: true, completedAt: true } },
          workItemType: { select: { id: true, key: true, name: true, icon: true, color: true } },
          assignees: {
            orderBy: { sortOrder: "asc" },
            select: {
              userId: true,
              user: { select: { id: true, displayName: true, avatarUrl: true } },
            },
          },
          _count: { select: { comments: true, activities: true } },
        },
      }, { actorId: ctx.userId, source: "API" });

      // Labels go through the catalogue, so a ticket created with one produces a
      // real Label row rather than a string only this item knows about. The
      // resolved names are copied back onto the echoed object because they may
      // differ from what the caller sent — asking for "security" when the org's
      // label is "Security" stores, and should return, "Security".
      if (data.tags !== undefined && data.tags.length > 0) {
        const labels = await setWorkItemLabels(tx, orgId, created.id, data.tags, { actorId: ctx.userId, source: "API" });
        created.tags = labels.map((l) => l.name);
      }

      await tx.activity.create({
        data: {
          orgId,
          workItemId: created.id,
          userId: ctx.userId,
          action: "created",
        },
      });
      // Who recorded the reason is the closing rule's audit trail, so it goes in
      // the history here as it does on an update (apply-change.server.ts).
      if (closeEvidenceNote) {
        await tx.activity.create({
          data: {
            orgId,
            workItemId: created.id,
            userId: ctx.userId,
            action: "updated",
            field: "closeEvidenceNote",
            newValue: closeEvidenceNote,
          },
        });
      }

      return created;
    });

    // RAG: embed-on-write. See notes/route.ts POST for the same pattern.
    // Runs AFTER the row is committed; best-effort.
    await storeEmbedding("work_items", item.id, `${item.title}\n${item.description}`).catch(
      (err: unknown) =>
        console.warn("[rag] failed to persist work item embedding:", (err as Error).message)
    );

    await logAudit({
      orgId,
      userId: ctx.userId,
      action: "work_item.created",
      entity: "work_item",
      entityId: item.id,
      metadata: {
        title: data.title,
        workItemTypeId: resolvedTypeId!,
        ticketNumber: String(item.ticketNumber),
      } as Record<string, string>,
      ipAddress: getIpAddress(request),
    });

    try {
      publishToOrg(orgId, "work-item.created", {
        id: item.id,
        projectId,
        workItemTypeId: item.workItemTypeId,
        columnKey: item.columnKey,
        ticketNumber: item.ticketNumber,
      });
    } catch {
      /* never let a broker error break the create response */
    }

    // Teams notification (FR 8a162fe7): new item — OFF by default (noisy);
    // gated + best-effort inside teamsNotify.
    // The channel is read org-wide: nothing from a team-scoped or marked project, no marked title.
    void (async () => {
      const policy = await channelPolicy(orgId);
      if (!(await policy.project(projectId))) return;
      const title = policy.text(projectId, item.title);
      await teamsNotify(
        orgId,
        "itemCreated",
        `\u{1F195} <b>${project.key}-${item.ticketNumber}</b>${title ? ` ${escapeHtmlBasic(title)}` : ""} created (${item.priority})`,
        { projectIds: [projectId] },
      );
    })().catch(() => {});

    // After the transaction: the avatar lookup uses the global client, and
    // never throws, so the committed create always answers 201.
    const avatars = await avatarSrcs(ctx, orgId, item.assignees.map((a) => a.user));
    return respond(createWorkItem, 201, withAssigneeAvatars(item, avatars));
  } catch (error) {
    return handleApiError(error, request);
  }
}
