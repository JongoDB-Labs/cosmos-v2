import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { handleApiError } from "@/lib/api-helpers";
import { NotFoundError } from "@/lib/rbac/check";
import { isProjectVisible } from "@/lib/rbac/project-access";
import { canReadInProject, requireProjectRead } from "@/lib/rbac/require-project-read";
import { requireBoardRead } from "@/lib/rbac/board-access";
import { isTeamLayout } from "@/lib/projects/team-layout";
import { loadStandupSummary } from "@/lib/boards/standup.server";
import { getRateLimitKey, rateLimit } from "@/lib/rate-limit/bucket";
import { parseRequest, respond } from "@/lib/openapi/respond";
import { problem } from "@/lib/openapi/problem";
import { orgContext } from "@/lib/openapi/org-context";
import { getBoardStandup } from "./route.contract";

/**
 * POST …/boards/[boardId]/standup (USMCPO-58 1d)
 *
 * The Sprint tab's stand-up summary: per work item the KINDS of change since
 * `since` (no values), whether it is in progress, moved to done, blocked, and
 * how many comments it got (null without COMMENT_READ). A POST because up to
 * 500 ids do not fit safely in a URL; it writes nothing.
 *
 * Every check runs on the DATABASE project id, never the path's spelling of
 * it: ABAC compares project ids with `===`, so an upper-case path id must not
 * slip past a project deny.
 */

type RouteParams = {
  params: Promise<{ orgId: string; projectId: string; boardId: string }>;
};

/** The oldest `since` accepted. The client sends 1–4 days back. */
const SINCE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    // 1. Org, caller, and no API key (empty scopes refuse every key).
    const { ctx } = await orgContext((await params).orgId, getBoardStandup);

    // 1a. A per-user brake on a loop, not a quota: per app process. A
    // 2000-card board costs 4 per refresh, so the refill matches cql/predicate.
    const limit = rateLimit(getRateLimitKey(request, "boards.standup", ctx.userId), {
      capacity: 60,
      refillPerSecond: 6,
    });
    if (!limit.allowed) {
      return problem(429, "rate_limited", "Too many requests. Wait a moment and try again.", {
        request,
        headers: { "Retry-After": String(limit.retryAfter) },
      });
    }

    // 2. The request.
    const {
      params: { projectId, boardId },
      body,
    } = await parseRequest(getBoardStandup, request, params);

    // 3. The project row. From here on, its database id.
    const project = await prisma.project.findFirst({
      where: { id: projectId, orgId: ctx.orgId },
      select: { id: true, settings: true },
    });
    if (!project) throw new NotFoundError("Board not found");
    const pid = project.id;

    // 4. Visible, with the same answer as getBoard.
    if (!(await isProjectVisible(ctx, pid))) throw new NotFoundError("Board not found");

    // 5. Board and item reads on this project (deny policies apply).
    await requireProjectRead(ctx, pid, "BOARD_READ");
    await requireProjectRead(ctx, pid, "ITEM_READ");

    // 6. A sprint board of this project the caller may open (team axis).
    const board = await prisma.board.findFirst({
      where: { id: boardId, projectId: pid, orgId: ctx.orgId, type: "SCRUM" },
      select: { id: true, teamId: true },
    });
    await requireBoardRead(ctx, pid, board);

    // 7. Team layout on.
    if (!isTeamLayout(project)) throw new NotFoundError("Board not found");

    // 8. `since` within the last 7 days, by the server clock.
    const since = new Date(body.since);
    const now = Date.now();
    if (since.getTime() > now || since.getTime() < now - SINCE_MAX_AGE_MS) {
      return problem(400, "invalid_request", "since must be within the last 7 days.", { request });
    }

    // 9. Comment counts only for a caller the comments GET would answer.
    const countComments = await canReadInProject(ctx, pid, "COMMENT_READ");

    // 10. The summary.
    const ids = [...new Set(body.ids.map((id) => id.toLowerCase()))];
    const items = await loadStandupSummary({ orgId: ctx.orgId, projectId: pid, ids, since, countComments });
    return respond(getBoardStandup, 200, { since: since.toISOString(), commentsCounted: countComments, items });
  } catch (error) {
    return handleApiError(error, request);
  }
}
