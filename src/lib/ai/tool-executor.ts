import { prisma } from "@/lib/db/client";
import type { Prisma } from "@prisma/client";
import { sumMoney, moneyToNumber } from "@/lib/money";
import { entityTypeForTool, projectResult } from "./egress/projection";
import { withoutMarkedRecords } from "./whole-record.server";
import { connectorToolAccess, connectorToolNames, executeConnectorTool } from "./connectors";
import {
  createWorkItem,
  updateWorkItem,
  listTransitionsForItem,
  transitionItem,
  archiveWorkItem,
  deleteWorkItem,
  listWorkItems,
  getWorkItem,
  listItemLinks,
  linkItems,
  unlinkItems,
  movedListRefusal,
} from "./executors/work-items";
import { draftWorkItemBatch } from "./executors/work-item-batches";
import { searchWorkItems, describeCql } from "./executors/cql";
import { executePluginTool, pluginOwnerOf } from "./plugin-tools";
import { badIdRefusal, internalFailureRefusal } from "./egress/refusal";
import { listNotes, getNote, createNote, updateNote, shareNote, deleteNote } from "./executors/notes";
import { addComment, listComments, deleteComment } from "./executors/comments";
import { logTime, listTimeEntries } from "./executors/time";
import { logRevenue, logExpense, getFinanceSummary } from "./executors/finance";
import { getTrialBalance, getProfitAndLoss } from "./executors/accounting";
import {
  listProjects,
  listIntervals,
  createInterval,
  createProject,
  updateProject,
  updateInterval,
  completeInterval,
} from "./executors/projects";
import { fetchUrl } from "./executors/utility";
import { semanticSearch } from "./executors/rag";
import { canonicalizeStageFilter } from "@/lib/crm/stages";
import { Permission } from "@/lib/rbac/permissions";
import {
  assertPermission,
  assertProjectRead,
  loadAuthContext,
  type ToolContext as ExecutorToolContext,
} from "./executors/_ctx";
import { isOptionalUuid, isUuid } from "@/lib/ids";
import { countsInSprint, sprintItemsWhere } from "@/lib/intervals/sprint-items";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { visibleProjectRecordsWhere } from "@/lib/rbac/project-access";
import { logAudit } from "@/lib/audit";
import { queryComplianceControls, updateComplianceControl, listOrgMembers } from "./executors/compliance";
import {
  listRisks,
  createRisk,
  updateRisk,
  addPmComment,
  listBlockers,
  listDeliverables,
  listChanges,
  createBlocker,
  updateBlocker,
  createDeliverable,
  updateDeliverable,
  createChangeRequest,
  updateChangeRequest,
} from "./executors/pm-register";
import {
  listObjectives,
  createObjective,
  updateObjective,
  deleteObjective,
  createKeyResult,
  updateKeyResult,
  addKrCheckin,
  linkKeyResultItem,
  addObjectiveDependency,
  removeObjectiveDependency,
} from "./executors/okrs";
import {
  listMilestones,
  createMilestone,
  updateMilestone,
  deleteMilestone,
} from "./executors/milestones";
import { listTeams, teamFilter } from "./executors/teams";
import { listFeedback, createFeedback, setFeedbackStatus } from "./executors/feedback";
import {
  listMeetings,
  getMeeting,
  createMeeting,
  updateMeeting,
  deleteMeeting,
} from "./executors/meetings";
import {
  listGoals,
  createGoal,
  updateGoal,
  listKpis,
  createKpi,
  updateKpi,
} from "./executors/goals-kpis";
import {
  listProjectMembers, getPerson, addProjectMember, removeProjectMemberTool, addTeamMemberTool, removeTeamMemberTool,
} from "./executors/people";
import { bulkUpdateWorkItems } from "./executors/bulk";
import { listSavedViews, createSavedView, updateSavedView, shareSavedView, deleteSavedView } from "./executors/saved-views";
import {
  getCeremony,
  openCeremonyTool,
  closeCeremonyTool,
  addCeremonyNoteTool,
  updateCeremonyNoteTool,
  deleteCeremonyNoteTool,
  addCeremonyActionTool,
  updateCeremonyActionTool,
  deleteCeremonyActionTool,
  promoteCeremonyActionTool,
} from "./executors/ceremonies";
import { listBoards, getBoardTool, createBoardTool, updateBoardTool, setBoardColumns, deleteBoardTool } from "./executors/boards";
import { getDocument, listDocuments } from "./executors/documents";
import { escapeLike } from "@/lib/query/like";
import {
  createCrmContact,
  updateCrmContact,
  listPartners,
  listProducts,
} from "./executors/crm";

/**
 * The executor context (`orgId`, `userId` and the caller's own `auth`) plus the
 * dispatch-layer extras. `auth` is REQUIRED and is what every permission check
 * runs against — see `executors/_ctx.ts`; there is no fallback to the user's
 * own permissions.
 */
interface ToolContext extends ExecutorToolContext {
  /**
   * The tool names the model was offered this run. Connector dispatch refuses a
   * name outside it, and every connector call when it's absent (fail closed). The
   * agent loop always supplies it (and refuses a not-offered native tool itself).
   */
  offered?: ReadonlySet<string>;
  /**
   * The org's data-sensitivity class — threaded through so the connector dispatch
   * layer can enforce the D5 commercial-only gov-block (LAYER 2). OPTIONAL: callers
   * that don't supply it get the registry's fail-closed behavior (a commercial-only
   * tool is refused). The agent loop always supplies it.
   */
  tenantClass?: "gov" | "commercial";
  /**
   * Who is driving the tool when it isn't the in-app assistant: an outside app
   * at the MCP endpoint. Recorded on the audit row of everything it changes.
   */
  agent?: { via: "mcp"; credential: "oauth" | "api_key"; credentialId: string; client: string; approvalId?: string };
  /** Conversation id for the connector-block audit record. */
  conversationId?: string;
  /**
   * The org's per-org RUNTIME ENABLEMENT (design §8 GUI runtime-config) — threaded so the
   * connector dispatch layer can hard-refuse a tool whose connector the org DISABLED (or a
   * breadth connector when breadthEnabled=false). OPTIONAL; absent ⇒ no extra narrowing.
   */
  enabled?: {
    enabledConnectors?: string[] | null;
    breadthEnabled?: boolean;
  };
}

