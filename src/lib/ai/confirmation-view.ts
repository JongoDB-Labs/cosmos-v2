import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { assertProjectRead, type ToolContext } from "./executors/_ctx";
import { isBoundEmail } from "./executors/google";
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

/** The names of what a click-eligible call acts on, each read with the caller's own access. */
async function targetLabels(toolName: string, args: Record<string, unknown>, ctx: ToolContext): Promise<{ id: string; label: string | null }[]> {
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
