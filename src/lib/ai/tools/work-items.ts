import type { ToolDefinition } from "../tools";

/**
 * Mutation + listing tools for work items. Reads are also covered by the
 * legacy `query_work_items` tool in `tools.ts`; `list_work_items` is the
 * mutation-friendlier name and ships the same filters.
 */
export const workItemTools: ToolDefinition[] = [
  {
    name: "list_work_items",
    description:
      "List work items in a project with optional filters. Returns id, ticketNumber, title, columnKey, priority, assigneeId, assigneeName (the assignee's display name — use it when you name the person, never the id), reporterId and reporterName (who created it; someone who has since left the organization is still named), intervalId, parentId (the item it sits under, or null), teamId (the team that owns it, or null), dueDate, storyPoints, archived. Archived items are left out unless includeArchived is true. For anything across projects, by date, label, sprint, history or text, use search_work_items when it is available.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID (required)" },
        columnKey: { type: "string", description: "Filter by board column key (e.g. 'todo')" },
        assigneeId: { type: "string", description: "Filter by assignee user ID, or `me` for the caller" },
        createdById: {
          type: "string",
          description:
            "Filter by who CREATED (raised) the item, or `me` for the caller. Different from assigneeId — " +
            "a person often files a ticket they never own.",
        },
        type: {
          type: "string",
          description:
            "Filter by work item type — pass the work item TYPE KEY (e.g. 'software.task') or work-item-type id.",
        },
        search: { type: "string", description: "Case-insensitive title contains" },
        parentId: { type: "string", description: "Only the direct children of this work item (e.g. an epic's id)" },
        teamId: {
          type: "string",
          description:
            "Only this team's work (an id from list_teams): items the team owns, plus unowned items assigned to its members",
        },
        includeArchived: { type: "boolean", description: "Also list archived items (default false); each item says `archived: true` or false" },
        limit: { type: "number", description: "Max results (default 50, cap 100)" },
      },
      required: ["projectId"],
    },
  },
  {
    name: "get_work_item",
    description:
      "Read ONE work item in full, including its DESCRIPTION (the ticket body) \u2014 which list_work_items, " +
      "query_work_items and search_work_items all omit. Use this whenever the answer depends on what a ticket " +
      "actually says: summarising it, checking acceptance criteria, answering \"what does this ticket ask for\". " +
      "Returns id, ticketNumber, title, description, columnKey, priority, assigneeId, assigneeName, reporterId, " +
      "reporterName, intervalId, parentId, teamId, storyPoints, startDate, dueDate, completedAt, " +
      "workItemTypeId, tags, archived, projectId, createdAt, updatedAt. " +
      "Find the id first with list_work_items or search_work_items.",
    input_schema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Work item ID (required)" },
      },
      required: ["itemId"],
    },
  },
  {
    name: "archive_work_item",
    description:
      "Archive a work item, or restore one with `archived: false`. The item stays, with its history, and drops " +
      "out of the active lists. To find an archived item to restore, list items with includeArchived: true (list_work_items, query_work_items). PREFER THIS over delete_work_item whenever someone asks to clean up, clear out, " +
      "tidy, remove or get rid of tickets — archiving is reversible and is almost always what they mean. " +
      "Needs only ITEM_UPDATE, so a member can do it.",
    input_schema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Work item id to archive" },
        archived: { type: "boolean", description: "Omit to archive; false restores it from the archive" },
      },
      required: ["itemId"],
    },
  },
  {
    name: "delete_work_item",
    confirm: true,
    confirmTargets: ["itemId"],
    description:
      "PERMANENTLY delete a work item by id. Cascades to its activities + comments and CANNOT be undone. " +
      "Only an org OWNER or ADMIN may do this, whatever permissions a work role has granted. " +
      "Use archive_work_item unless the user has clearly asked for permanent deletion.",
    input_schema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Work item id to delete" },
      },
      required: ["itemId"],
    },
  },
  {
    name: "list_transitions",
    description:
      "List the status changes (transitions) the user may make on a work item, from its current status, and the fields each one asks for. Use before moving an item when a move is refused, or when the user asks what they can do next.",
    input_schema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Work item ID" },
      },
      required: ["itemId"],
    },
  },
  {
    name: "transition_item",
    description:
      "Move a work item through one of its transitions (an id from list_transitions), with the input that transition asks for, keyed `system:<field>` or `custom:<key>`. A refusal says what is missing or which checks failed.",
    input_schema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Work item ID" },
        transitionId: { type: "string", description: "A transition id from list_transitions" },
        input: { type: "object", description: "Values for the fields the transition asks for, e.g. { \"system:resolution\": \"Fixed\" }" },
      },
      required: ["itemId", "transitionId"],
    },
  },
  {
    name: "list_item_links",
    description:
      "List work-item dependency links in a project (directed edges typed BLOCKS/PREDECESSOR/RELATES/…). Optionally narrow to links touching one item.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID whose links to list" },
        itemId: { type: "string", description: "Optional: only links touching this work item" },
        limit: { type: "number", description: "Max results (default 100, cap 200)" },
      },
      required: ["projectId"],
    },
  },
  {
    name: "link_items",
    description:
      "Create a directed dependency link between two work items in the SAME project. A work item cannot link to itself.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID both items belong to" },
        fromId: { type: "string", description: "Source work item ID" },
        toId: { type: "string", description: "Target work item ID" },
        type: {
          type: "string",
          enum: ["BLOCKS", "PREDECESSOR", "RELATES", "DUPLICATES"],
          description: "Link type",
        },
      },
      required: ["projectId", "fromId", "toId", "type"],
    },
  },
  {
    name: "unlink_items",
    description: "Remove a work-item dependency link by its link id.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID the link belongs to" },
        linkId: { type: "string", description: "Work-item link ID to delete" },
      },
      required: ["projectId", "linkId"],
    },
  },
];
