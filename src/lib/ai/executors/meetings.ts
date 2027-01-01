import { prisma } from "@/lib/db/client";
import { MeetingType, MeetingStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { Permission } from "@/lib/rbac/permissions";
import { assertAccess, assertPermission, assertProjectRead, assertProjectVisible, loadAuthContext, type ToolContext } from "./_ctx";
import { canReadMeeting, readableMeetingsWhere } from "@/lib/meetings/meeting-reader";
import { SYNCED_MEETING_FIELDS, syncMeetingSoon } from "@/lib/integrations/microsoft/calendar-sync.server";
import { createSyncMeeting, meetingRefusalMessage } from "@/lib/meetings/create-meeting.server";
import { refsError } from "@/lib/rbac/foreign-refs";

/**
 * Meeting executors — the org's sync meetings (SyncMeeting model — there is no
 * `Meeting` model). Every query is org-scoped. Mirrors
 * `api/v1/orgs/[orgId]/meetings/…`.
 */

function invalid(error: z.ZodError): { error: string } {
  return { error: `Invalid input: ${error.issues.map((i) => i.message).join("; ")}` };
}

const MEETING_SELECT = {
  id: true, projectId: true, sprintId: true, customTypeId: true, meetingType: true,
  status: true, meetingDate: true, createdById: true, title: true, createdAt: true, updatedAt: true,
  // The Teams join link: the list is scoped like the REST list, so it reaches
  // only people who can see the meeting. Not structural, so a withheld result
  // drops it (egress projection), as it does the title.
  teamsJoinUrl: true,
} as const;

// ── list_meetings ─────────────────────────────────────────────────────────
const listSchema = z.object({
  projectId: z.string().uuid().optional(),
  sprintId: z.string().uuid().optional(),
  meetingType: z.nativeEnum(MeetingType).optional(),
  status: z.nativeEnum(MeetingStatus).optional(),
  limit: z.number().int().positive().optional(),
});

export async function listMeetings(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.MEETING_READ);
  if (denied) return denied;

  const parsed = listSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { projectId, sprintId, meetingType, status, limit } = parsed.data;

  // The same rule as the REST list and a meeting by id (meeting-reader.ts):
  // the project visible and MEETING_READ passing for it, policies included;
  // a meeting under no project, MEETING_READ alone.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  let where: Prisma.SyncMeetingWhereInput;
  if (projectId) {
    if (!(await canReadMeeting(auth, projectId))) return { error: "Project not found" };
    where = { orgId: ctx.orgId, projectId };
  } else {
    where = await readableMeetingsWhere(auth);
  }
  if (sprintId) where.sprintId = sprintId;
  if (meetingType) where.meetingType = meetingType;
  if (status) where.status = status;

  const meetings = await prisma.syncMeeting.findMany({
    where,
    orderBy: { meetingDate: "desc" },
    take: Math.min(limit ?? 50, 100),
    select: MEETING_SELECT,
  });
  return { count: meetings.length, meetings };
}

// ── get_meeting ───────────────────────────────────────────────────────────
const getSchema = z.object({ meetingId: z.string().uuid(), includeTranscript: z.boolean().optional() });

/** One meeting with its notes and who attends, under GET /meetings/[meetingId]'s own rule. */
export async function getMeeting(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.MEETING_READ);
  if (denied) return denied;
  const parsed = getSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const auth = await loadAuthContext(ctx);
  const meeting = await prisma.syncMeeting.findFirst({
    where: { id: parsed.data.meetingId, orgId: ctx.orgId },
    select: {
      ...MEETING_SELECT, durationMinutes: true, notes: true, aiSummary: true, transcript: true,
      attendees: { select: { userId: true, doneSinceLast: true, workingOn: true, blockers: true, notes: true } },
    },
  });
  if (!meeting || !auth || !(await canReadMeeting(auth, meeting.projectId))) return { error: "Meeting not found" };
  const { transcript, ...rest } = meeting;
  return {
    meeting: {
      ...rest,
      hasTranscript: !!transcript,
      ...(parsed.data.includeTranscript && { transcript: transcript?.slice(0, MAX_TRANSCRIPT) ?? null, transcriptCut: (transcript?.length ?? 0) > MAX_TRANSCRIPT }),
    },
  };
}
const MAX_TRANSCRIPT = 60_000;

