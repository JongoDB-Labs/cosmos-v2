import { personNamed, targetPlaces, type Place } from "@/lib/mcp/approval-facts.server";
import { hasNoVisibleName, label, startOf, type Label, type Person } from "@/lib/mcp/person-name";
import { plainIds } from "./plain-ids";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { assertProjectRead, type ToolContext } from "./executors/_ctx";
import { canReadMeeting } from "@/lib/meetings/meeting-reader";
import { canReadNote } from "@/lib/notes/access";
import { readableCommentsWhere } from "@/lib/work-items/read.server";
import { readableBoard } from "./executors/boards";
import { statusNamed } from "@/lib/workflow/status-named.server";
import { BULK_TOOL_MAX } from "./tools/bulk";
import { isBoundEmail } from "./executors/google";
import { listSavedViews } from "./executors/saved-views";
import { confirmationState, type ConfirmationState } from "./confirmation";

/**
 * What the chip shows for a preview, read from the stored row (never from the
 * tool result the model saw): its state, the stored arguments, each target's
 * name as the caller may read it, and what the preview bound (an email's final
 * text). Only the owner's rows; anything else reads as "gone".
 */
export interface ConfirmationView {
  id: string;
  state: ConfirmationState | "gone";
  clickable?: boolean;
  toolName?: string;
  args?: Record<string, unknown>;
  targets?: Target[];
  /** One of them can't be named, so there is no confirming it (`hasUnnamed`). */
  unnamed?: boolean;
  expiresAt?: string;
  /** For `send_email`: the email exactly as it will be sent. */
  emailText?: string;
  /** For a reply whose thread could not be found: sent as a new email. */
  newThread?: boolean;
  /** For `add_project_member`: the person's role on the project now (null: not on it). */
  currentRole?: string | null;
}

/** A bulk change names every item: nobody should approve one they weren't shown. */
const MAX_LABELS = BULK_TOOL_MAX;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

async function projectReadable(ctx: ToolContext, projectId: string | null | undefined, action: Parameters<typeof assertProjectRead>[2]) {
  return !!projectId && !(await assertProjectRead(ctx, projectId, action));
}

/**
 * Something a call acts on, by name. A person has what tells them apart beside
 * it; a project its key; anything else the project it is in, "none" for one in
 * no project, and null where this viewer can't open it.
 */
export interface Target {
  id: string;
  label: string | null;
  person?: Person;
  key?: string;
  project?: Place | "none" | null;
}

/** Everything of these that is shown to say what they are. Not of a person: their address does, whatever they call themselves. */
const shownOf = (t: Target) => (t.person ? [] : [t.label, ...(t.key === undefined ? [] : [t.key]), ...(t.project === undefined || t.project === "none" ? [] : t.project === null ? [null] : [t.project.name, t.project.key])]);
/** Whether one of these is gone, or is, or is somewhere, this viewer can't open. */
export const hasClosed = (targets: readonly Target[]) => targets.some((t) => t.label === null || shownOf(t).includes(null));
/** Whether any can't be told apart by what is shown: closed to the viewer, or with a name nobody could see. */
export const hasUnnamed = (targets: readonly Target[]) => hasClosed(targets) || targets.flatMap(shownOf).some((shown) => shown !== null && hasNoVisibleName(shown));

/** What a call acts on and where each of them is: what both the approval page and the assistant's confirmation show. */
export async function shownTargets(toolName: string, args: Record<string, unknown>, ctx: ToolContext, resolved: readonly string[] = []): Promise<Target[]> {
  const [labels, places] = await Promise.all([targetLabels(toolName, args, ctx, resolved), targetPlaces(toolName, args, resolved, ctx)]);
  return labels.map((t): Target => {
    if (t.id === args.userId) return t;
    const place = places.get(t.id) ?? null;
    // Where it is only for who may read it: said of what they can't, it would tell it from an id that is nothing.
    if (t.id !== args.projectId) return { ...t, project: t.label === null ? null : place };
    // The project itself: its own place is its name.
    return t.label && place && place !== "none" ? { id: t.id, label: place.name, key: place.key } : { id: t.id, label: null };
  });
}

