/**
 * What the approval page says beyond a thing's name: where it is, how it is
 * now, and what it says. Read as the person, so nothing they couldn't open is
 * shown, and hashed with the rest of the page (approvals.server.ts), so a
 * change to any of it sends them back to read again.
 */
import { assertProjectRead, type ToolContext } from "@/lib/ai/executors/_ctx";
import { confirmationHash } from "@/lib/ai/confirmation-hash";
import { prisma } from "@/lib/db/client";
import { escapeLike } from "@/lib/query/like";

type Args = Record<string, unknown>;
const id = (v: unknown) => String(v ?? "");

export interface Facts {
  /** Their role on the project as it stands; absent when they aren't on it. */
  currentRole?: string;
  leadsTeam?: boolean;
  /** Who can see the thing being shared, as it stands. */
  visibility?: string;
  /** The start of the text that would be shared or deleted. */
  excerpt?: string;
  /** All of that text, hashed: the page shows only its start. */
  textHash?: string;
  /** Ceremonies held on the board. */
  ceremonies?: number;
}

const EXCERPT = 400;
const textFacts = (text: string): Facts => ({
  ...(text.trim() && { excerpt: text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text }),
  textHash: confirmationHash(text),
});

/**
 * A person as the approver can tell them apart. A display name is whatever its
 * owner typed, so the address they sign in with is always beside it, and a
 * name two people share is said to be.
 */
export async function personNamed(orgId: string, userId: string): Promise<string | null> {
  const m = await prisma.orgMember.findFirst({ where: { orgId, userId, removedAt: null }, select: { user: { select: { displayName: true, email: true } } } });
  if (!m) return null;
  const name = m.user.displayName.trim();
  if (!name) return m.user.email;
  const others = await prisma.orgMember.count({
    where: { orgId, removedAt: null, userId: { not: userId }, user: { displayName: { equals: escapeLike(name), mode: "insensitive" } } },
  });
  return `${name} (${m.user.email})${others ? ` · ${others === 1 ? "someone else here has" : `${others} others here have`} the same name` : ""}`;
}

/** The project each target is in, by target id; null for one in no project. */
async function projectIds(tool: string, args: Args, ids: readonly string[], orgId: string): Promise<Map<string, string | null>> {
  const one = (target: unknown, projectId: string | null | undefined): Map<string, string | null> => (projectId === undefined ? new Map() : new Map([[id(target), projectId]]));
  switch (tool) {
    case "delete_work_item":
    case "bulk_update_work_items": {
      const rows = await prisma.workItem.findMany({ where: { orgId, id: { in: tool === "delete_work_item" ? [id(args.itemId)] : [...ids] } }, select: { id: true, projectId: true } });
      return new Map(rows.map((r) => [r.id, r.projectId]));
    }
    case "unlink_items":
      return one(args.linkId, (await prisma.workItemLink.findFirst({ where: { orgId, id: id(args.linkId) }, select: { sourceItem: { select: { projectId: true } } } }))?.sourceItem.projectId);
    case "delete_comment":
      return one(args.commentId, (await prisma.comment.findFirst({ where: { orgId, id: id(args.commentId) }, select: { workItem: { select: { projectId: true } } } }))?.workItem?.projectId);
    case "delete_objective":
      return one(args.objectiveId, (await prisma.objective.findFirst({ where: { orgId, id: id(args.objectiveId) }, select: { projectId: true } }))?.projectId);
    case "delete_milestone":
      return one(args.milestoneId, (await prisma.milestone.findFirst({ where: { orgId, id: id(args.milestoneId) }, select: { projectId: true } }))?.projectId);
    case "delete_board":
      // The label was read through the board service, which takes the board only in this project.
      return one(args.boardId, id(args.projectId));
    case "delete_meeting":
      return one(args.meetingId, (await prisma.syncMeeting.findFirst({ where: { orgId, id: id(args.meetingId) }, select: { projectId: true } }))?.projectId);
    case "delete_saved_view":
    case "share_saved_view":
      return one(args.viewId, (await prisma.savedView.findFirst({ where: { orgId, id: id(args.viewId) }, select: { projectId: true } }))?.projectId);
    case "delete_ceremony_note":
    case "delete_ceremony_action": {
      const where = { ceremony: { orgId } };
      const select = { ceremony: { select: { interval: { select: { projectId: true } } } } };
      const note = tool === "delete_ceremony_note";
      const r = note
        ? await prisma.retroNote.findFirst({ where: { ...where, id: id(args.noteId) }, select })
        : await prisma.retroActionItem.findFirst({ where: { ...where, id: id(args.actionId) }, select });
      return one(note ? args.noteId : args.actionId, r?.ceremony.interval.projectId);
    }
    case "delete_note":
    case "share_note":
      return one(args.noteId, null);
    case "add_project_member":
    case "remove_project_member":
      return one(args.projectId, id(args.projectId));
    case "add_team_member":
    case "remove_team_member":
      return one(args.teamId, (await prisma.team.findFirst({ where: { orgId, id: id(args.teamId) }, select: { projectId: true } }))?.projectId);
    default:
      return new Map();
  }
}

