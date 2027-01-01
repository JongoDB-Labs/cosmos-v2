import type { ToolDefinition } from "../tools";

/**
 * Tools that read one note, meeting or document in full. For the MCP endpoint
 * only, and deliberately NOT in `cosmosTools`: everything in there is offered
 * to Cosmo and to the channel bots, whose answers go to a whole channel, and a
 * bot run by one person must not read their private note aloud to it.
 * Dispatch runs only what a run was offered, so nothing in the app reaches them.
 */
export const readingTools: ToolDefinition[] = [
  {
    name: "get_note",
    description:
      "Read ONE note in full, including its body. Your own private notes and any shared with the organization; someone else's private note is not found. Find the id with list_notes.",
    input_schema: {
      type: "object",
      properties: { noteId: { type: "string", description: "The note's id (from list_notes)" } },
      required: ["noteId"],
    },
  },
  {
    name: "get_meeting",
    description:
      "Read ONE meeting: its notes, summary, length, and who attends (user ids) with their stand-up answers. Ask for the transcript only when the answer depends on what was said; it can be long. Find the id with list_meetings.",
    input_schema: {
      type: "object",
      properties: {
        meetingId: { type: "string", description: "The meeting's id (from list_meetings)" },
        includeTranscript: { type: "boolean", description: "Also return the transcript (default false)" },
      },
      required: ["meetingId"],
    },
  },
  {
    name: "get_document",
    description:
      "Read a document's text. Long ones come in pieces: when nextStartAt is not null, call again with startAt set to it. Empty text means the file has not been read into text. Find the id with list_documents.",
    input_schema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "The document's id (from list_documents)" },
        startAt: { type: "number", description: "Where to start, from nextStartAt (default 0)" },
      },
      required: ["documentId"],
    },
  },
];