// ── create_meeting ─────────────────────────────────────────────────────────
const createSchema = z.object({
  title: z.string().min(1).max(200),
  meetingDate: z.string().datetime(),
  projectId: z.string().uuid().nullish(),
  sprintId: z.string().uuid().nullish(),
  meetingType: z.nativeEnum(MeetingType).optional(),
  notes: z.string().max(10000).nullish(),
  // Who gets it in Outlook, as in the app: its attendees, and a Teams
  // meeting's host (the requester). Nobody is added who wasn't asked for.
  attendeeIds: z.array(z.string().uuid()).max(500).optional(),
  teamsMeeting: z.boolean().optional(),
});

export async function createMeeting(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.MEETING_CREATE);
  if (denied) return denied;

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const data = parsed.data;

  if (!data.projectId && ctx.auth.projectScope) return { error: "Access here is limited to some projects, so a meeting needs one of them." };
  // A supplied project must be in this org (defense-in-depth; projectId is optional).
  if (data.projectId) {
    const outOfScope = await assertProjectRead(ctx, data.projectId, "MEETING_CREATE");
    if (outOfScope) return outOfScope;
  }
  // SyncMeeting.sprintId has no FK relation (bare id). As the REST route: a
  // sprint of the meeting's project, or with no project, of one the caller
  // can see.
  const foreignSprint = await refsError(
    { orgId: ctx.orgId, projectId: data.projectId, viewer: ctx.auth },
    { interval: data.sprintId },
  );
  if (foreignSprint) return { error: foreignSprint };

  // The app's create path: the same attendee and Teams rules, and the same
  // push, queued for the same people's Outlook.
  const made = await createSyncMeeting(
    {
      data: {
        orgId: ctx.orgId,
        title: data.title,
        meetingDate: new Date(data.meetingDate),
        projectId: data.projectId ?? null,
        sprintId: data.sprintId ?? null,
        meetingType: data.meetingType ?? MeetingType.STANDUP,
        notes: data.notes ?? "",
        createdById: ctx.userId,
      },
      attendeeIds: data.attendeeIds,
      teamsMeeting: data.teamsMeeting,
      isApiKey: !!ctx.auth.isApiKey,
    },
    { select: MEETING_SELECT },
  );
  if (made.refused) return { error: meetingRefusalMessage(made.refused) };
  // `calendarCopies` says the Outlook copies are queued, not delivered: the
  // push runs after this reply, and a failed one is retried later.
  return { created: true, id: made.meeting.id, calendarCopies: made.calendarCopies, meeting: made.meeting };
}

/** Would changing this meeting write to anyone's Outlook or Teams: has it attendees, a host, an invitation sent, or a copy out there already? */
async function reachesCalendars(meetingId: string): Promise<boolean> {
  const m = await prisma.syncMeeting.findUnique({
    where: { id: meetingId }, select: { teamsHostId: true, teamsJoinUrl: true, inviteOrganizerId: true, _count: { select: { attendees: true } } },
  });
  if (m && (m._count.attendees > 0 || m.teamsHostId || m.teamsJoinUrl || m.inviteOrganizerId)) return true;
  return (await prisma.externalEventLink.count({ where: { entityId: meetingId } })) > 0;
}
const IN_CALENDARS = "This meeting is in people's calendars, so an app can't move, rename, cancel or delete it: change it in Cosmos. Its notes can still be edited.";

