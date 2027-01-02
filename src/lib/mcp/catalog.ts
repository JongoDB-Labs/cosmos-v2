/**
 * What an outside AI app can do in Cosmos: an explicit list over the
 * assistant's tools, so a new assistant tool is never exposed by itself. Names,
 * inputs and authorization are the assistant's own (lib/ai/tools, executors);
 * this says only which are offered, to which scope, and whether they write.
 *
 * What deletes, changes many things at once, shares something or changes who is
 * on a project is offered as a REQUEST (`approval`): calling it changes
 * nothing, and its person approves it in Cosmos (approvals.server.ts).
 *
 * Left out on purpose:
 *  - closing a ceremony: the facilitator's, in the room;
 *  - `fetch_url` and every connector (Google, Slack, Jira…): Cosmos would be
 *    lending out its network position and other services' tokens;
 *  - finance and CRM: money and people's contact details;
 *  - the tools that call Cosmos's own model (sprint briefs, transcripts): the
 *    app has one;
 *  - organization settings, roles, security and webhooks.
 *
 * catalog.db.test.ts holds every tool here to working with its scope.
 */
import { cosmosTools } from "@/lib/ai/tools";
import { readingTools } from "@/lib/ai/tools/reading";
import type { ApiKeyScope, ApprovalScope } from "@/lib/auth/api-key-scopes";

/** The definition behind a name: the assistant's own, or one of the few made for here. */
export const toolDefinition = (name: string) => [...cosmosTools, ...readingTools].find((t) => t.name === name);

export interface McpTool {
  name: string;
  title: string;
  /** The scope a token needs to be offered it. The executor still checks the person's permissions. */
  scope: ApiKeyScope | ApprovalScope;
  write: boolean;
  /** Calling it only asks: nothing happens until the person approves it in Cosmos. */
  approval?: boolean;
  /** Calling it again with the same arguments changes nothing more. */
  idempotent?: boolean;
  /**
   * What it touches belongs to no project, so a credential limited to some
   * projects isn't offered it: there is nothing to hold it to.
   */
  orgWide?: boolean;
  /**
   * Arguments the app doesn't get, for what they would reach: another service
   * through someone's own connection.
   */
  without?: readonly string[];
  /** The tool's description, where the assistant's describes something left out here. */
  description?: string;
}

const read = (name: string, title: string, scope: ApiKeyScope = "read"): McpTool => ({ name, title, scope, write: false });
const write = (name: string, title: string, scope: ApiKeyScope, idempotent = false): McpTool => ({ name, title, scope, write: true, idempotent });
const ask = (name: string, title: string, scope: ApprovalScope): McpTool => ({ name, title, scope, write: true, approval: true });
const orgWide = (tool: McpTool): McpTool => ({ ...tool, orgWide: true });