/**
 * A tool call parsed from a `claude` CLI text response.
 */
export interface ParsedToolCall {
  name: string;
  arguments: Record<string, unknown>;
  /** Raw `TOOL_CALL: {...}` substring that produced this call (for round-trip / debug). */
  fullMatch: string;
  /** Character offset of the `TOOL_CALL:` marker within the original text. */
  index: number;
}

/**
 * Scan `text` for `TOOL_CALL: { ... }` directives and parse each one. Skips
 * malformed JSON gracefully (logs and continues). Returns every match plus
 * the offset of the first marker so callers can split prose from tool
 * directives without re-scanning.
 *
 * Mirrors the algorithm at the legacy okr-dashboard/server/index.js:6001
 * (manual brace-depth walker, string-aware so `{` and `}` inside strings
 * don't desync the parser).
 */
export function parseToolCalls(text: string): {
  toolCalls: ParsedToolCall[];
  firstMatchIndex: number;
} {
  const toolCalls: ParsedToolCall[] = [];
  const marker = "TOOL_CALL:";
  let firstMatchIndex = -1;
  let searchFrom = 0;

  while (true) {
    const mIdx = text.indexOf(marker, searchFrom);
    if (mIdx === -1) break;
    if (firstMatchIndex === -1) firstMatchIndex = mIdx;

    const braceStart = text.indexOf("{", mIdx + marker.length);
    if (braceStart === -1) break;

    let depth = 0;
    let braceEnd = -1;
    let inString = false;
    let escaped = false;
    for (let ci = braceStart; ci < text.length; ci++) {
      const ch = text[ci];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          braceEnd = ci;
          break;
        }
      }
    }

    if (braceEnd === -1) {
      searchFrom = mIdx + marker.length;
      continue;
    }

    const jsonStr = text.slice(braceStart, braceEnd + 1);
    try {
      const parsed = JSON.parse(jsonStr) as {
        name?: unknown;
        arguments?: unknown;
      };
      if (typeof parsed.name === "string") {
        const args =
          parsed.arguments && typeof parsed.arguments === "object"
            ? (parsed.arguments as Record<string, unknown>)
            : {};
        toolCalls.push({
          name: parsed.name,
          arguments: args,
          fullMatch: text.slice(mIdx, braceEnd + 1),
          index: mIdx,
        });
      }
    } catch (err) {
      console.warn(
        `[parseToolCalls] skipping malformed JSON near offset ${mIdx}:`,
        (err as Error).message
      );
    }
    searchFrom = braceEnd + 1;
  }

  return { toolCalls, firstMatchIndex };
}

/**
 * Refusal for a malformed id. Names the field and tells the model how to get a
 * real one, so it re-resolves by name (`list_projects`) rather than retrying the
 * same invented id — and the user sees this instead of a Prisma stack.
 */
function invalidIdError(field: string): { error: string } {
  return {
    error: `${field} is not a valid id. Ids are UUIDs — look the record up by name first (list_projects / query_intervals) and pass the id it returns.`,
  };
}

/**
 * Prisma error codes that mean "the ARGUMENTS were unusable", not "the database
 * is unhappy": P2007 is the uuid/enum validation failure, P2023 the malformed
 * column data it used to be reported as.
 */
const BAD_INPUT_PRISMA_CODES = new Set(["P2007", "P2023"]);

/**
 * Last-resort translation of a thrown executor error into a tool RESULT.
 *
 * A raw Prisma message quotes the failing query and the server source path, so
 * it can never be shown to a user — and letting it throw was worse still: the
 * agent loop has no catch, so one bad id ended the turn with a raw
 * "Invalid `prisma.interval.findFirst()` invocation" instead of an answer.
 * Returning `{error}` keeps the model in the loop: it sees the failure, and can
 * retry with a resolved id or explain what it needs.
 */
function toolFailureResult(name: string, err: unknown): { error: string } {
  const code = (err as { code?: unknown } | null)?.code;
  console.error(`[executeTool] ${name} failed:`, (err as Error)?.message ?? err);
  if (typeof code === "string" && BAD_INPUT_PRISMA_CODES.has(code)) {
    return { error: badIdRefusal(name) };
  }
  // Say the cause is INTERNAL and forbid guessing one.
  //
  // The old text said only that the tool "failed" and to suggest trying again.
  // With no cause given, the model supplied the most available one from its own
  // prompt: a `create_whiteboard` that threw during a deploy was reported to
  // the user as "it exceeded the platform's column/note limits (max 8 columns,
  // 12 notes each)" — numbers lifted straight out of the tool's DESCRIPTION,
  // for a limit that truncates and can never fail — and the user was told to
  // trim their diagram and retry. Nothing was wrong with what they asked for.
  //
  // A tool that threw knows nothing about the request's merits, so the result
  // must not leave room to speculate about them. The text lives in
  // egress/refusal.ts so a withheld result can still hand it to the model.
  return { error: internalFailureRefusal(name) };
}