// ── update_meeting ─────────────────────────────────────────────────────────
const updateSchema = z.object({
  meetingId: z.string().uuid(),
  title: z.string().min(1).optional(),
  meetingDate: z.string().datetime().optional(),
  status: z.nativeEnum(MeetingStatus).optional(),
  notes: z.string().max(10000).nullish(),
});

export async function updateMeeting(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.MEETING_UPDATE);
  if (denied) return denied;

  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const data = parsed.data;

  const existing = await prisma.syncMeeting.findFirst({
    where: { id: data.meetingId, orgId: ctx.orgId },
    select: { id: true, projectId: true, createdById: true },
  });
  // A meeting the caller can't read answers as a missing one (the one
  // meeting-read rule, as REST's by-id doors). Same message for a hidden project,
  // so a refusal never confirms the row is real.
  const auth = await loadAuthContext(ctx);
  if (!existing || !auth || !(await canReadMeeting(auth, existing.projectId))) return { error: "Meeting not found" };
  if (existing.projectId) {
    const hidden = await assertProjectVisible(ctx, existing.projectId);
    if (hidden) return { error: "Meeting not found" };
  }
  // The route's own gate, with or without a project: the action with the
  // meeting's creator and project, so a rule over either binds here too.
  const refused = await assertAccess(ctx, "MEETING_UPDATE", {
    createdById: existing.createdById,
    projectId: existing.projectId,
  });
  if (refused) return refused;

  const synced = SYNCED_MEETING_FIELDS.some((f) => f in data);
  if (synced && ctx.insideCosmosOnly && (await reachesCalendars(existing.id))) return { error: IN_CALENDARS };

  const updated = await prisma.syncMeeting.update({
    where: { id: existing.id },
    data: {
      ...(data.title !== undefined && { title: data.title }),
      ...(data.meetingDate !== undefined && { meetingDate: new Date(data.meetingDate) }),
      ...(data.status !== undefined && { status: data.status }),
      ...(data.notes !== undefined && { notes: data.notes ?? "" }),
    },
    select: MEETING_SELECT,
  });
  // Outlook copies follow, as a REST edit's do: a title that makes the meeting
  // classified ends its Teams meeting there, and nothing keeps a dead link.
  if (synced) syncMeetingSoon(ctx.orgId, updated.id);
  return { updated: true, id: updated.id, meeting: updated };
}

// ── delete_meeting ─────────────────────────────────────────────────────────
export const deleteSchema = z.object({ meetingId: z.string().uuid() });

export async function deleteMeeting(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.MEETING_DELETE);
  if (denied) return denied;

  const parsed = deleteSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  const existing = await prisma.syncMeeting.findFirst({
    where: { id: parsed.data.meetingId, orgId: ctx.orgId },
    select: { id: true, projectId: true, createdById: true },
  });
  // A meeting the caller can't read answers as a missing one (the one
  // meeting-read rule, as REST's by-id doors). Same message for a hidden project,
  // so a refusal never confirms the row is real.
  const auth = await loadAuthContext(ctx);
  if (!existing || !auth || !(await canReadMeeting(auth, existing.projectId))) return { error: "Meeting not found" };
  if (existing.projectId) {
    const hidden = await assertProjectVisible(ctx, existing.projectId);
    if (hidden) return { error: "Meeting not found" };
  }
  // The route's own gate, with or without a project: the action with the
  // meeting's creator and project, so a rule over either binds here too.
  const refused = await assertAccess(ctx, "MEETING_DELETE", {
    createdById: existing.createdById,
    projectId: existing.projectId,
  });
  if (refused) return refused;

  if (ctx.insideCosmosOnly && (await reachesCalendars(existing.id))) return { error: IN_CALENDARS };

  await prisma.syncMeeting.delete({ where: { id: existing.id } });
  // The links outlive the meeting, so this removes everyone's Outlook copy (and its Teams meeting).
  syncMeetingSoon(ctx.orgId, existing.id);
  return { deleted: true, id: existing.id };
}
