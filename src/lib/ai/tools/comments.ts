import type { ToolDefinition } from "../tools";

export const commentTools: ToolDefinition[] = [
  {
    name: "add_comment",
    description: "Add a comment to a work item.",
    input_schema: {
      type: "object",
      properties: {
        workItemId: { type: "string", description: "Work item id" },
        content: { type: "string", description: "Comment body (max 10000 chars)" },
      },
      required: ["workItemId", "content"],
    },
  },
  {
    name: "list_comments",
    description: "List all comments on a work item, oldest first. `editedAt` is when its words last changed, null if no edit is recorded. Edits made before Cosmos 2.599.0 were not recorded, so for an older comment compare `updatedAt` with `createdAt`.",
    input_schema: {
      type: "object",
      properties: {
        workItemId: { type: "string" },
      },
      required: ["workItemId"],
    },
  },
  {
    name: "delete_comment",
    confirm: true,
    confirmTargets: ["commentId"],
    description: "Delete a comment on a work item. Only the author or org admin/owner. Comments on other pages (feedback, documents, registers) are deleted from that page, not here.",
    input_schema: {
      type: "object",
      properties: {
        commentId: { type: "string" },
      },
      required: ["commentId"],
    },
  },
];