export async function executeTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  let result: unknown;
  try {
    result = await dispatchTool(name, input, ctx);
  } catch (err) {
    result = toolFailureResult(name, err);
  }
  // Governance: write every *mutating* assistant tool call to the org audit
  // trail so an AI action is as traceable as a human one. Best-effort — an
  // audit failure must never change the tool result the model sees.
  await auditAssistantToolUse(name, input, result, ctx);
  if (ctx.original) ctx.original.value = result;
  try {
    return await withoutMarkedRecords(ctx.orgId, result, entityTypeForTool(name));
  } catch (err) {
    // Not judged, so no text: the ids still say what a write did.
    console.error(`[executeTool] ${name} result not judged:`, (err as Error)?.message ?? err);
    return projectResult(result, entityTypeForTool(name), name);
  }
}

async function dispatchTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext
): Promise<unknown> {
  // EXTERNAL connector tools (Google Workspace, GitHub, …) are dispatched first
  // via the declarative registry: if the name belongs to ANY registered connector,
  // route it to that connector's executor. Adding a connector needs no edit here —
  // its descriptor (connectors/index.ts) carries its tool names + executor. Native
  // cosmos tools are NOT connectors (no external creds) and fall through to the
  // switch below UNCHANGED.
  // Membership uses the FULL connector set (no tenant filter) ON PURPOSE: a gov
  // tenant's model never sees a commercial-only tool (L1), but a DIRECT/forged call
  // for one must still ROUTE into the connector layer so L2 hard-refuses + audits it
  // (rather than falling through to "Unknown tool", which wouldn't be recorded as a
  // gov-block). The tenant class is threaded so executeConnectorTool can enforce L2.
  if (connectorToolNames().has(name)) {
    return executeConnectorTool(name, input, {
      userId: ctx.userId,
      orgId: ctx.orgId,
      tenantClass: ctx.tenantClass,
      conversationId: ctx.conversationId,
      // The org's runtime-config enablement — so dispatch hard-refuses a disabled
      // connector (defense in depth behind the tool-list filter).
      enabled: ctx.enabled,
      // Only a tool the model was offered may run (absent ⇒ refused).
      offered: ctx.offered,
      // The caller's own auth: dispatch decides the Cosmos permission from it.
      auth: ctx.auth,
      // What a confirmed preview bound (an email's final text); set only by the confirmation step.
      confirmedBound: ctx.confirmedBound,
    });
  }

  switch (name) {
    // ── Legacy read-only tools (live in this file below) ───────────────
    case "query_work_items":
      return queryWorkItems(input, ctx);
    case "query_intervals":
      return queryIntervals(input, ctx);
    case "query_crm":
      return queryCrm(input, ctx);
    case "query_finance":
      return queryFinance(input, ctx);
    case "generate_interval_brief":
      return generateIntervalBrief(input, ctx);
    case "process_transcript":
      return { message: "Transcript processing requires AI — handled at the chat level" };

    // ── Phase 3b: cosmos-internal CRUD tools ───────────────────────────
    case "create_work_item":
      return createWorkItem(input, ctx);
    case "draft_work_item_batch":
      return draftWorkItemBatch(input, ctx);
    case "update_work_item":
      return updateWorkItem(input, ctx);
    case "list_transitions":
      return listTransitionsForItem(input, ctx);
    case "transition_item":
      return transitionItem(input, ctx);
    case "archive_work_item":
      return archiveWorkItem(input, ctx);
    case "delete_work_item":
      return deleteWorkItem(input, ctx);
    case "list_work_items":
      return listWorkItems(input, ctx);
    case "get_work_item":
      return getWorkItem(input, ctx);
    case "search_work_items":
      return searchWorkItems(input, ctx);
    case "describe_cql":
      return describeCql(input, ctx);

    case "list_notes":
      return listNotes(input, ctx);
    case "get_note":
      return getNote(input, ctx);
    case "create_note":
      return createNote(input, ctx);
    case "update_note":
      return updateNote(input, ctx);
    case "share_note":
      return shareNote(input, ctx);
    case "delete_note":
      return deleteNote(input, ctx);

    case "add_comment":
      return addComment(input, ctx);
    case "list_comments":
      return listComments(input, ctx);
    case "delete_comment":
      return deleteComment(input, ctx);

    case "log_time":
      return logTime(input, ctx);
    case "list_time_entries":
      return listTimeEntries(input, ctx);

    case "log_revenue":
      return logRevenue(input, ctx);
    case "log_expense":
      return logExpense(input, ctx);
    case "get_finance_summary":
      return getFinanceSummary(input, ctx);

    case "get_trial_balance":
      return getTrialBalance(input, ctx);
    case "get_profit_and_loss":
      return getProfitAndLoss(input, ctx);

    case "list_projects":
      return listProjects(input, ctx);
    case "list_intervals":
      return listIntervals(input, ctx);
    case "create_interval":
      return createInterval(input, ctx);

    case "fetch_url":
      return fetchUrl(input, ctx, { userTypedOnly: true });
    case "fetch_found_url":
      return fetchUrl(input, ctx, { userTypedOnly: false });

    case "semantic_search":
      return semanticSearch(input, ctx);

    // Compliance + people
    case "query_compliance_controls":
      return queryComplianceControls(input, ctx);
    case "update_compliance_control":
      return updateComplianceControl(input, ctx);
    case "list_org_members":
      return listOrgMembers(input, ctx);
    case "list_project_members":
      return listProjectMembers(input, ctx);
    case "get_person":
      return getPerson(input, ctx);
    case "add_project_member":
      return addProjectMember(input, ctx);
    case "remove_project_member":
      return removeProjectMemberTool(input, ctx);
    case "add_team_member":
      return addTeamMemberTool(input, ctx);
    case "remove_team_member":
      return removeTeamMemberTool(input, ctx);
    case "bulk_update_work_items":
      return bulkUpdateWorkItems(input, ctx);

    // Saved views (saved filters)
    case "list_saved_views":
      return listSavedViews(input, ctx);
    case "create_saved_view":
      return createSavedView(input, ctx);
    case "update_saved_view":
      return updateSavedView(input, ctx);
    case "share_saved_view":
      return shareSavedView(input, ctx);
    case "delete_saved_view":
      return deleteSavedView(input, ctx);

    // Sprint ceremonies (retros, reviews)
    case "get_ceremony":
      return getCeremony(input, ctx);
    case "open_ceremony":
      return openCeremonyTool(input, ctx);
    case "close_ceremony":
      return closeCeremonyTool(input, ctx);
    case "add_ceremony_note":
      return addCeremonyNoteTool(input, ctx);
    case "update_ceremony_note":
      return updateCeremonyNoteTool(input, ctx);
    case "delete_ceremony_note":
      return deleteCeremonyNoteTool(input, ctx);
    case "add_ceremony_action":
      return addCeremonyActionTool(input, ctx);
    case "update_ceremony_action":
      return updateCeremonyActionTool(input, ctx);
    case "delete_ceremony_action":
      return deleteCeremonyActionTool(input, ctx);
    case "promote_ceremony_action":
      return promoteCeremonyActionTool(input, ctx);

    // PM Dashboard registers
    case "list_risks":
      return listRisks(input, ctx);
    case "create_risk":
      return createRisk(input, ctx);
    case "update_risk":
      return updateRisk(input, ctx);
    case "add_pm_comment":
      return addPmComment(input, ctx);
    case "list_blockers":
      return listBlockers(input, ctx);
    case "list_deliverables":
      return listDeliverables(input, ctx);
    case "list_changes":
      return listChanges(input, ctx);
    case "create_blocker":
      return createBlocker(input, ctx);
    case "update_blocker":
      return updateBlocker(input, ctx);
    case "create_deliverable":
      return createDeliverable(input, ctx);
    case "update_deliverable":
      return updateDeliverable(input, ctx);
    case "create_change_request":
      return createChangeRequest(input, ctx);
    case "update_change_request":
      return updateChangeRequest(input, ctx);

    // Projects + intervals (writes)
    case "create_project":
      return createProject(input, ctx);
    case "update_project":
      return updateProject(input, ctx);
    case "update_interval":
      return updateInterval(input, ctx);
    case "complete_interval":
      return completeInterval(input, ctx);

    // Work-item dependency links
    case "list_item_links":
      return listItemLinks(input, ctx);
    case "link_items":
      return linkItems(input, ctx);
    case "unlink_items":
      return unlinkItems(input, ctx);

    // OKRs
    case "list_objectives":
      return listObjectives(input, ctx);
    case "create_objective":
      return createObjective(input, ctx);
    case "update_objective":
      return updateObjective(input, ctx);
    case "delete_objective":
      return deleteObjective(input, ctx);
    case "create_key_result":
      return createKeyResult(input, ctx);
    case "update_key_result":
      return updateKeyResult(input, ctx);
    case "add_kr_checkin":
      return addKrCheckin(input, ctx);
    case "link_key_result_item":
      return linkKeyResultItem(input, ctx);
    case "add_objective_dependency":
      return addObjectiveDependency(input, ctx);
    case "remove_objective_dependency":
      return removeObjectiveDependency(input, ctx);

    // Teams
    case "list_teams":
      return listTeams(input, ctx);

    // Milestones
    case "list_milestones":
      return listMilestones(input, ctx);
    case "create_milestone":
      return createMilestone(input, ctx);
    case "update_milestone":
      return updateMilestone(input, ctx);
    case "delete_milestone":
      return deleteMilestone(input, ctx);

    // Feedback
    case "list_feedback":
      return listFeedback(input, ctx);
    case "create_feedback":
      return createFeedback(input, ctx);
    case "set_feedback_status":
      return setFeedbackStatus(input, ctx);

    // Meetings
    case "list_meetings":
      return listMeetings(input, ctx);
    case "get_meeting":
      return getMeeting(input, ctx);
    case "create_meeting":
      return createMeeting(input, ctx);
    case "update_meeting":
      return updateMeeting(input, ctx);
    case "delete_meeting":
      return deleteMeeting(input, ctx);

    // Goals + KPIs
    case "list_goals":
      return listGoals(input, ctx);
    case "create_goal":
      return createGoal(input, ctx);
    case "update_goal":
      return updateGoal(input, ctx);
    case "list_kpis":
      return listKpis(input, ctx);
    case "create_kpi":
      return createKpi(input, ctx);
    case "update_kpi":
      return updateKpi(input, ctx);

    // Boards + documents (read)
    case "list_boards":
      return listBoards(input, ctx);
    case "get_board":
      return getBoardTool(input, ctx);
    case "create_board":
      return createBoardTool(input, ctx);
    case "update_board":
      return updateBoardTool(input, ctx);
    case "set_board_columns":
      return setBoardColumns(input, ctx);
    case "delete_board":
      return deleteBoardTool(input, ctx);
    case "list_documents":
      return listDocuments(input, ctx);
    case "get_document":
      return getDocument(input, ctx);

    // CRM
    case "create_crm_contact":
      return createCrmContact(input, ctx);
    case "update_crm_contact":
      return updateCrmContact(input, ctx);
    case "list_partners":
      return listPartners(input, ctx);
    case "list_products":
      return listProducts(input, ctx);

    default: {
      // A plugin may own this name. `executePluginTool` answers `undefined`
      // for a name no ENABLED plugin owns — including one owned by a disabled
      // plugin, and one that collides with a core tool — so an unknown name
      // still ends here rather than leaking which plugins exist.
      const fromPlugin = await executePluginTool(name, input, ctx);
      if (fromPlugin !== undefined) return fromPlugin;
      return { error: `Unknown tool: ${name}` };
    }
  }
}

