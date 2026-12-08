import { prisma } from "@/lib/db/client";
import { Permission } from "@/lib/rbac/permissions";
import { BillableType, type Prisma } from "@prisma/client";
import { z } from "zod";
import {
  assertPermission,
  assertProjectRead,
  loadAuthContext,
  type ToolContext,
} from "./_ctx";
import { NOT_VOIDED } from "@/lib/time/not-voided";
import { readableTimeUserIds, timeProjectCeiling, timeUserIdFilter } from "@/lib/time/scope";
import { redactRates } from "@/lib/time/visibility";
import { timesheetIdForEntry } from "@/lib/time/timesheet";
import { refsError } from "@/lib/rbac/foreign-refs";

const logTimeSchema = z.object({
  date: z.string().min(1),
  hours: z.number().positive(),
  projectId: z.string().uuid().nullable().optional(),
  workItemId: z.string().uuid().nullable().optional(),
  description: z.string().optional(),
  billableType: z.nativeEnum(BillableType).optional(),
  rate: z.number().nonnegative().optional(),
  client: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const listTimeEntriesSchema = z.object({
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  projectId: z.string().uuid().optional(),
  userId: z.string().uuid().optional(),
  billableType: z.nativeEnum(BillableType).optional(),
  limit: z.number().int().positive().optional(),
});

export async function logTime(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.TIME_CREATE);
  if (denied) return denied;

  const parsed = logTimeSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const data = parsed.data;
  // One calendar day for both the pay period and the stored entry: the UTC day
  // of the given date, which is the day the DATE column keeps.
  const when = new Date(data.date);
  if (Number.isNaN(when.getTime())) return { error: "date must be a calendar date (YYYY-MM-DD) or an ISO date-time." };
  const day = when.toISOString().slice(0, 10);

  // Logging your OWN time is always allowed, but not against a project you
  // cannot open: a team-scoped project is restricted to its members, and
  // attaching hours to one both charges work you are not on and confirms the
  // project exists. Only checked when a project is named — time with no project
  // is not project-scoped data.
  if (data.projectId) {
    const outOfScope = await assertProjectRead(ctx, data.projectId, "TIME_CREATE");
    if (outOfScope) return outOfScope;
  }
  // As the time-entry API: the item has no foreign key, so it must be the
  // entry's project's, or with no project, in one the caller can see.
  const foreignRow = await refsError(
    { orgId: ctx.orgId, projectId: data.projectId, viewer: ctx.auth },
    { workItem: data.workItemId },
  );
  if (foreignRow) return { error: foreignRow };

  // The pay period the entry belongs to, as the time-entry API does, resolved
  // before the insert so the entry is never unattached.
  const timesheetId = await timesheetIdForEntry(ctx.orgId, ctx.userId, day);

  const entry = await prisma.timeEntry.create({
    data: {
      orgId: ctx.orgId,
      userId: ctx.userId,
      timesheetId,
      date: new Date(`${day}T00:00:00.000Z`),
      hours: data.hours,
      rate: data.rate ?? null,
      client: data.client ?? null,
      projectId: data.projectId ?? null,
      workItemId: data.workItemId ?? null,
      description: data.description ?? "",
      billableType: data.billableType ?? BillableType.BILLABLE,
      tags: data.tags ?? [],
    },
  });

  return {
    created: true,
    id: entry.id,
    date: entry.date,
    hours: entry.hours,
    billableType: entry.billableType,
  };
}

export async function listTimeEntries(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.TIME_READ);
  if (denied) return denied;

  // TIME_READ is held by MEMBER and VIEWER — by everyone — so it says the actor
  // may read SOME time, never WHOSE. The scope is a second question, and the
  // same helper answers it here as in GET /time-entries. Asking it separately
  // is what let this tool return the whole org's hours, rates included.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  const allowed = await readableTimeUserIds(auth);

  const parsed = listTimeEntriesSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const data = parsed.data;

  // Voided entries must not reach the agent either — it answers questions
  // about hours, and a deleted entry is not an hour anyone worked.
  const where: Prisma.TimeEntryWhereInput = { orgId: ctx.orgId, ...NOT_VOIDED };
  // "Whose hours?" is a legitimate question — a supervisor asking about a
  // report. It is answered AGAINST the scope, never instead of it: naming
  // somebody outside it is a denial, matching the HTTP route's contract rather
  // than silently returning nothing, so the assistant can say why.
  if (data.userId) {
    if (allowed && !allowed.includes(data.userId)) {
      return { error: "Access denied by policy" };
    }
    where.userId = data.userId;
  } else {
    where.userId = timeUserIdFilter(allowed);
  }
  // A caller-supplied projectId is a SECOND question, and it was applied raw.
  // `readableTimeUserIds` answers "whose hours may I see", never "which
  // project" — so a supervisor (widened to self + direct reports) could name a
  // team-scoped project they are not a member of and read a report's hours on
  // it, and have the project id confirmed as real. GET /time-entries gates it
  // and its comment names this exact hole: without the check, the org-level
  // endpoint "is a side door to precisely the rows that gate closed the front
  // door on". The CREATE path in this very file already gates it (see
  // `assertProjectRead(ctx, data.projectId, "TIME_CREATE")` above); only the
  // read path did not.
  if (data.projectId) {
    const outOfScope = await assertProjectRead(ctx, data.projectId, "TIME_READ");
    if (outOfScope) return outOfScope;
    where.projectId = data.projectId;
  } else {
    // No project named: a project-scoped key (or an agent policy's project
    // allowlist) still reads only its projects. Same rule as GET /time-entries.
    where.projectId = timeProjectCeiling(auth);
  }
  if (data.billableType) where.billableType = data.billableType;
  if (data.startDate || data.endDate) {
    where.date = {
      ...(data.startDate ? { gte: new Date(data.startDate) } : {}),
      ...(data.endDate ? { lte: new Date(data.endDate) } : {}),
    };
  }

  const limit = Math.min(data.limit ?? 100, 200);

  const entries = await prisma.timeEntry.findMany({
    where,
    orderBy: { date: "desc" },
    take: limit,
    select: {
      id: true,
      date: true,
      hours: true,
      rate: true,
      client: true,
      projectId: true,
      workItemId: true,
      userId: true,
      billableType: true,
      status: true,
      description: true,
    },
  });

  const totalHours = entries.reduce((sum, e) => sum + e.hours, 0);
  // Same choke point as the HTTP routes: rate is own-row-or-FINANCE_READ.
  // Confirming somebody's hours does not require seeing their pay, and an
  // assistant that will read the number aloud is the last place to relax that.
  return { count: entries.length, totalHours, entries: redactRates(auth, entries) };
}
