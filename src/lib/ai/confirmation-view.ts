import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { assertProjectRead, type ToolContext } from "./executors/_ctx";
import { canReadMeeting } from "@/lib/meetings/meeting-reader";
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
  targets?: { id: string; label: string | null }[];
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
const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

async function projectReadable(ctx: ToolContext, projectId: string | null | undefined, action: Parameters<typeof assertProjectRead>[2]) {
  return !!projectId && !(await assertProjectRead(ctx, projectId, action));
}

async function personLabel(orgId: string, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const m = await prisma.orgMember.findFirst({ where: { orgId, userId }, select: { user: { select: { displayName: true, email: true } } } });
  return m ? m.user.displayName || m.user.email : null;
}

/** What the ids among a call's arguments name, beyond its targets: who it assigns to, where it moves or shares. */
export async function argumentNames(toolName: string, args: Record<string, unknown>, ctx: ToolContext, targetIds: readonly string[]): Promise<Record<string, string | null>> {
  const { orgId } = ctx;
  if (toolName !== "bulk_update_work_items" && toolName !== "share_saved_view") return {};
  const out: Record<string, string | null> = {};
  const [assigneeId, intervalId, projectId, teamId] = [args.assigneeId, args.intervalId, args.projectId, args.teamId].map(str);
  const status = str(args.status);
  if (status) {
    // A name or a key, which each project reads in its own workflow, as the executor will.
    const projects = await prisma.workItem.findMany({ where: { orgId, id: { in: [...targetIds] } }, distinct: ["projectId"], select: { projectId: true } });
    const found = await Promise.all(projects.map(async (p) => ((await projectReadable(ctx, p.projectId, "ITEM_READ")) ? statusNamed(p.projectId, status) : null)));
    out.status = [...new Set(found.flatMap((s) => (s ? [s.name] : [])))].join(" or ") || null;
  }
  if (assigneeId) out.assigneeId = await personLabel(orgId, assigneeId);
  if (intervalId) {
    const i = await prisma.interval.findFirst({ where: { id: intervalId, orgId }, select: { name: true, projectId: true } });
    out.intervalId = i && (await projectReadable(ctx, i.projectId, "SPRINT_READ")) ? i.name : null;
  }
  if (projectId) {
    const p = await prisma.project.findFirst({ where: { id: projectId, orgId }, select: { name: true } });
    out.projectId = p && (await projectReadable(ctx, projectId, "PROJECT_READ")) ? p.name : null;
  }
  if (teamId) {
    const t = await prisma.team.findFirst({ where: { id: teamId, orgId }, select: { name: true, projectId: true } });
    out.teamId = t && (await projectReadable(ctx, t.projectId, "PROJECT_READ")) ? t.name : null;
  }
  return out;
}