/**
 * Map of mutating tools → the audit (action, entity) they should record. Pure
 * read tools (query_*, list_*, get_finance_summary, semantic_search, fetch_url)
 * are intentionally absent — we only log actions that change state.
 */
const ASSISTANT_AUDIT_ACTIONS: Record<string, { action: string; entity: string }> = {
  create_work_item: { action: "assistant.work_item.created", entity: "work_item" },
  draft_work_item_batch: { action: "assistant.work_item_batch.drafted", entity: "work_item_batch" },
  update_work_item: { action: "assistant.work_item.updated", entity: "work_item" },
  transition_item: { action: "assistant.work_item.transitioned", entity: "work_item" },
  archive_work_item: { action: "assistant.work_item.archived", entity: "work_item" },
  delete_work_item: { action: "assistant.work_item.deleted", entity: "work_item" },
  create_note: { action: "assistant.note.created", entity: "note" },
  update_note: { action: "assistant.note.updated", entity: "note" },
  share_note: { action: "assistant.note.shared", entity: "note" },
  delete_note: { action: "assistant.note.deleted", entity: "note" },
  add_comment: { action: "assistant.comment.added", entity: "comment" },
  delete_comment: { action: "assistant.comment.deleted", entity: "comment" },
  log_time: { action: "assistant.time_entry.logged", entity: "time_entry" },
  log_revenue: { action: "assistant.revenue.logged", entity: "revenue" },
  log_expense: { action: "assistant.expense.logged", entity: "expense" },
  create_interval: { action: "assistant.interval.created", entity: "interval" },
  update_compliance_control: { action: "assistant.compliance_control.updated", entity: "compliance_control" },
  create_risk: { action: "assistant.risk.created", entity: "risk" },
  update_risk: { action: "assistant.risk.updated", entity: "risk" },
  add_pm_comment: { action: "assistant.pm_comment.added", entity: "comment" },
  create_blocker: { action: "assistant.blocker.created", entity: "blocker" },
  update_blocker: { action: "assistant.blocker.updated", entity: "blocker" },
  create_deliverable: { action: "assistant.deliverable.created", entity: "deliverable" },
  update_deliverable: { action: "assistant.deliverable.updated", entity: "deliverable" },
  create_change_request: { action: "assistant.change_request.created", entity: "change_request" },
  update_change_request: { action: "assistant.change_request.updated", entity: "change_request" },
  create_project: { action: "assistant.project.created", entity: "project" },
  update_project: { action: "assistant.project.updated", entity: "project" },
  update_interval: { action: "assistant.interval.updated", entity: "interval" },
  complete_interval: { action: "assistant.interval.completed", entity: "interval" },
  link_items: { action: "assistant.work_item_link.created", entity: "work_item_link" },
  unlink_items: { action: "assistant.work_item_link.deleted", entity: "work_item_link" },
  create_objective: { action: "assistant.objective.created", entity: "objective" },
  update_objective: { action: "assistant.objective.updated", entity: "objective" },
  delete_objective: { action: "assistant.objective.deleted", entity: "objective" },
  create_key_result: { action: "assistant.key_result.created", entity: "key_result" },
  update_key_result: { action: "assistant.key_result.updated", entity: "key_result" },
  add_kr_checkin: { action: "assistant.kr_checkin.created", entity: "kr_checkin" },
  link_key_result_item: { action: "assistant.key_result_link.created", entity: "key_result_link" },
  add_objective_dependency: { action: "assistant.objective_dependency.created", entity: "objective_dependency" },
  remove_objective_dependency: { action: "assistant.objective_dependency.deleted", entity: "objective_dependency" },
  create_milestone: { action: "assistant.milestone.created", entity: "milestone" },
  update_milestone: { action: "assistant.milestone.updated", entity: "milestone" },
  delete_milestone: { action: "assistant.milestone.deleted", entity: "milestone" },
  create_board: { action: "assistant.board.created", entity: "board" },
  update_board: { action: "assistant.board.updated", entity: "board" },
  set_board_columns: { action: "assistant.board.columns_updated", entity: "board" },
  delete_board: { action: "assistant.board.deleted", entity: "board" },
  add_project_member: { action: "assistant.project_member.set", entity: "project" },
  remove_project_member: { action: "assistant.project_member.removed", entity: "project" },
  add_team_member: { action: "assistant.team_member.added", entity: "project" },
  remove_team_member: { action: "assistant.team_member.removed", entity: "project" },
  bulk_update_work_items: { action: "assistant.work_item.bulk_updated", entity: "work_item" },
  create_saved_view: { action: "assistant.saved_view.created", entity: "saved_view" },
  update_saved_view: { action: "assistant.saved_view.updated", entity: "saved_view" },
  share_saved_view: { action: "assistant.saved_view.shared", entity: "saved_view" },
  delete_saved_view: { action: "assistant.saved_view.deleted", entity: "saved_view" },
  open_ceremony: { action: "assistant.ceremony.opened", entity: "ceremony" },
  close_ceremony: { action: "assistant.ceremony.closed", entity: "ceremony" },
  add_ceremony_note: { action: "assistant.ceremony_note.created", entity: "ceremony_note" },
  update_ceremony_note: { action: "assistant.ceremony_note.updated", entity: "ceremony_note" },
  delete_ceremony_note: { action: "assistant.ceremony_note.deleted", entity: "ceremony_note" },
  add_ceremony_action: { action: "assistant.ceremony_action.created", entity: "ceremony_action" },
  update_ceremony_action: { action: "assistant.ceremony_action.updated", entity: "ceremony_action" },
  delete_ceremony_action: { action: "assistant.ceremony_action.deleted", entity: "ceremony_action" },
  promote_ceremony_action: { action: "assistant.ceremony_action.promoted", entity: "work_item" },
  create_feedback: { action: "assistant.feedback.created", entity: "feedback" },
  set_feedback_status: { action: "assistant.feedback.updated", entity: "feedback" },
  create_meeting: { action: "assistant.meeting.created", entity: "sync_meeting" },
  update_meeting: { action: "assistant.meeting.updated", entity: "sync_meeting" },
  delete_meeting: { action: "assistant.meeting.deleted", entity: "sync_meeting" },
  create_goal: { action: "assistant.goal.created", entity: "goal" },
  update_goal: { action: "assistant.goal.updated", entity: "goal" },
  create_kpi: { action: "assistant.kpi.created", entity: "kpi" },
  update_kpi: { action: "assistant.kpi.updated", entity: "kpi" },
  create_crm_contact: { action: "assistant.crm_contact.created", entity: "crm_contact" },
  update_crm_contact: { action: "assistant.crm_contact.updated", entity: "crm_contact" },
  send_email: { action: "assistant.email.sent", entity: "email" },
  create_calendar_event: { action: "assistant.calendar_event.created", entity: "calendar_event" },
  update_calendar_event: { action: "assistant.calendar_event.updated", entity: "calendar_event" },
  share_calendar_event: { action: "assistant.calendar_event.shared", entity: "calendar_event" },
  delete_calendar_event: { action: "assistant.calendar_event.deleted", entity: "calendar_event" },
  create_drive_folder: { action: "assistant.drive_folder.created", entity: "drive_folder" },
  jira_create_issue: { action: "assistant.jira_issue.created", entity: "jira_issue" },
  slack_post_message: { action: "assistant.slack_message.posted", entity: "slack_message" },
  // Same action name the old single proxy tool used, so past and new rows line up.
  nango_proxy_write: { action: "assistant.nango_request.sent", entity: "nango_request" },
};

