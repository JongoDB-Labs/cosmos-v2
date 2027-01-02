/**
 * What the approval page says beyond a thing's name: where it is, how it is
 * now, and what it says. Read as the person, so nothing they couldn't open is
 * shown, and hashed with the rest of the page (approvals.server.ts), so a
 * change to any of it sends them back to read again.
 */
import { assertProjectRead, type ToolContext } from "@/lib/ai/executors/_ctx";
import { confirmationHash } from "@/lib/ai/confirmation-hash";
import { prisma } from "@/lib/db/client";
import { memberDisclosure } from "@/lib/members/scoped-roster.server";
import type { AuthContext } from "@/lib/rbac/check";
import { cutShort, label, mixesAlphabets, nameKey, plainText, shownName, type Label, type Person } from "./person-name";

type Args = Record<string, unknown>;
const id = (v: unknown) => String(v ?? "");

/** A project, its key apart from its name: a name can say anything, another's key included. */
export interface Place {
  name: string;
  key: string;
}

export interface Facts {
  /** Who a bulk change assigns to; their name is among the page's `names`. */
  assignee?: Person;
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
  ...(text.trim() && { excerpt: cutShort(text, EXCERPT) }),
  textHash: confirmationHash(text),
});

/**
 * A person as the approver can tell them apart: the name they chose
 * (person-name.ts), and apart from it the address they sign in with, which is
 * theirs alone. Who is shown, and whether with an address, is the member list's
 * own rule (`memberDisclosure`). Names are compared as read, so in code and not
 * by the database.
 */
export async function personNamed(auth: AuthContext, id: string): Promise<({ name: string } & Person) | null> {
  const userId = id.toLowerCase();
  const disclosure = await memberDisclosure(auth);
  if (!disclosure.inRoster(userId)) return null;
  const members = await prisma.orgMember.findMany({ where: { orgId: auth.orgId, removedAt: null }, select: { userId: true, user: { select: { displayName: true, email: true } } } });
  const m = members.find((x) => x.userId === userId);
  if (!m) return null;
  const key = nameKey(m.user.displayName);
  return {
    name: shownName(m.user.displayName), email: disclosure.emails ? plainText(m.user.email) : null,
    // Two people with no usable name aren't namesakes.
    sameName: key !== "" && members.some((x) => x.userId !== userId && nameKey(x.user.displayName) === key),
    mixedAlphabets: mixesAlphabets(m.user.displayName),
  };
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
    case "close_ceremony":
      return one(args.ceremonyId, (await prisma.sprintCeremony.findFirst({ where: { orgId, id: id(args.ceremonyId) }, select: { interval: { select: { projectId: true } } } }))?.interval.projectId);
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

/** Where each target is, or "none" for one in no project. Null where they can't open the project. */
export async function targetPlaces(tool: string, args: Args, ids: readonly string[], ctx: ToolContext): Promise<Map<string, Place | "none" | null>> {
  const of = await projectIds(tool, args, ids, ctx.orgId);
  const wanted = [...new Set([...of.values()].filter((p) => p !== null))];
  // SCOPING NOTE: each is named only once assertProjectRead, below, lets this person open it.
  const rows = await prisma.project.findMany({ where: { orgId: ctx.orgId, id: { in: wanted } }, select: { id: true, key: true, name: true } });
  const named = new Map<string, Record<keyof Place, Label> | null>();
  for (const p of rows) named.set(p.id, (await assertProjectRead(ctx, p.id, "PROJECT_READ")) ? null : { name: label`${p.name}`, key: label`${p.key}` });
  return new Map([...of].map(([target, p]) => [target, p === null ? "none" : (named.get(p) ?? null)]));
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