/** The names of what a click-eligible call acts on, each read with the caller's own access. */
export async function targetLabels(toolName: string, args: Record<string, unknown>, ctx: ToolContext, resolved?: readonly string[]): Promise<{ id: string; label: string | null }[]> {
  const out: { id: string; label: string | null }[] = [];
  const add = (id: string | null, label: string | null) => {
    if (id) out.push({ id, label });
  };
  const orgId = ctx.orgId;
  switch (toolName) {
    case "add_project_member":
    case "remove_project_member": {
      const projectId = str(args.projectId);
      const project = projectId ? await prisma.project.findFirst({ where: { id: projectId, orgId }, select: { name: true } }) : null;
      add(projectId, project && (await projectReadable(ctx, projectId, "PROJECT_READ")) ? project.name : null);
      add(str(args.userId), await personLabel(orgId, str(args.userId)));
      break;
    }
    case "add_team_member":
    case "remove_team_member": {
      const teamId = str(args.teamId);
      const team = teamId ? await prisma.team.findFirst({ where: { id: teamId, orgId }, select: { name: true, projectId: true } }) : null;
      add(teamId, team && (await projectReadable(ctx, team.projectId, "PROJECT_READ")) ? team.name : null);
      add(str(args.userId), await personLabel(orgId, str(args.userId)));
      break;
    }
    case "close_ceremony": {
      const id = str(args.ceremonyId);
      const c = id
        ? await prisma.sprintCeremony.findFirst({ where: { id, orgId }, select: { kind: true, interval: { select: { name: true, projectId: true } } } })
        : null;
      add(id, c && (await projectReadable(ctx, c.interval.projectId, "SPRINT_READ")) ? `${c.kind.toLowerCase()} — ${c.interval.name}` : null);
      break;
    }
    case "delete_ceremony_note":
    case "delete_ceremony_action": {
      const id = str(toolName === "delete_ceremony_note" ? args.noteId : args.actionId);
      const where = { id: id ?? "", ceremony: { orgId } };
      const select = { text: true, ceremony: { select: { interval: { select: { projectId: true } } } } };
      const r = !id ? null : toolName === "delete_ceremony_note" ? await prisma.retroNote.findFirst({ where, select }) : await prisma.retroActionItem.findFirst({ where, select });
      add(id, r && (await projectReadable(ctx, r.ceremony.interval.projectId, "SPRINT_READ")) ? clip(r.text) : null);
      break;
    }
    case "delete_comment": {
      const id = str(args.commentId);
      const c = id
        ? await prisma.comment.findFirst({
            where: { id, orgId, deletedAt: null },
            select: { content: true, authorId: true, visibility: true, workItem: { select: { projectId: true } } },
          })
        : null;
      const readable = !!c && !!c.workItem && (c.visibility === "PUBLIC" || c.authorId === ctx.userId) && (await projectReadable(ctx, c.workItem.projectId, "COMMENT_READ"));
      add(id, readable ? clip(c!.content) : null);
      break;
    }
    case "delete_milestone": {
      const id = str(args.milestoneId);
      const m = id ? await prisma.milestone.findFirst({ where: { id, orgId }, select: { title: true, projectId: true } }) : null;
      add(id, m && (await projectReadable(ctx, m.projectId, "PROJECT_READ")) ? m.title : null);
      break;
    }
    case "delete_note":
    case "share_note": {
      const id = str(args.noteId);
      const n = id ? await prisma.note.findFirst({ where: { id, orgId }, select: { title: true, authorId: true, visibility: true } }) : null;
      // Only a note the caller wrote, or one the whole org sees: never a title they couldn't open.
      add(id, n && (n.authorId === ctx.userId || n.visibility === "ORG") ? n.title || "(untitled note)" : null);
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
        add(id, r && (await projectReadable(ctx, r.projectId, "ITEM_READ")) ? `${r.project.key}-${r.ticketNumber} ${clip(r.title)}` : null);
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
        (await projectReadable(ctx, i.projectId, "ITEM_READ")) ? `${i.project.key}-${i.ticketNumber} ${clip(i.title, 50)}` : "an item you can't open";
      add(id, l ? `${await name(l.sourceItem)} · ${l.type.toLowerCase().replace(/_/g, " ")} · ${await name(l.targetItem)}` : null);
      break;
    }
    case "delete_objective": {
      const id = str(args.objectiveId);
      const o = id ? await prisma.objective.findFirst({ where: { id, orgId }, select: { title: true, projectId: true } }) : null;
      add(id, o && (await projectReadable(ctx, o.projectId, "OKR_READ")) ? o.title : null);
      break;
    }
    case "delete_meeting": {
      const id = str(args.meetingId);
      const m = id ? await prisma.syncMeeting.findFirst({ where: { id, orgId }, select: { title: true, projectId: true } }) : null;
      add(id, m && (await canReadMeeting(ctx.auth, m.projectId)) ? m.title || "(untitled meeting)" : null);
      break;
    }
    case "delete_board": {
      const id = str(args.boardId);
      const b = id ? await readableBoard(ctx, str(args.projectId) ?? "", id) : null;
      add(id, b && !("error" in b) ? b.board.name : null);
      break;
    }
    case "delete_saved_view":
    case "share_saved_view": {
      const id = str(args.viewId);
      const list = id ? await listSavedViews({}, ctx) : null;
      const views = list && "views" in list ? (list.views as { id: string; name: string }[]) : [];
      add(id, views.find((v) => v.id === id)?.name ?? null);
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
    const view: ConfirmationView = {
      id,
      state: confirmationState(row),
      clickable: row.clickable,
      toolName: row.toolName,
      args,
      targets: row.clickable ? await targetLabels(row.toolName, args, ctx) : [],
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
