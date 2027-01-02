/**
 * What an approval request asks for, in the one form that is stored, shown,
 * hashed and run. Read once, with the executor's own parser, when the app asks:
 * the executor takes "me", "None" and an id in capitals, and a page that read
 * them any other way would have a person approve words that aren't what runs.
 */
import type { z } from "zod";
import { boardRef } from "@/lib/ai/executors/boards";
import { readBulkInput } from "@/lib/ai/executors/bulk";
import { actionRefSchema, deleteNoteSchema as deleteCeremonyNoteSchema } from "@/lib/ai/executors/ceremonies";
import { deleteCommentSchema } from "@/lib/ai/executors/comments";
import { deleteSchema as deleteMeetingSchema } from "@/lib/ai/executors/meetings";
import { deleteSchema as deleteMilestoneSchema } from "@/lib/ai/executors/milestones";
import { deleteNoteSchema, shareNoteSchema } from "@/lib/ai/executors/notes";
import { deleteObjectiveSchema } from "@/lib/ai/executors/okrs";
import { removeMemberSchema, removeTeamMemberSchema, setMemberSchema, teamMemberSchema } from "@/lib/ai/executors/people";
import { deleteSchema as deleteViewSchema, shareSchema } from "@/lib/ai/executors/saved-views";
import { deleteWorkItemSchema, unlinkItemsSchema } from "@/lib/ai/executors/work-items";
import { assertProjectRead, type ToolContext } from "@/lib/ai/executors/_ctx";
import { prisma } from "@/lib/db/client";

type Args = Record<string, unknown>;
type Read = { args: Args } | { error: string };
type Reader = (input: Args, ctx: ToolContext) => Read | Promise<Read>;

const by = (schema: z.ZodType): Reader => (input) => {
  const parsed = schema.safeParse(input);
  return parsed.success
    ? { args: parsed.data as Args }
    : { error: `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
};

const readBulk: Reader = (input, ctx) => {
  const read = readBulkInput(input, ctx);
  if ("error" in read) return { error: read.error };
  const { addLabels, removeLabels, ...rest } = read.d;
  // The executor adds, then removes: a label in both is only removed.
  const remove = [...new Set(removeLabels ?? [])];
  const add = [...new Set(addLabels ?? [])].filter((l) => !remove.includes(l));
  return { args: { ...rest, ...(add.length && { addLabels: add }), ...(remove.length && { removeLabels: remove }) } };
};

/** Where it will be shared, in full: the executor fills a missing project or team from the filter as it is then. */
const readShareView: Reader = async (input, ctx) => {
  const read = await by(shareSchema)(input, ctx);
  if ("error" in read) return read;
  const { viewId, visibility, projectId, teamId } = read.args as z.infer<typeof shareSchema>;
  const now = await prisma.savedView.findFirst({ where: { id: viewId, orgId: ctx.orgId }, select: { projectId: true, teamId: true } });
  if (visibility === "PROJECT") {
    const to = projectId ?? now?.projectId;
    return to ? { args: { viewId, visibility, projectId: to } } : { error: "Say which project to share it with (projectId)." };
  }
  if (visibility === "TEAM") {
    const to = teamId ?? now?.teamId;
    return to ? { args: { viewId, visibility, teamId: to } } : { error: "Say which team to share it with (teamId)." };
  }
  return { args: { viewId, visibility } };
};

const READERS: Record<string, Reader> = {
  delete_work_item: by(deleteWorkItemSchema),
  bulk_update_work_items: readBulk,
  unlink_items: by(unlinkItemsSchema),
  delete_comment: by(deleteCommentSchema),
  delete_objective: by(deleteObjectiveSchema),
  delete_milestone: by(deleteMilestoneSchema),
  delete_board: by(boardRef),
  delete_saved_view: by(deleteViewSchema),
  delete_meeting: by(deleteMeetingSchema),
  delete_ceremony_note: by(deleteCeremonyNoteSchema),
  delete_ceremony_action: by(actionRefSchema),
  delete_note: by(deleteNoteSchema),
  share_note: by(shareNoteSchema),
  share_saved_view: readShareView,
  // The role it gives when none is named, said out loud.
  add_project_member: by(setMemberSchema.transform((d) => ({ ...d, role: d.role ?? "MEMBER" }))),
  remove_project_member: by(removeMemberSchema),
  add_team_member: by(teamMemberSchema.transform((d) => ({ ...d, isLead: d.isLead ?? false }))),
  remove_team_member: by(removeTeamMemberSchema),
};

/** Ids as the database writes them, so that one in capitals is the same thing everywhere. */
const plainIds = (args: Args): Args => Object.fromEntries(Object.entries(args).map(([k, v]) =>
  /(^id|Id)$/.test(k) && typeof v === "string" ? [k, v.toLowerCase()]
    : k === "ids" && Array.isArray(v) ? [k, [...new Set(v.map((id) => String(id).toLowerCase()))]] : [k, v]));

/** `input` as it will be stored, shown and run, or why it can't be. */
export async function readApprovalArgs(tool: string, input: Args, ctx: ToolContext): Promise<Read> {
  const reader = READERS[tool];
  if (!reader) return { error: "This can't be asked for." };
  const read = await reader(input, ctx);
  return "error" in read ? read : { args: plainIds(read.args) };
}

/**
 * Why approving would do nothing, when `ctx` can see that it would: the page's
 * words would otherwise promise a change. Null too where they can't see, so an
 * app learns nothing here about a project it can't open.
 */
export async function nothingToDo(tool: string, args: Args, ctx: ToolContext): Promise<string | null> {
  const { orgId } = ctx;
  const person = { orgMember: { orgId, userId: String(args.userId), removedAt: null } };
  if (typeof args.userId === "string" && (await assertProjectRead(ctx, String(args.projectId), "PROJECT_READ"))) return null;
  switch (tool) {
    case "add_team_member": {
      const on = await prisma.teamMember.count({ where: { teamId: String(args.teamId), projectMember: { projectId: String(args.projectId), orgMember: { ...person.orgMember, removedAt: null } } } });
      return on > 0 ? "This person is already on the team, so there is nothing to approve." : null;
    }
    case "add_project_member": {
      const pm = await prisma.projectMember.findFirst({ where: { projectId: String(args.projectId), orgMember: { ...person.orgMember, removedAt: null } }, select: { role: true } });
      return pm?.role === args.role ? "This person already has that role on the project, so there is nothing to approve." : null;
    }
    case "share_note": {
      const n = await prisma.note.findFirst({ where: { orgId, id: String(args.noteId), authorId: ctx.userId }, select: { visibility: true } });
      return n?.visibility === args.visibility ? "This note is already shared that way, so there is nothing to approve." : null;
    }
    case "share_saved_view": {
      const v = await prisma.savedView.findFirst({ where: { orgId, id: String(args.viewId), ownerId: ctx.userId }, select: { visibility: true, projectId: true, teamId: true } });
      const same = !!v && v.visibility === args.visibility && v.projectId === (args.projectId ?? null) && v.teamId === (args.teamId ?? null);
      return same ? "This filter is already shared that way, so there is nothing to approve." : null;
    }
    default:
      return null;
  }
}