export const MCP_TOOLS: readonly McpTool[] = [
  read("list_projects", "List projects"),
  read("list_project_members", "List a project's members"),
  read("list_teams", "List a project's teams"),
  read("search_work_items", "Search work items"),
  read("describe_cql", "Explain the search language"),
  read("query_work_items", "Find work items"),
  read("list_work_items", "List a project's work items"),
  read("get_work_item", "Read a work item"),
  read("list_comments", "List comments"),
  read("list_item_links", "List links between items"),
  read("list_saved_views", "List saved filters"),
  read("list_intervals", "List sprints"),
  read("list_milestones", "List milestones"),
  read("list_objectives", "List objectives"),
  read("list_goals", "List goals"),
  read("list_kpis", "List KPIs"),
  read("list_documents", "List documents"),
  read("list_feedback", "List feedback"),

  write("create_work_item", "Create a work item", "items:write"),
  write("update_work_item", "Update a work item", "items:write", true),
  // Reads, but only someone who may move the item is told where it can go.
  read("list_transitions", "List status changes", "items:write"),
  write("transition_item", "Change an item's status", "items:write"),
  write("archive_work_item", "Archive or restore an item", "items:write", true),
  write("add_comment", "Add a comment", "items:write"),
  write("link_items", "Link two items", "items:write", true),
  write("update_project", "Update a project", "planning:write", true),
  write("create_feedback", "Send feedback", "items:write"),

  orgWide(write("create_project", "Create a project", "projects:create")),

  write("create_interval", "Create a sprint", "planning:write"),
  write("update_interval", "Update a sprint", "planning:write", true),
  write("create_milestone", "Create a milestone", "planning:write"),
  write("update_milestone", "Update a milestone", "planning:write", true),
  write("create_objective", "Create an objective", "planning:write"),
  write("update_objective", "Update an objective", "planning:write", true),
  write("create_key_result", "Create a key result", "planning:write"),
  write("update_key_result", "Update a key result", "planning:write", true),
  write("add_kr_checkin", "Check in on a key result", "planning:write"),
  write("link_key_result_item", "Link an item to a key result", "planning:write", true),
  write("create_goal", "Create a goal", "planning:write"),
  write("update_goal", "Update a goal", "planning:write", true),
  write("create_kpi", "Create a KPI", "planning:write"),
  write("update_kpi", "Update a KPI", "planning:write", true),

  read("get_document", "Read a document", "notes:read"),
  read("semantic_search", "Search by meaning", "notes:read"),
  read("list_meetings", "List meetings", "notes:read"),
  read("get_meeting", "Read a meeting", "notes:read"),
  orgWide(read("list_notes", "List notes", "notes:read")),
  orgWide(read("get_note", "Read a note", "notes:read")),
  {
    ...write("create_meeting", "Create a meeting", "notes:write"),
    without: ["attendeeIds", "teamsMeeting"],
    description:
      "Put a meeting in Cosmos. It invites nobody and adds nothing to anyone's calendar: the person adds attendees in Cosmos. For one under no project, leave projectId out.",
  },
  write("update_meeting", "Update a meeting", "notes:write", true),
  orgWide(write("create_note", "Create a note", "notes:write")),
  orgWide(write("update_note", "Update a note", "notes:write", true)),

  read("list_org_members", "List people", "program:read"),
  read("get_person", "See someone's work", "program:read"),
  read("get_ceremony", "Read a sprint ceremony", "program:read"),
  read("list_boards", "List boards", "program:read"),
  read("get_board", "Read a board", "program:read"),
  read("list_risks", "List risks", "program:read"),
  read("list_blockers", "List blockers", "program:read"),
  read("list_deliverables", "List deliverables", "program:read"),
  read("list_changes", "List change requests", "program:read"),
  orgWide(read("query_compliance_controls", "List compliance controls", "program:read")),
  write("add_pm_comment", "Comment on a risk or deliverable", "program:write"),
  write("create_saved_view", "Save a filter", "program:write"),
  write("update_saved_view", "Update a saved filter", "program:write", true),
  write("promote_ceremony_action", "Turn a ceremony action into an item", "program:write"),
  write("create_risk", "Add a risk", "program:write"),
  {
    ...write("update_risk", "Update a risk", "program:write", true),
    description: "Update a risk that is still open. Its status can be set to OPEN, MONITORING, MITIGATING or ESCALATED; that it was mitigated, or is closed, is recorded by a person in Cosmos.",
  },
  write("create_blocker", "Add a blocker", "program:write"),
  write("update_blocker", "Update a blocker", "program:write", true),
  {
    ...write("create_deliverable", "Add a deliverable", "program:write"),
    description: "Add a deliverable to a project. Whether it was accepted, rejected or sent back for revision is recorded by a person in Cosmos.",
  },
  {
    ...write("update_deliverable", "Update a deliverable", "program:write", true),
    description: "Update a deliverable, with each change in its activity log. Whether it was accepted, rejected or sent back for revision is recorded by a person in Cosmos.",
  },
  {
    ...write("create_change_request", "Add a change request", "program:write"),
    description: "Add a change request, submitted for a person to decide in Cosmos. Its status can be SUBMITTED, UNDER_REVIEW or WITHDRAWN.",
  },
  {
    ...write("update_change_request", "Update a change request", "program:write", true),
    description: "Update a change request that is still undecided. A person approves, rejects or implements it in Cosmos, and after that only they can change it. Its status can be set to SUBMITTED, UNDER_REVIEW or WITHDRAWN.",
  },
  write("add_objective_dependency", "Make one objective depend on another", "program:write", true),
  write("add_ceremony_note", "Add a ceremony note", "program:write"),
  write("update_ceremony_note", "Update a ceremony note", "program:write", true),
  write("add_ceremony_action", "Add a ceremony action", "program:write"),
  write("update_ceremony_action", "Update a ceremony action", "program:write", true),
  write("create_board", "Create a board", "program:write"),
  write("update_board", "Update a board", "program:write", true),
  write("set_board_columns", "Set a board's columns", "program:write", true),
  {
    ...orgWide(write("update_compliance_control", "Update a compliance control", "program:write", true)),
    without: ["status"],
    description: "Change a compliance control's notes or due date. Its status is an assessment, which a person records in Cosmos.",
  },

  read("list_time_entries", "List time entries", "time:read"),
  write("log_time", "Log time", "time:write"),

  ask("delete_work_item", "Ask to delete an item", "destructive:ask"),
  ask("bulk_update_work_items", "Ask to change many items", "destructive:ask"),
  ask("unlink_items", "Ask to remove a link", "destructive:ask"),
  ask("delete_comment", "Ask to delete a comment", "destructive:ask"),
  ask("delete_objective", "Ask to delete an objective", "destructive:ask"),
  ask("delete_milestone", "Ask to delete a milestone", "destructive:ask"),
  ask("delete_board", "Ask to delete a board", "destructive:ask"),
  ask("delete_saved_view", "Ask to delete a saved filter", "destructive:ask"),
  ask("delete_meeting", "Ask to delete a meeting", "destructive:ask"),
  ask("delete_ceremony_note", "Ask to delete a ceremony note", "destructive:ask"),
  ask("delete_ceremony_action", "Ask to delete a ceremony action", "destructive:ask"),
  orgWide(ask("delete_note", "Ask to delete a note", "destructive:ask")),

  ask("share_saved_view", "Ask to share a saved filter", "access:ask"),
  orgWide(ask("share_note", "Ask to share a note", "access:ask")),
  ask("add_project_member", "Ask to add someone to a project", "access:ask"),
  ask("remove_project_member", "Ask to remove someone from a project", "access:ask"),
  ask("add_team_member", "Ask to add someone to a team", "access:ask"),
  ask("remove_team_member", "Ask to remove someone from a team", "access:ask"),
];
