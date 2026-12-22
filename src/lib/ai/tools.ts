import { connectorToolDefs } from "./connectors";
import { DRAFT_CHUNK_MAX } from "@/lib/openapi/schemas/work-item-batch";
import { workItemTools } from "./tools/work-items";
import { cqlTools } from "./tools/cql";
import { noteTools } from "./tools/notes";
import { commentTools } from "./tools/comments";
import { timeTools } from "./tools/time";
import { financeTools } from "./tools/finance";
import { accountingTools } from "./tools/accounting";
import { projectTools } from "./tools/projects";
import { utilityTools } from "./tools/utility";
import { ragTools } from "./tools/rag";
import { complianceTools } from "./tools/compliance";
import { pmRegisterTools } from "./tools/pm-register";
import { okrTools } from "./tools/okrs";
import { milestoneTools } from "./tools/milestones";
import { teamTools } from "./tools/teams";
import { feedbackTools } from "./tools/feedback";
import { meetingTools } from "./tools/meetings";
import { goalsKpisTools } from "./tools/goals-kpis";
import { boardTools } from "./tools/boards";
import { documentTools } from "./tools/documents";
import { crmTools } from "./tools/crm";
import { peopleTools } from "./tools/people";
import { bulkTools } from "./tools/bulk";
import { savedViewTools } from "./tools/saved-views";
import { ceremonyTools } from "./tools/ceremonies";

export interface ToolDefinition {
  name: string;
  description: string;
  /**
   * The coarse data-domain this tool acts in, for an org's AgentPolicy
   * `deniedDomains`. REQUIRED of a plugin-contributed tool and ignored on a
   * core one, whose domain lives in `policy/domains.ts` instead.
   *
   * Without it a plugin tool resolves to DEFAULT_DOMAIN ("utility"), so an org
   * that denied `work_items` would not block a plugin tool that reads work
   * items. `pluginToolDefs` therefore DROPS a plugin tool that does not declare
   * a known domain, rather than letting it through under the wrong one.
   */
  domain?: string;
  /**
   * A confirm-class tool: it deletes, removes someone, closes a ceremony, or
   * changes many things at once. The agent loop runs it only after the user
   * has seen a preview and answered (see `confirmation.ts`). Every tool whose
   * name matches `nameIsConfirmClass` must carry this tag; an arch test fails
   * otherwise.
   */
  confirm?: boolean;
  /**
   * The tool can create a work item. The agent loop lets at most
   * `ITEM_CREATE_CAP` such calls create an item in one run and refuses the
   * rest before they run (see `item-creating.ts`). Every core tool that can
   * reach a `create…` writer of `work-items/write.server.ts` must carry this
   * tag; an arch test fails otherwise.
   */
  createsWorkItems?: true;
  /**
   * For a confirm-class tool: the arguments that name what the call acts on
   * (`delete_board`: `boardId`; `add_team_member`: `userId`). The preview
   * counts these ids and the confirmation binds them. An argument that only
   * says where (a `projectId`) or sets a value (an `assigneeId`) is not a
   * target. Without it every `…Id` argument counts, which a plugin's tool still
   * gets; `bulk_update_work_items` resolves its selection instead.
   */
  confirmTargets?: readonly string[];
  /**
   * For a confirm-class tool that acts on no stored item (sending an email,
   * posting a message, fetching a link): the preview is one action, bound to
   * the exact arguments, instead of a count of target ids.
   */
  confirmSingleAction?: boolean;
  /**
   * JSON Schema describing the tool's parameters.
   * Named `input_schema` to mirror Anthropic's native tool_use shape — the
   * Claude CLI text protocol does not care about the field name, but other
   * callers (and our `formatToolsForSystemPrompt` helper) expect this key.
   */
  input_schema: Record<string, unknown>;
}

/**
 * Render the cosmos tool catalog into the text block that gets concatenated
 * onto the system prompt for `claude -p` subprocess invocations. The model
 * is instructed elsewhere to emit `TOOL_CALL: {"name":..., "arguments":...}`
 * for any call it wants to make.
 */
export function formatToolsForSystemPrompt(tools: ToolDefinition[]): string {
  return tools
    .map(
      (t) =>
        `Tool: ${t.name} — ${t.description}\nParameters: ${JSON.stringify(t.input_schema)}`
    )
    .join("\n\n");
}

