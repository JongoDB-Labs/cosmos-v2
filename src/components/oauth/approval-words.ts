/**
 * What a request would do, in words: the approval page's whole purpose is that
 * nobody approves something they haven't understood. PURE.
 */
import type { Facts } from "@/lib/mcp/approval-facts.server";
import { personRows } from "@/lib/mcp/person-name";

type Args = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : JSON.stringify(v));

const WHO_SEES: Record<string, string> = {
  PRIVATE: "its owner and co-editors", TEAM: "the team", PROJECT: "everyone who can open the project", ORG: "everyone in the organization",
};
/**
 * A note has no co-editors. One marked for a project belongs to none, so the
 * whole organization reads it (lib/notes/access.ts).
 */
const WHO_SEES_NOTE: Record<string, string> = { ...WHO_SEES, PRIVATE: "only you", PROJECT: "everyone in the organization" };

/** Project roles, most able first. */
const RANK = ["MANAGER", "LEAD", "MEMBER", "VIEWER"];

const FOREVER = "This can't be undone.";

interface Words {
  title: string;
  /** What happens, beyond the title. */
  detail?: string;
  /** Each argument worth reading, in words. */
  changes: string[];
  destructive: boolean;
}

/** One label can hold a comma, so each is in its own quotes. */
const quoted = (v: unknown) => (Array.isArray(v) ? v : [v]).map((l) => `“${text(l)}”`).join(", ");
const UNSEEN = "something you can't open";

export function approvalWords(tool: string, args: Args, count: number, names: Record<string, string | null> = {}, facts: Facts = {}): Words {
  const n = (one: string, many: string) => (count === 1 ? one : `${count} ${many}`);
  const gone = (title: string, detail = FOREVER): Words => ({ title, detail, changes: [], destructive: true });
  switch (tool) {
    case "delete_work_item": return gone("Delete this work item?", `Its comments, history and links go too. Its sub-items stay. ${FOREVER}`);
    case "delete_comment": return gone("Delete this comment?", `Its earlier versions, reactions and attachments go too. Replies stay. ${FOREVER}`);
    case "delete_objective": return gone("Delete this objective?", `Its key results, their check-ins, and its links to work and other objectives go too. ${FOREVER}`);
    case "delete_milestone": return gone("Delete this milestone?", `Its link to a phase and to work items go too. Its deliverables stay. ${FOREVER}`);
    case "delete_board": return gone("Delete this board?", `Its columns and dashboard widgets go too, and ${facts.ceremonies === 1 ? "the ceremony" : facts.ceremonies ? `all ${facts.ceremonies} ceremonies` : "any ceremony"} held on it, with the notes and actions. Its work items stay. ${FOREVER}`);
    case "delete_saved_view": return gone("Delete this saved filter?", `Anyone it was shared with loses it, and subscriptions to it stop. ${FOREVER}`);
    case "delete_meeting": return gone("Delete this meeting?", `Its notes, transcript and everyone's updates go too. ${FOREVER}`);
    case "delete_note": return gone("Delete this note?");
    case "delete_ceremony_note": return gone("Delete this ceremony note?");
    case "delete_ceremony_action": return gone("Delete this action?");
    case "unlink_items": return { title: "Remove this link?", detail: "Both items stay.", changes: [], destructive: true };
    case "bulk_update_work_items": {
      const changes = [
        args.status !== undefined && `Status becomes ${names.status ?? UNSEEN}`,
        args.assigneeId !== undefined && (args.assigneeId === null ? "Nobody is assigned" : `Assigned to ${names.assigneeId ?? UNSEEN}`),
        ...(facts.assignee ? personRows(facts.assignee).map((r) => `${r.label}: ${r.value}`) : []),
        args.priority !== undefined && `Priority becomes ${text(args.priority).toLowerCase()}`,
        args.intervalId !== undefined && (args.intervalId === null ? "Taken out of their sprint" : `Moved to ${names.intervalId ?? UNSEEN}`),
        args.addLabels !== undefined && `Labels added: ${quoted(args.addLabels)}`,
        args.removeLabels !== undefined && `Labels removed: ${quoted(args.removeLabels)}`,
      ].filter((c): c is string => typeof c === "string");
      const detail = args.status || args.intervalId ? "Items whose project has no such status or sprint stay as they are." : undefined;
      return { title: `Change ${n("1 work item", "work items")}?`, ...(detail && { detail }), changes, destructive: false };
    }
    case "share_note": return share("note", WHO_SEES_NOTE, args, names, facts);
    case "share_saved_view": return share("saved filter", WHO_SEES, args, names, facts);
    case "add_project_member": {
      const role = text(args.role ?? "MEMBER"), now = facts.currentRole;
      if (now) {
        const less = RANK.indexOf(role) > RANK.indexOf(now);
        return {
          title: "Change this person's role on the project?", ...(less && { detail: "This takes away some of what they can do there now." }),
          changes: [`Role: ${role.toLowerCase()} (now ${now.toLowerCase()})`], destructive: less,
        };
      }
      return { title: "Put this person on the project?", detail: "On a members-only project, this lets them see everything in it.", changes: [`Role: ${role.toLowerCase()}`], destructive: false };
    }
    case "remove_project_member":
      return { title: "Take this person off the project?", detail: "They leave its teams too.", changes: facts.currentRole ? [`Their role now: ${facts.currentRole.toLowerCase()}`] : [], destructive: true };
    case "add_team_member": return { title: "Put this person on the team?", changes: [args.isLead === true ? "As its lead" : "Not as its lead"], destructive: false };
    case "remove_team_member": return { title: "Take this person off the team?", changes: facts.leadsTeam ? ["They lead it now"] : [], destructive: true };
    default: return { title: `Allow "${tool.replace(/_/g, " ")}"?`, changes: Object.entries(args).map(([k, v]) => `${k}: ${text(v)}`), destructive: true };
  }
}

const share = (what: string, who: Record<string, string>, args: Args, names: Record<string, string | null>, facts: Facts): Words => ({
  title: `Change who can see this ${what}?`,
  changes: [
    `It will be visible to ${who[String(args.visibility)] ?? text(args.visibility)}`,
    facts.visibility !== undefined && `Until now: ${who[facts.visibility] ?? facts.visibility}`,
    args.projectId !== undefined && `Project: ${names.projectId ?? UNSEEN}`,
    names.projectKey && `Project key: ${names.projectKey}`,
    args.teamId !== undefined && `Team: ${names.teamId ?? UNSEEN}`,
    names.teamProject && `The team's project: ${names.teamProject}`,
    names.teamProjectKey && `The team's project key: ${names.teamProjectKey}`,
  ].filter((c): c is string => typeof c === "string"),
  destructive: false,
});