/** Best-effort entity-id extraction from a tool result of unknown shape. */
function pickEntityId(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  if (typeof r.id === "string") return r.id;
  for (const key of ["workItem", "note", "comment", "timeEntry", "revenue", "expense", "interval", "event", "item", "risk", "project", "blocker", "deliverable", "changeRequest", "objective", "keyResult", "checkin", "link", "milestone", "feedback", "meeting", "goal", "kpi", "contact", "board", "ceremony", "action"]) {
    const nested = r[key];
    if (nested && typeof nested === "object" && typeof (nested as Record<string, unknown>).id === "string") {
      return (nested as Record<string, unknown>).id as string;
    }
  }
  for (const key of ["messageId", "eventId", "workItemId", "expenseId", "noteId", "batchId"]) {
    if (typeof r[key] === "string") return r[key] as string;
  }
  return undefined;
}

/** Shallow, JSON-safe summary of tool arguments for audit metadata (long
 * strings truncated, nested values collapsed). */
/**
 * Tools whose words may be private to a few people, or to one: a private note,
 * what was said in a meeting, an unsigned retro complaint. The audit log is read
 * by people who can't open those, so it keeps how long the words were and no more.
 */
const PRIVATE_WORDS = /_(note|meeting|ceremony_note|ceremony_action)$/;
/** An id, a date or an enum's value: says what was done, not what was written. */
const NOT_WORDS = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\d(?:T[\d:.]+Z?)?|PRIVATE|TEAM|PROJECT|ORG)$/i;