/**
 * What the ids among a call's arguments name, beyond its targets: where it moves
 * or shares. Who it assigns to is a person (`personNamed`), not only a name.
 */
export async function argumentNames(toolName: string, args: Record<string, unknown>, ctx: ToolContext, targetIds: readonly string[]): Promise<Record<string, Label | null>> {
  const { orgId } = ctx;
  if (toolName !== "bulk_update_work_items" && toolName !== "share_saved_view") return {};
  const out: Record<string, Label | null> = {};
  const [intervalId, projectId, teamId] = [args.intervalId, args.projectId, args.teamId].map(str);
  const status = str(args.status);
  if (status) {
    // A name or a key, which each project reads in its own workflow, as the executor will.
    const projects = await prisma.workItem.findMany({ where: { orgId, id: { in: [...targetIds] } }, distinct: ["projectId"], select: { projectId: true } });
    const found = await Promise.all(projects.map(async (p) => ((await projectReadable(ctx, p.projectId, "ITEM_READ")) ? statusNamed(p.projectId, status) : null)));
    const names = [...new Set(found.flatMap((s) => (s ? [label`${s.name}`] : [])))];
    out.status = names.length ? names.reduce((a, b) => label`${a} or ${b}`) : null;
  }
  if (intervalId) {
    const i = await prisma.interval.findFirst({ where: { id: intervalId, orgId }, select: { name: true, projectId: true } });
    out.intervalId = i && (await projectReadable(ctx, i.projectId, "SPRINT_READ")) ? label`${i.name}` : null;
  }
  // A project's key goes beside its name, never in it: a name can say anything.
  if (projectId) {
    const p = await prisma.project.findFirst({ where: { id: projectId, orgId }, select: { name: true, key: true } });
    const readable = p !== null && (await projectReadable(ctx, projectId, "PROJECT_READ"));
    out.projectId = readable ? label`${p.name}` : null;
    // By what they may see, never by how the name came out: the key is what can be relied on.
    if (readable) out.projectKey = label`${p.key}`;
  }
  if (teamId) {
    const t = await prisma.team.findFirst({ where: { id: teamId, orgId }, select: { name: true, projectId: true, project: { select: { name: true, key: true } } } });
    const readable = t !== null && (await projectReadable(ctx, t.projectId, "PROJECT_READ"));
    out.teamId = readable ? label`${t.name}` : null;
    if (readable) Object.assign(out, { teamProject: label`${t.project.name}`, teamProjectKey: label`${t.project.key}` } satisfies Record<string, Label>);
  }
  return out;
}

/**
 * The names of what a click-eligible call acts on, each by the rule that decides
 * who may open that kind of thing (its list's, its page's), never by one written here.
 */
