/**
 * What an outside AI app can do in Cosmos: an explicit list over the
 * assistant's tools, so a new assistant tool is never exposed by itself. Names,
 * inputs and authorization are the assistant's own (lib/ai/tools, executors);
 * this says only which are offered, to which scope, and whether they write.
 *
 * Left out on purpose:
 *  - anything that deletes, shares, or changes who has access (`confirm`
 *    tools), and removing links: a person must approve those, which MCP can't
 *    ask for yet;
 *  - `fetch_url` and every connector (Google, Slack, Jira…): Cosmos would be
 *    lending out its network position and other services' tokens;
 *  - finance and CRM: money and people's contact details;
 *  - tools whose permission no scope carries (boards, meetings, notes, risks'
 *    lists): they would only ever be refused. catalog.db.test.ts holds every
 *    tool here to working with its scope.
 */
import type { ApiKeyScope } from "@/lib/auth/api-key-scopes";

export interface McpTool {
  name: string;
  title: string;
  /** The scope a token needs to be offered it. The executor still checks the person's permissions. */
  scope: ApiKeyScope;
  write: boolean;
  /** Calling it again with the same arguments changes nothing more. */
  idempotent?: boolean;
}

const read = (name: string, title: string, scope: ApiKeyScope = "read"): McpTool => ({ name, title, scope, write: false });
const write = (name: string, title: string, scope: ApiKeyScope, idempotent = false): McpTool => ({ name, title, scope, write: true, idempotent });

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

  write("create_project", "Create a project", "projects:create"),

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

  read("list_time_entries", "List time entries", "time:read"),
  write("log_time", "Log time", "time:write"),
];