function summarizeArgs(name: string, input: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && PRIVATE_WORDS.test(name) && !NOT_WORDS.test(v)) out[k] = `[${v.length} characters]`;
    else if (typeof v === "string") out[k] = v.length > 300 ? v.slice(0, 300) + "…" : v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v)) out[k] = `[${v.length} items]`;
    else if (v && typeof v === "object") out[k] = "[object]";
    // null / undefined intentionally skipped (keeps audit metadata JSON-clean)
  }
  return out;
}

async function auditAssistantToolUse(
  name: string,
  input: Record<string, unknown>,
  result: unknown,
  ctx: ToolContext
): Promise<void> {
  let mapping = ASSISTANT_AUDIT_ACTIONS[name];
  if (!mapping) {
    // A plugin tool is not in the core map, and a plugin's writes must not be
    // the only assistant actions that leave no trace. Audited generically under
    // the owning plugin, since core cannot know what the tool did.
    //
    // Recorded for every plugin tool, read or write: core knows each of ITS
    // tools' access, and knows none of a plugin's. Over-recording a read is a
    // cheap row; missing a write is a hole in the trail.
    const slug = await pluginOwnerOf(ctx.orgId, name).catch(() => null);
    if (!slug) return;
    mapping = { action: `assistant.plugin.${slug}.${name}`, entity: "plugin" };
  }
  // An input-dependent connector tool is audited only when this call wrote.
  if (connectorToolAccess(name, input) === "read") return;
  // Don't record an audit entry for a tool call that failed.
  if (result && typeof result === "object" && "error" in (result as Record<string, unknown>)) return;
  try {
    await logAudit({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: mapping.action,
      entity: mapping.entity,
      entityId: pickEntityId(result),
      metadata: { via: "assistant", ...ctx.agent, tool: name, arguments: summarizeArgs(name, input) },
    });
  } catch (err) {
    console.warn(`[auditAssistantToolUse] failed to log ${name}:`, (err as Error).message);
  }
}