export const cosmosTools: ToolDefinition[] = [
  {
    name: "query_work_items",
    description: "Search and filter work items in the project. Returns matching items with their status, assignee, priority, interval, parentId (the item they sit under, or null), teamId (the team that owns it, or null) and archived. Archived items are left out unless includeArchived is true. For anything across projects, by date, label, sprint, history or text, use search_work_items when it is available.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID to search in" },
        query: { type: "string", description: "Text search query for title/description" },
        status: { type: "string", description: "Column category filter: TODO, IN_PROGRESS, DONE, CANCELLED" },
        assigneeId: { type: "string", description: "Filter by assignee user ID" },
        priority: { type: "string", description: "Filter by priority: CRITICAL, HIGH, MEDIUM, LOW" },
        intervalId: { type: "string", description: "Filter by interval ID" },
        workItemTypeId: { type: "string", description: "Filter by work item type ID" },
        parentId: { type: "string", description: "Only the direct children of this work item (e.g. an epic's id)" },
        teamId: {
          type: "string",
          description:
            "Only this team's work (an id from list_teams): items the team owns, plus unowned items assigned to its members",
        },
        includeArchived: { type: "boolean", description: "Also list archived items (default false); each item says `archived: true` or false" },
        limit: { type: "number", description: "Max results (default 20)" },
      },
      required: [],
    },
  },
  {
    name: "create_work_item",
    createsWorkItems: true,
    description:
      "Create a new work item. Pass `type` (e.g. 'task', 'story', 'bug', 'epic' — sector-aware lookup) OR a specific `workItemTypeId`. `columnKey` defaults to 'todo'. Returns `assigneeName` alongside `assigneeId` — report the NAME back to the user. If `draft_work_item_batch` is in your tools, use it instead for more than 3 items, or when the user wants to review first.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID" },
        title: { type: "string", description: "Title of the work item" },
        type: {
          type: "string",
          description:
            "Short type name (task/story/bug/epic) or a full key like 'software.task'. Resolved against the project's template sector.",
        },
        workItemTypeId: { type: "string", description: "Specific WorkItemType id (alternative to `type`)" },
        columnKey: { type: "string", description: "Board column key (default 'todo')" },
        description: { type: "string" },
        priority: { type: "string", enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW"] },
        assigneeId: { type: "string", description: "Assignee user ID" },
        intervalId: { type: "string", description: "Interval ID to assign to" },
        parentId: { type: "string", description: "Parent work item ID for subtasks" },
        storyPoints: { type: "number", description: "Story points estimate" },
        dueDate: { type: "string", description: "Due date as a calendar day YYYY-MM-DD (no time, no timezone)" },
        startDate: { type: "string", description: "Start date as a calendar day YYYY-MM-DD (no time, no timezone)" },
      },
      required: ["projectId", "title"],
    },
  },
  {
    name: "draft_work_item_batch",
    description:
      "Draft a plan of many work items for the user to review. It creates NO work items: the user opens the draft, reviews it (timeline, capacity, checks) and clicks Create. " +
      `Send at most ${DRAFT_CHUNK_MAX} rows per call. For a larger plan, send the first chunk without batchId, then each next chunk with the batchId and revision the previous call returned, so every chunk lands in one draft. Send parents before their children. ` +
      "Each row needs a unique tempId (unique across the whole draft); a row names its parent by that tempId, or by an existing item's id. " +
      "Ask the user which PI and team to use when that is unclear. " +
      "When done, say how many items you drafted and that nothing is created until they review it and click Create. Never say the items were created.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID" },
        piIntervalId: { type: "string", description: "The Program Increment (an interval id of this project). Only when starting a draft." },
        batchId: { type: "string", description: "The draft to add rows to, from the previous call. Leave out to start a new draft." },
        revision: { type: "number", description: "The revision the previous call returned. Required with batchId." },
        rows: {
          type: "array",
          maxItems: DRAFT_CHUNK_MAX,
          description: "The items, parents first.",
          items: {
            type: "object",
            properties: {
              tempId: { type: "string", description: "Your own key for this row: letters, digits, - and _. Unique across the draft." },
              typeName: { type: "string", description: "The type by name, e.g. Epic, Feature, Story, Task" },
              title: { type: "string" },
              description: { type: "string" },
              parent: {
                type: "object",
                description: "{ tempId } of a row in this draft, or { itemId } of an existing work item",
                properties: { tempId: { type: "string" }, itemId: { type: "string" } },
              },
              teamId: { type: "string" },
              assigneeIds: { type: "array", items: { type: "string" } },
              tags: { type: "array", items: { type: "string" } },
              intervalId: { type: "string", description: "A sprint of the PI, or the PI itself" },
              startDate: { type: "string", description: "YYYY-MM-DD" },
              dueDate: { type: "string", description: "YYYY-MM-DD" },
              storyPoints: { type: "number" },
              estimateHours: { type: "number" },
              priority: { type: "string", enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW"] },
            },
            required: ["tempId"],
          },
        },
      },
      required: ["projectId", "rows"],
    },
  },
  {
    name: "update_work_item",
    description:
      "Update an existing work item's fields. Returns `assigneeName` alongside `assigneeId` — report the NAME back to the user.",
    input_schema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Work item ID to update" },
        title: { type: "string" },
        description: { type: "string" },
        priority: { type: "string", enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW"] },
        assigneeId: { type: "string" },
        intervalId: { type: "string" },
        columnKey: { type: "string", description: "Move to a different column" },
        storyPoints: { type: "number" },
        parentId: { type: "string" },
        dueDate: { type: "string", description: "Due date as a calendar day YYYY-MM-DD (no time, no timezone). Pass null to clear." },
        startDate: { type: "string", description: "Start date as a calendar day YYYY-MM-DD (no time, no timezone). Pass null to clear." },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["itemId"],
    },
  },
  {
    name: "query_intervals",
    description: "Get interval/sprint information including velocity, item counts, and burndown data. Item counts leave out archived items.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID" },
        status: { type: "string", enum: ["PLANNED", "ACTIVE", "COMPLETED"], description: "Interval status filter" },
        limit: { type: "number", description: "Max results (default 10)" },
      },
      required: ["projectId"],
    },
  },
  {
    name: "query_crm",
    description: "Search CRM contacts and pipeline deals.",
    input_schema: {
      type: "object",
      properties: {
        stage: { type: "string", description: "Filter by pipeline stage" },
        query: { type: "string", description: "Search by name" },
        limit: { type: "number", description: "Max results (default 20)" },
      },
      required: [],
    },
  },
  {
    name: "query_finance",
    description: "Get financial data including revenue, expenses, and time tracking summaries.",
    input_schema: {
      type: "object",
      properties: {
        startDate: { type: "string", description: "Start date (ISO format)" },
        endDate: { type: "string", description: "End date (ISO format)" },
      },
      required: [],
    },
  },
  {
    name: "generate_interval_brief",
    description: "Generate a comprehensive interval/sprint status brief with velocity, burndown, blockers, and team workload. For a finished sprint, the numbers include items archived after it was completed.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID" },
        intervalId: { type: "string", description: "Interval ID (defaults to active interval)" },
      },
      required: ["projectId"],
    },
  },
  {
    name: "process_transcript",
    description: "Extract action items, decisions, and follow-ups from a meeting transcript.",
    input_schema: {
      type: "object",
      properties: {
        transcript: { type: "string", description: "The meeting transcript text" },
        meetingId: { type: "string", description: "Meeting ID to associate extracted items with" },
      },
      required: ["transcript"],
    },
  },
  // Phase 3b: cosmos-internal CRUD tools — split by domain so each domain
  // file owns its definitions + executor pair.
  ...workItemTools,
  // The query language: one search across every readable project (CQL org switch).
  ...cqlTools,
  ...noteTools,
  ...commentTools,
  ...timeTools,
  ...financeTools,
  ...accountingTools,
  ...projectTools,
  ...utilityTools,
  // Phase 5c: semantic search across notes/work items/contracts/meetings.
  ...ragTools,
  // Compliance: run control checks, drive remediation, resolve members to assign/notify.
  ...complianceTools,
  // PM Dashboard registers: read/create/update risks, list blockers/deliverables/changes,
  // create/update blockers/deliverables/change-requests, and comment on any subject.
  ...pmRegisterTools,
  // OKRs (objectives/key-results/check-ins/links), milestones, feedback, meetings,
  // goals + KPIs, boards, documents, and CRM contact writes + partner/product reads.
  ...okrTools,
  ...milestoneTools,
  ...teamTools,
  ...feedbackTools,
  ...meetingTools,
  ...goalsKpisTools,
  ...boardTools,
  ...documentTools,
  ...crmTools,
  // People (rosters, one person's work) and bulk work-item changes.
  ...peopleTools,
  ...bulkTools,
  // Saved views (saved filters) and sprint ceremonies (retros, reviews).
  ...savedViewTools,
  ...ceremonyTools,
  // EXTERNAL connectors (Google Workspace, GitHub, …) are no longer hand-listed
  // here — they come from the declarative connector registry (connectors/index.ts),
  // so adding a connector is one descriptor + one registration, with no edit to this
  // file. The registry returns the same tool defs in the same order (google then
  // github) as the prior explicit spread; the agent loop is order-insensitive anyway.
  ...connectorToolDefs(),
];

// Re-export the native sub-catalogs for callers who want them directly.
export {
  workItemTools,
  cqlTools,
  noteTools,
  commentTools,
  timeTools,
  financeTools,
  accountingTools,
  projectTools,
  utilityTools,
  ragTools,
  complianceTools,
  pmRegisterTools,
  okrTools,
  milestoneTools,
  teamTools,
  feedbackTools,
  meetingTools,
  goalsKpisTools,
  boardTools,
  documentTools,
  crmTools,
  peopleTools,
  bulkTools,
  savedViewTools,
  ceremonyTools,
};
