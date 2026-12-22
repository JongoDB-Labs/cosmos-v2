import type { ToolDefinition } from "../tools";

export const projectTools: ToolDefinition[] = [
  {
    name: "list_projects",
    description:
      "List active (non-archived) projects in the org. Pass `query` to fuzzy-resolve a project the user names in words or by key — it matches the project name AND key server-side (e.g. 'the Acme Corp project' resolves to the ACME project) and returns only the matches, best first, with their ids. Use this to turn a spoken project reference into a projectId, even when project names are withheld from you.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Fuzzy match over project name + key to resolve a project by how the user referred to it (e.g. 'acme corp', 'marketing site').",
        },
        includeArchived: { type: "boolean", description: "Include archived projects (default false)" },
      },
      required: [],
    },
  },
  {
    name: "create_project",
    description:
      "Create a new project. `key` is the uppercase project prefix (2-10 chars, unique per org) — creation fails if the key is already taken. A default board with standard columns is created.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name (max 100 chars)" },
        key: {
          type: "string",
          description: "Uppercase project key, 2-10 chars, unique per org (e.g. 'ACME')",
        },
        description: { type: "string", description: "Optional project description" },
      },
      required: ["name", "key"],
    },
  },
  {
    name: "update_project",
    description: "Update a project's name, description, or archived flag.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID to update" },
        name: { type: "string", description: "New name (max 100 chars)" },
        description: { type: "string", description: "New description" },
        archived: { type: "boolean", description: "Archive (true) or unarchive (false) the project" },
      },
      required: ["projectId"],
    },
  },
  {
    name: "list_intervals",
    description: "List intervals for a project (optionally filtered by status). Item counts leave out archived items.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        status: { type: "string", enum: ["PLANNED", "ACTIVE", "COMPLETED"] },
        limit: { type: "number", description: "Max results (default 20, cap 50)" },
      },
      required: ["projectId"],
    },
  },
  {
    name: "create_interval",
    description: "Create a new interval (sprint/phase/etc) for a project.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        name: { type: "string", description: "Interval name" },
        startDate: { type: "string", description: "Start date as a calendar day YYYY-MM-DD" },
        endDate: { type: "string", description: "End date as a calendar day YYYY-MM-DD" },
        goal: { type: "string" },
        intervalKind: {
          type: "string",
          enum: ["SPRINT", "PHASE", "MODULE", "RUN", "EVENT_DAY", "RELEASE", "ITERATION"],
          description: "Default SPRINT",
        },
      },
      required: ["projectId", "name", "startDate", "endDate"],
    },
  },
  {
    name: "update_interval",
    description:
      "Update an interval's fields. To nest a sprint under a Program Increment, pass `parentId` (must be a PROGRAM_INCREMENT interval in the same project); pass null to detach. A Program Increment is always top-level and cannot be given a parent. Setting status to ACTIVE fails while another sprint in the project is active, and starting a sprint also starts its Program Increment. A Program Increment is never started directly, and can be COMPLETED only once every interval inside it is. Setting a COMPLETED interval back to ACTIVE keeps its old report. Setting it to COMPLETED here also keeps that report; only complete_interval records a new one (use it to finish an ACTIVE sprint), and that new report does not count work archived since the first completion.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID the interval belongs to" },
        intervalId: { type: "string", description: "Interval ID to update" },
        name: { type: "string" },
        goal: { type: "string" },
        startDate: { type: "string", description: "Start date as a calendar day YYYY-MM-DD" },
        endDate: { type: "string", description: "End date as a calendar day YYYY-MM-DD" },
        status: { type: "string", enum: ["PLANNED", "ACTIVE", "COMPLETED"] },
        parentId: {
          type: "string",
          description: "Program Increment interval id to nest under, or null to detach",
        },
      },
      required: ["projectId", "intervalId"],
    },
  },
  {
    name: "complete_interval",
    description:
      "Complete an ACTIVE interval. Computes a completion report (velocity, completed vs incomplete items/points). Incomplete items move to `moveIncompleteToIntervalId` when supplied, otherwise return to the backlog (interval cleared). Archived items are not counted and stay in the interval. A Program Increment can be completed only once every interval inside it is.",
    input_schema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID the interval belongs to" },
        intervalId: { type: "string", description: "Interval ID to complete (must be ACTIVE)" },
        moveIncompleteToIntervalId: {
          type: "string",
          description: "Optional interval id to move incomplete items into",
        },
      },
      required: ["projectId", "intervalId"],
    },
  },
];