async function queryWorkItems(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.ITEM_READ);
  if (denied) return denied;

  // ITEM_READ is held by MEMBER and VIEWER, so it authorises reading SOME
  // tickets and says nothing about WHICH. This is the widest read the agent
  // has — it also matches free text against titles — so an unnarrowed query
  // searched every ticket in the org, including projects the asker cannot
  // open. Same helper the /work-items/search, /facets and /export routes use,
  // which folds in ABAC ITEM_READ denies as well as team scoping.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  const readable = await getReadableProjectIds(auth);

  const where: Prisma.WorkItemWhereInput = { orgId: ctx.orgId };
  if (input.projectId) {
    // Naming a project outside the readable set is a denial, not a silent
    // empty result, so the assistant can say why rather than imply the project
    // is empty.
    if (!readable.includes(input.projectId as string)) {
      return { error: "Project not found" };
    }
    where.projectId = input.projectId as string;
  } else {
    // An EMPTY readable set must mean nothing, never "no filter".
    where.projectId = { in: readable };
  }
  // These land in `uuid` columns unvalidated, so a model-invented id raises
  // P2007 rather than returning nothing. `projectId` above is compared against
  // `readable` first, which is a string match and so already safe.
  for (const field of ["assigneeId", "intervalId", "workItemTypeId", "parentId", "teamId"] as const) {
    if (!isOptionalUuid(input[field])) return invalidIdError(field);
  }
  // Archived items are out of the way, as on the board, unless asked for (USMCPO-84).
  // Only a real boolean: a string "true" or "false" is refused, as list_work_items does.
  if (input.includeArchived !== undefined && typeof input.includeArchived !== "boolean") {
    return { error: "Invalid input: includeArchived must be true or false" };
  }
  if (input.includeArchived !== true) where.archivedAt = null;
  if (input.assigneeId) where.assigneeId = input.assigneeId as string;
  if (input.priority) where.priority = input.priority as "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  if (input.intervalId) where.intervalId = input.intervalId as string;
  if (input.workItemTypeId) where.workItemTypeId = input.workItemTypeId as string;
  if (input.parentId) where.parentId = input.parentId as string;
  if (input.query) where.title = { contains: escapeLike(input.query as string), mode: "insensitive" };
  if (input.teamId) {
    // Only a team in a project this query may already read (COSMOS-222).
    const team = await teamFilter(
      ctx.orgId,
      input.teamId as string,
      input.projectId ? [input.projectId as string] : readable,
    );
    if ("error" in team) {
      // A named moved project says so first, as listWorkItems does.
      return (input.projectId ? await movedListRefusal(ctx.orgId, input.projectId as string) : null) ?? team;
    }
    where.projectId = team.projectId;
    where.AND = [team.where];
  }

  const items = await prisma.workItem.findMany({
    where,
    take: Math.min((input.limit as number) || 20, 50),
    orderBy: { updatedAt: "desc" },
    select: {
      id: true, title: true, workItemTypeId: true, columnKey: true,
      priority: true, assigneeId: true, intervalId: true, parentId: true,
      teamId: true, storyPoints: true, dueDate: true, completedAt: true,
      ticketNumber: true, tags: true, archivedAt: true,
    },
  });
  // A named moved project says so rather than listing nothing; read after the
  // tickets, for the reason given at movedListRefusal.
  if (input.projectId) {
    const moved = await movedListRefusal(ctx.orgId, input.projectId as string);
    if (moved) return moved;
  }
  return {
    count: items.length,
    // A flag, never the date. `!= null`: a row without the field is not archived.
    items: items.map(({ archivedAt, ...i }) => ({ ...i, archived: archivedAt != null })),
  };
}

// Note: createWorkItem / updateWorkItem now live in `executors/work-items.ts`
// (with permission gating + sector-aware type resolution). The legacy inline
// versions were removed when Phase 3b landed.

async function queryIntervals(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.SPRINT_READ);
  if (denied) return denied;
  if (!isOptionalUuid(input.projectId)) return invalidIdError("projectId");
  // SPRINT_READ is held by MEMBER and VIEWER, and the projectId comes straight
  // from the caller — so this leaked interval names, goals and work-item counts
  // for projects the asker cannot open.
  //
  // The gate below used to run unconditionally on `input.projectId as string` — and that
  // cast was a lie three ways when the argument was absent. `isOptionalUuid(undefined)`
  // returns true, so validation passed. `assertProjectRead(ctx, undefined, …)` passed
  // VACUOUSLY: `inKeyProjectScope(ctx, undefined)` returns true when no scope is set, and
  // `isProjectVisible` ran `findFirst({ where: { id: undefined, orgId } })`, which answers
  // with an ARBITRARY project in the org and returns true if that one is not team-scoped.
  // Then `projectId: undefined` was silently DROPPED from the where by Prisma
  // (strictUndefinedChecks is not enabled), collapsing it to `{ orgId }` — every interval
  // in the org. The tool's model schema declares projectId required, which is why this was
  // not routine, but a required field is a request, not an enforcement.
  //
  // Now shaped like `queryWorkItems` above: a named project is validated against the
  // readable set, and an absent one scopes to that set instead of to the org.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  const readable = await getReadableProjectIds(auth, "SPRINT_READ");

  let projectFilter: string | { in: string[] };
  if (isUuid(input.projectId)) {
    // The FULL gate on the named path: `assertProjectRead(…, "SPRINT_READ")` runs
    // `requireAccess` for SPRINT_READ on that project.
    const outOfScope = await assertProjectRead(ctx, input.projectId, "SPRINT_READ");
    if (outOfScope) return outOfScope;
    projectFilter = input.projectId;
  } else {
    // An EMPTY readable set must mean nothing, never "no filter". The set is asked
    // about SPRINT_READ, so a rule denying a project's sprints drops that project here too.
    projectFilter = { in: readable };
  }
  const where: Prisma.IntervalWhereInput = { orgId: ctx.orgId, projectId: projectFilter };
  if (input.status) where.status = input.status as "PLANNED" | "ACTIVE" | "COMPLETED";

  const intervals = await prisma.interval.findMany({
    where,
    take: Math.min((input.limit as number) || 10, 20),
    orderBy: { number: "desc" },
    // A count filter cannot name each sprint's own project, so with no project
    // named, an item of another READABLE project that points at a sprint still counts.
    include: { _count: { select: { workItems: { where: sprintItemsWhere(ctx.orgId, projectFilter) } } } },
  });
  return { count: intervals.length, intervals };
}