export async function targetLabels(toolName: string, args: Record<string, unknown>, ctx: ToolContext, resolved?: readonly string[]): Promise<Target[]> {
  const out: Target[] = [];
  /** Only what `label` made, so that no part of a name goes in unlooked at. */
  const add = (id: string | null, made: Label | null) => {
    if (id) out.push({ id, label: made });
  };
  const addPerson = async (id: string | null) => {
    if (!id) return;
    const p = await personNamed(ctx.auth, id);
    out.push(p ? { id, label: p.name, person: { email: p.email, sameName: p.sameName, mixedAlphabets: p.mixedAlphabets } } : { id, label: null });
  };
  const orgId = ctx.orgId;
  switch (toolName) {
    case "add_project_member":
    case "remove_project_member": {
      const projectId = str(args.projectId);
      const project = projectId ? await prisma.project.findFirst({ where: { id: projectId, orgId }, select: { name: true } }) : null;
      add(projectId, project && (await projectReadable(ctx, projectId, "PROJECT_READ")) ? label`${project.name}` : null);
      await addPerson(str(args.userId));
      break;
    }
    case "add_team_member":
    case "remove_team_member": {
      const teamId = str(args.teamId);
      const team = teamId ? await prisma.team.findFirst({ where: { id: teamId, orgId }, select: { name: true, projectId: true } }) : null;
      add(teamId, team && (await projectReadable(ctx, team.projectId, "PROJECT_READ")) ? label`${team.name}` : null);
      await addPerson(str(args.userId));
      break;
    }
    case "close_ceremony": {
      const id = str(args.ceremonyId);
      const c = id
        ? await prisma.sprintCeremony.findFirst({ where: { id, orgId }, select: { kind: true, interval: { select: { name: true, projectId: true } } } })
        : null;
      add(id, c && (await projectReadable(ctx, c.interval.projectId, "SPRINT_READ")) ? label`${c.kind.toLowerCase()} — ${c.interval.name}` : null);
      break;
    }
    case "delete_ceremony_note":
    case "delete_ceremony_action": {
      const id = str(toolName === "delete_ceremony_note" ? args.noteId : args.actionId);
      const where = { id: id ?? "", ceremony: { orgId } };
      const select = { text: true, ceremony: { select: { interval: { select: { projectId: true } } } } };
      const r = !id ? null : toolName === "delete_ceremony_note" ? await prisma.retroNote.findFirst({ where, select }) : await prisma.retroActionItem.findFirst({ where, select });
      add(id, r && (await projectReadable(ctx, r.ceremony.interval.projectId, "SPRINT_READ")) ? startOf(r.text) : null);
      break;
    }
    case "delete_comment": {
      const id = str(args.commentId);
      const c = id
        ? await prisma.comment.findFirst({
            where: { id, orgId, ...(await readableCommentsWhere(orgId)) },
            select: { content: true, workItem: { select: { projectId: true } } },
          })
        : null;
      const readable = !!c && !!c.workItem && (await projectReadable(ctx, c.workItem.projectId, "COMMENT_READ"));
      add(id, readable ? startOf(c!.content) : null);
      break;
    }
    case "delete_milestone": {
      const id = str(args.milestoneId);
      const m = id ? await prisma.milestone.findFirst({ where: { id, orgId }, select: { title: true, projectId: true } }) : null;
      add(id, m && (await projectReadable(ctx, m.projectId, "PROJECT_READ")) ? label`${m.title}` : null);
      break;
    }
    case "delete_note":
    case "share_note": {
      const id = str(args.noteId);
      const n = id ? await prisma.note.findFirst({ where: { id, orgId }, select: { title: true, authorId: true, visibility: true } }) : null;
      add(id, n && canReadNote(ctx.auth, n) ? label`${n.title || "(untitled note)"}` : null);
      break;
    }
    // Below: asked for only from the approval page (lib/mcp/approvals.server.ts).
    case "delete_work_item":
    case "bulk_update_work_items": {
      const ids = toolName === "delete_work_item" ? [str(args.itemId)].filter((x) => x !== null) : (resolved ?? []);
      const rows = await prisma.workItem.findMany({
        where: { orgId, id: { in: ids.slice(0, MAX_LABELS) } },
        select: { id: true, ticketNumber: true, title: true, projectId: true, project: { select: { key: true } } },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids.slice(0, MAX_LABELS)) {
        const r = byId.get(id);
        add(id, r && (await projectReadable(ctx, r.projectId, "ITEM_READ")) ? label`${r.project.key}-${String(r.ticketNumber)} ${startOf(r.title)}` : null);
      }
      break;
    }
    case "unlink_items": {
      const id = str(args.linkId);
      const l = id ? await prisma.workItemLink.findFirst({ where: { id, orgId }, select: {
        type: true,
        sourceItem: { select: { ticketNumber: true, title: true, projectId: true, project: { select: { key: true } } } },
        targetItem: { select: { ticketNumber: true, title: true, projectId: true, project: { select: { key: true } } } },
      } }) : null;
      const name = async (i: { ticketNumber: number; title: string; projectId: string; project: { key: string } }) =>
        (await projectReadable(ctx, i.projectId, "ITEM_READ")) ? label`${i.project.key}-${String(i.ticketNumber)} ${startOf(i.title, 50)}` : null;
      const [from, to] = l ? [await name(l.sourceItem), await name(l.targetItem)] : [null, null];
      // Both ends, or it isn't known what comes apart.
      add(id, l && from && to ? label`${from} · ${l.type.toLowerCase().replace(/_/g, " ")} · ${to}` : null);
      break;
    }
    case "delete_objective": {
      const id = str(args.objectiveId);
      const o = id ? await prisma.objective.findFirst({ where: { id, orgId }, select: { title: true, projectId: true } }) : null;
      add(id, o && (await projectReadable(ctx, o.projectId, "OKR_READ")) ? label`${o.title}` : null);
      break;
    }
    case "delete_meeting": {
      const id = str(args.meetingId);
      const m = id ? await prisma.syncMeeting.findFirst({ where: { id, orgId }, select: { title: true, projectId: true } }) : null;
      add(id, m && (await canReadMeeting(ctx.auth, m.projectId)) ? label`${m.title || "(untitled meeting)"}` : null);
      break;
    }
    case "delete_board": {
      const id = str(args.boardId);
      const b = id ? await readableBoard(ctx, str(args.projectId) ?? "", id) : null;
      add(id, b && !("error" in b) ? label`${b.board.name}` : null);
      break;
    }
    case "delete_saved_view":
    case "share_saved_view": {
      const id = str(args.viewId);
      const list = id ? await listSavedViews({}, ctx) : null;
      const views = list && "views" in list ? (list.views as { id: string; name: string }[]) : [];
      const view = views.find((v) => v.id === id);
      add(id, view ? label`${view.name}` : null);
      break;
    }
    default:
      break;
  }
  return out;
}

export async function confirmationViews(a: { orgId: string; userId: string; conversationId: string; auth: AuthContext; ids: string[] }): Promise<ConfirmationView[]> {
  const rows = await prisma.assistantConfirmation.findMany({
    where: { id: { in: a.ids }, orgId: a.orgId, userId: a.userId, conversationId: a.conversationId },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ctx: ToolContext = { orgId: a.orgId, userId: a.userId, auth: a.auth };
  const views: ConfirmationView[] = [];
  for (const id of a.ids) {
    const row = byId.get(id);
    if (!row) {
      views.push({ id, state: "gone" });
      continue;
    }
    const args = row.args && typeof row.args === "object" && !Array.isArray(row.args) ? (row.args as Record<string, unknown>) : {};
    const targets = row.clickable ? await shownTargets(row.toolName, plainIds(args), ctx) : [];
    const view: ConfirmationView = {
      id,
      state: confirmationState(row),
      clickable: row.clickable,
      toolName: row.toolName,
      args: plainIds(args),
      targets,
      ...(hasUnnamed(targets) && { unnamed: true }),
      expiresAt: row.expiresAt.toISOString(),
    };
    if (row.toolName === "send_email" && isBoundEmail(row.bound)) {
      view.emailText = row.bound.text;
      view.newThread = typeof args.replyToMessageId === "string" && !!args.replyToMessageId && !row.bound.threadId;
    }
    if (row.toolName === "add_project_member" && row.clickable) {
      const projectId = str(args.projectId);
      const userId = str(args.userId);
      if (projectId && userId && (await projectReadable(ctx, projectId, "PROJECT_READ"))) {
        const pm = await prisma.projectMember.findFirst({ where: { projectId, orgMember: { orgId: a.orgId, userId, removedAt: null } }, select: { role: true } });
        view.currentRole = pm?.role ?? null;
      }
    }
    views.push(view);
  }
  return views;
}