/** Where each target is: "Launch (LAU)", or that it is in no project. Null where they can't open the project. */
export async function targetPlaces(tool: string, args: Args, ids: readonly string[], ctx: ToolContext): Promise<Map<string, string | null>> {
  const of = await projectIds(tool, args, ids, ctx.orgId);
  const wanted = [...new Set([...of.values()].filter((p) => p !== null))];
  // SCOPING NOTE: each is named only once assertProjectRead, below, lets this person open it.
  const rows = await prisma.project.findMany({ where: { orgId: ctx.orgId, id: { in: wanted } }, select: { id: true, key: true, name: true } });
  const named = new Map<string, string | null>();
  for (const p of rows) named.set(p.id, (await assertProjectRead(ctx, p.id, "PROJECT_READ")) ? null : `${p.name} (${p.key})`);
  return new Map([...of].map(([target, p]) => [target, p === null ? "Not in a project" : (named.get(p) ?? null)]));
}

/** How the thing is now. Called only for targets the person was shown to be able to open. */
export async function factsOf(tool: string, args: Args, orgId: string): Promise<Facts> {
  switch (tool) {
    case "add_project_member":
    case "remove_project_member": {
      const pm = await prisma.projectMember.findFirst({ where: { projectId: id(args.projectId), orgMember: { orgId, userId: id(args.userId), removedAt: null } }, select: { role: true } });
      return pm ? { currentRole: pm.role } : {};
    }
    case "add_team_member":
    case "remove_team_member": {
      const tm = await prisma.teamMember.findFirst({ where: { teamId: id(args.teamId), projectMember: { orgMember: { orgId, userId: id(args.userId), removedAt: null } } }, select: { isLead: true } });
      return tm ? { leadsTeam: tm.isLead } : {};
    }
    case "share_note":
    case "delete_note": {
      const n = await prisma.note.findFirst({ where: { orgId, id: id(args.noteId) }, select: { content: true, visibility: true } });
      return n ? { visibility: n.visibility, ...textFacts(n.content) } : {};
    }
    case "delete_comment": {
      const c = await prisma.comment.findFirst({ where: { orgId, id: id(args.commentId) }, select: { content: true } });
      return c ? textFacts(c.content) : {};
    }
    case "share_saved_view": {
      const v = await prisma.savedView.findFirst({ where: { orgId, id: id(args.viewId) }, select: { visibility: true } });
      return v ? { visibility: v.visibility } : {};
    }
    case "delete_board":
      return { ceremonies: await prisma.sprintCeremony.count({ where: { orgId, boardId: id(args.boardId) } }) };
    default:
      return {};
  }
}