async function queryCrm(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.CRM_READ);
  if (denied) return denied;
  const where: Prisma.CrmContactWhereInput = { orgId: ctx.orgId };
  // Stages are stored canonical-uppercase; case-fold the filter so the LLM
  // passing "lead"/"Lead" still matches (mirrors the contacts GET route).
  if (input.stage)
    where.stage = canonicalizeStageFilter(input.stage as string);
  if (input.query) where.name = { contains: escapeLike(input.query as string), mode: "insensitive" };

  const contacts = await prisma.crmContact.findMany({
    where,
    take: Math.min((input.limit as number) || 20, 50),
    orderBy: { updatedAt: "desc" },
  });
  return { count: contacts.length, contacts };
}

async function queryFinance(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.FINANCE_READ);
  if (denied) return denied;
  const dateFilter: Record<string, Date> = {};
  if (input.startDate) dateFilter.gte = new Date(input.startDate as string);
  if (input.endDate) dateFilter.lte = new Date(input.endDate as string);
  const hasDate = Object.keys(dateFilter).length > 0;
  // A team-scoped project's expenses count only for those who can see it.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  const visible = await visibleProjectRecordsWhere(auth);

  const [revenues, expenses] = await Promise.all([
    prisma.revenue.findMany({ where: { orgId: ctx.orgId, ...(hasDate && { date: dateFilter }) } }),
    prisma.expense.findMany({ where: { orgId: ctx.orgId, AND: [visible], ...(hasDate && { date: dateFilter }) } }),
  ]);

  const totalRevenue = sumMoney(revenues.map((r) => r.amount));
  const totalExpenses = sumMoney(expenses.map((e) => e.amount));

  return {
    totalRevenue: moneyToNumber(totalRevenue),
    totalExpenses: moneyToNumber(totalExpenses),
    netIncome: moneyToNumber(totalRevenue.minus(totalExpenses)),
    revenueCount: revenues.length,
    expenseCount: expenses.length,
  };
}

async function generateIntervalBrief(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.SPRINT_READ);
  if (denied) return denied;
  // The sprint-data entry point the assistant reaches for when asked to prep a
  // retro, and the one that crashed: both ids go straight into `uuid` columns,
  // so an id the model invented rather than resolved threw P2007 out of the
  // agent loop. Reject it as a tool error the model can act on instead.
  if (!isOptionalUuid(input.projectId)) return invalidIdError("projectId");
  if (!isOptionalUuid(input.intervalId)) return invalidIdError("intervalId");
  const projectId = input.projectId as string;
  let interval;

  if (input.intervalId) {
    interval = await prisma.interval.findFirst({ where: { id: input.intervalId as string, orgId: ctx.orgId } });
  } else {
    // A Program Increment is ACTIVE for as long as any sprint inside it runs,
    // and holds no work items of its own — so an unqualified findFirst here
    // returns the container and the brief reports 0 points / 0 items while a
    // sprint is plainly in flight. Same rule the ceremony boards apply: EXCLUDE
    // the container rather than allowlist SPRINT, because only one of
    // IntervalKind's members is a container and a project running PHASEs or
    // ITERATIONs still has a real iteration to brief on. Ordered, because a
    // findFirst without one returns whatever the planner happens to pick.
    interval = await prisma.interval.findFirst({
      where: {
        orgId: ctx.orgId,
        projectId,
        status: "ACTIVE",
        intervalKind: { not: "PROGRAM_INCREMENT" },
      },
      orderBy: { number: "desc" },
    });
  }
  if (!interval) return { error: "No active interval found" };

  // The brief summarises a project's tickets, points and completion — SPRINT_READ
  // is held by MEMBER and VIEWER, and the interval was resolved by a caller id,
  // so without this it reported on projects the asker cannot open. Gated on the
  // INTERVAL's own project, not the input's: passing an intervalId from one
  // project alongside a readable projectId would otherwise slip through.
  const briefScope = await assertProjectRead(ctx, interval.projectId, "SPRINT_READ");
  if (briefScope) return { error: "No active interval found" };

  // Item titles are work-item data: they need ITEM_READ on that project too.
  // Without it the brief still gives the counts, but no titles.
  const mayReadItems = !(await assertProjectRead(ctx, interval.projectId, "ITEM_READ"));

  const sprint = interval;
  const items = (
    await prisma.workItem.findMany({
      where: { orgId: ctx.orgId, projectId: interval.projectId, intervalId: interval.id },
    })
  ).filter((i) => countsInSprint(i, sprint));
  const totalPoints = items.reduce((s, i) => s + (i.storyPoints ?? 1), 0);
  const completedItems = items.filter((i) => i.completedAt);
  const completedPoints = completedItems.reduce((s, i) => s + (i.storyPoints ?? 1), 0);
  const blockedOrOverdue = items.filter((i) => !i.completedAt && i.dueDate && new Date(i.dueDate) < new Date());

  const now = new Date();
  const intervalStart = new Date(interval.startDate);
  const intervalEnd = new Date(interval.endDate);
  const totalDays = Math.max((intervalEnd.getTime() - intervalStart.getTime()) / 86400000, 1);
  const elapsed = Math.max((now.getTime() - intervalStart.getTime()) / 86400000, 0);
  const percentTimeElapsed = Math.round((elapsed / totalDays) * 100);
  const percentComplete = totalPoints > 0 ? Math.round((completedPoints / totalPoints) * 100) : 0;

  return {
    interval: { id: interval.id, name: interval.name, number: interval.number, goal: interval.goal },
    dates: { start: interval.startDate, end: interval.endDate, percentTimeElapsed },
    progress: { totalItems: items.length, completedItems: completedItems.length, totalPoints, completedPoints, percentComplete },
    overdueItems: mayReadItems ? blockedOrOverdue.map((i) => ({ id: i.id, title: i.title, dueDate: i.dueDate })) : [],
    ...(!mayReadItems && { overdueCount: blockedOrOverdue.length }),
    onTrack: percentComplete >= percentTimeElapsed,
  };
}
