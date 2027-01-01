// src/lib/ai/egress/projection.ts
import type { ClassificationLevel } from "@prisma/client";
import { mintHandle, type HandleScope } from "./handles";
import { refusalForModel } from "./refusal";
import { connectorEgressMaps } from "../connectors";

// EXTERNAL connectors (github, …) contribute their egress mapping declaratively via
// the connector registry; we MERGE those contributions into the native static maps
// below so the global TOOL_ENTITY / EXPOSABLE_FIELDS / HANDLEABLE_FIELDS are byte-
// identical to the pre-registry literals — just sourced from one place each. Native
// (non-connector) cosmos entries stay hand-listed here (they are NOT connectors).
// Computed ONCE at module load (registry is populated by connectors/index.ts import).
const _connectorEgress = connectorEgressMaps();
//
// modelView structural projection. DEFAULT-DENY: only the fields explicitly
// listed per entityType survive into the model's view; everything else (esp. all
// free-text/content/money/PII) is dropped. Unknown entityType or non-entity value
// ⇒ full withhold. This is the field-level floor under the (future) classifier.
//
// Every field below is verified against the REAL executor return shape
// (src/lib/ai/executors/*.ts + tool-executor.ts) AND is a structural, non-CUI
// scalar (entity id / enum / iso-timestamp / non-money number / non-PII boolean).
// When a field's safety was genuinely ambiguous it was REMOVED — it is always
// safe to withhold more.

/**
 * Structural, non-CUI fields per entity. NEVER add a free-text/content/money/PII
 * field here. NATIVE cosmos entries are listed inline; EXTERNAL connector entities
 * (e.g. github_issue/github_pull_request) are merged in from the registry below.
 */
const NATIVE_EXPOSABLE_FIELDS: Record<string, readonly string[]> = {
  // listWorkItems/queryWorkItems return `id, ticketNumber, columnKey?, priority,
  // assigneeId, intervalId, parentId, storyPoints, dueDate, workItemTypeId,
  // completedAt?, tags, archived`. `archived` is a structural boolean (USMCPO-84:
  // the lists include archived items only when asked, and say which they are);
  // get_work_item returns it too. `parentId` is a uuid like `intervalId`: structural, and
  // what lets the agent walk an epic's children (COSMOS-177).
  // `columnKey` (FIX A) is unconstrained free text → dropped (orchestrate via id/status).
  // `title`/`description`/`tags` are content/arrays → never allowlisted/kept.
  work_item: [
    "id", "ticketNumber", "status", "priority", "storyPoints",
    // `reporterId` is a structural handle like `assigneeId`; the paired
    // `reporterName` is PII and is deliberately absent, so it drops by
    // default-deny exactly as `assigneeName` does.
    "dueDate", "startDate", "completedAt", "assigneeId", "reporterId", "projectId",
    "workItemTypeId", "intervalId", "parentId", "teamId", "createdAt", "updatedAt",
    "archived",
  ],
  // listTeams returns `id, projectId, name, key, memberCount, isMine`. `name`/`key`
  // are name-derived (dropped, as for project); the rest is structural.
  team: ["id", "projectId", "memberCount", "isMine"],
  // createNote/updateNote/deleteNote return `id, title, visibility`. The Note model
  // has NO projectId column (executor ignores the arg) → projectId removed (FIX C).
  // `title` is content → excluded. authorId/timestamps appear on richer shapes.
  note: ["id", "visibility", "authorId", "createdAt", "updatedAt"],
  // addComment/listComments return `id, workItemId?, authorId, createdAt, updatedAt`.
  // `content`/`contentPreview` are CUI → excluded.
  comment: ["id", "workItemId", "authorId", "createdAt", "updatedAt", "editedAt"],
  // listTimeEntries returns `billableType` (enum) + `status` (enum), NOT booleans
  // `billable`/`approved` (FIX C). `rate`/`client`/`description` are money/PII/content.
  time_entry: [
    "id", "hours", "billableType", "status", "date", "userId",
    "projectId", "workItemId", "approvedById", "createdAt", "updatedAt",
  ],
  // listProjects returns `id, name, key, description, archived, enabledFeatures,
  // createdAt, updatedAt`. `name`/`key`/`description` are name-derived/content and
  // sensitive for gov → dropped (FIX C: id + timestamps + structural `archived` only).
  project: ["id", "archived", "createdAt", "updatedAt"],
  // listIntervals/createInterval return `id, number, status, intervalKind, startDate, endDate,
  // projectId, createdAt` (+ nested `_count` object, dropped). `name`/`goal`/`report` excluded.
  interval: ["id", "number", "status", "intervalKind", "startDate", "endDate", "projectId", "createdAt"],
  // draft_work_item_batch returns `batchId, revision, rowCount, problemCount,
  // card`. The id and the three numbers are structural; `card` holds the project
  // key and row titles (content) and projects to `{}`.
  work_item_batch: ["batchId", "revision", "rowCount", "problemCount"],
  // queryCrm returns full CrmContact rows. Structural scalars only; `name`/`value`/
  // `dealValue`/`contactInfo`/`notes`/`customFields` are PII/money/content → excluded.
  crm_contact: ["id", "stage", "ownerId", "createdAt", "updatedAt"],
  // listOrgMembers returns `{userId, name, email, role}`. name/email are PII →
  // allowlist ONLY userId + role (FIX C).
  org_member: ["userId", "role"],
  // listProjectMembers returns `{projectMemberId, userId, name, email, role, isBot,
  // teamIds}`; add/remove_project_member return `{member: {id, projectId, userId,
  // role}}`. name/email are PII and teamIds an array → dropped.
  project_member: ["id", "projectMemberId", "projectId", "userId", "role", "isBot"],
  // add/remove_team_member return `{membership: {id, teamId, projectId, userId}}`.
  team_membership: ["id", "teamId", "projectId", "userId"],
  // get_person returns `{person, projects[], teams[], openAssignments, assignments[]}`.
  // Names, keys, emails, titles and the free-text `columnKey` are content/PII; ids,
  // roles, flags and an assignment's number, priority, due date and sprint are
  // structural, the same fields `work_item` keeps. The assignments are a TOP-level
  // array so they are projected element by element: nested inside
  // `openAssignments` they were dropped whole, and the model saw only a count.
  person: [
    "userId", "role", "projectId", "teamId", "isLead", "archived", "count", "total",
    "id", "ticketNumber", "priority", "dueDate", "intervalId",
  ],
  // queryComplianceControls returns `controlId, framework, title, status, notes,
  // dueDate` (+ `id` on update). `title`/`notes` are content → excluded.
  compliance_control: ["id", "framework", "controlId", "status", "dueDate"],
  // semanticSearch hits are `{type, id, title, snippet, similarity, url}`.
  // Expose id/type/similarity ONLY — `title`/`snippet`/`url` are/derive CUI.
  search_result: ["id", "type", "similarity"],
  // listObjectives/create/updateObjective return id/projectId/ownerId/parentId/status/
  // title/description/targetDate/sortOrder/progress/health(+keyResults[]). `title`/
  // `description` are content, `keyResults` a nested array → dropped; `progress`(0-100)
  // + `health`(stoplight) are structural.
  objective: [
    "id", "projectId", "ownerId", "parentId", "status", "health", "progress",
    "targetDate", "sortOrder", "createdAt", "updatedAt", "overdue",
  ],
  // create/update/listKeyResult return id/objectiveId/ownerId/status/rag/confidence/
  // lowerIsBetter/sortOrder + title + start/current/targetValue + unit. `title`/`unit`
  // are content; the *Value metrics are ambiguous domain values → dropped. `confidence`
  // (0-100) + `rag` (stoplight enum) are structural.
  key_result: [
    "id", "objectiveId", "ownerId", "status", "rag", "confidence",
    "lowerIsBetter", "sortOrder", "createdAt", "updatedAt",
  ],
  // addKrCheckin returns id/keyResultId/confidence/rag/checkedInById/createdAt. The
  // check-in `value` (a domain metric) + `note` (content) are NOT selected/exposed.
  kr_checkin: ["id", "keyResultId", "confidence", "rag", "checkedInById", "createdAt"],
  // linkKeyResultItem returns id/keyResultId/workItemId/createdAt — all structural FKs.
  key_result_link: ["id", "keyResultId", "workItemId", "createdAt"],
  // add/remove_objective_dependency return id + the dependency's two objective ids — all structural FKs.
  objective_dependency: ["id", "objectiveId", "dependsOnId", "createdAt"],
  // listMilestones/create/update return id/projectId/ownerId/intervalId/status/dueDate/
  // autoStatus/completedAt/scheduleEscalate/actualDate/sortOrder(+title).
  // `title`/`description` are content → dropped.
  milestone: [
    "id", "projectId", "ownerId", "intervalId", "status", "dueDate", "autoStatus",
    "completedAt", "scheduleEscalate", "actualDate",
    "sortOrder", "createdAt", "updatedAt",
  ],
  // create/updateBlocker return id/code/title/type/status/owner/projectId/
  // customerNotified/escalate/identifiedAt/resolvedAt/targetDate/classification. `title`/
  // `whatUnblocks` are content, `owner` is PII → dropped; `code` (BL-NNN) is structural.
  blocker: [
    "id", "code", "projectId", "type", "status", "customerNotified",
    "escalate", "identifiedAt", "resolvedAt", "targetDate", "classification", "createdAt", "updatedAt",
  ],
  // create/updateDeliverable return id/code/title/clin/status/owner/projectId/baselineDue/
  // actualSubmission/govAcceptance/escalate/revisionCycle/milestoneId/contractId/intervalId/
  // classification. `title`/`clin`(contract line) are content/sensitive, `owner` PII → dropped.
  // `contractId`/`intervalId` are entity ids exactly like `milestoneId`: structural, and what
  // lets the agent walk "the CDRLs under this contract / planned into this sprint".
  // `piObjective` and `dueGate` are NOT here and must not be added: the objective is the
  // programme's own prose (content, and sensitive for a gov tenant) and a gate label names a
  // customer event. Neither is an id, an enum or a timestamp.
  deliverable: [
    "id", "code", "projectId", "status", "baselineDue", "actualSubmission", "govAcceptance",
    "escalate", "revisionCycle", "milestoneId", "contractId", "intervalId", "classification",
    "createdAt", "updatedAt",
  ],
  // create/updateChangeRequest return id/code/title/type/status/costImpact/scheduleDaysImpact/
  // projectId/modRequired/decidedAt/implDate/submittedDate/classification. `title`/
  // `type`(free text) are content, `costImpact` is money → dropped; `scheduleDaysImpact`(days) kept.
  change_request: [
    "id", "code", "projectId", "status", "scheduleDaysImpact", "modRequired", "decidedAt",
    "implDate", "submittedDate", "classification", "createdAt", "updatedAt",
  ],
  // listFeedback/create/setStatus return id/type/status/voteCount/workItemId/projectId/authorId/
  // title/description/timestamps. `title`/`description` are the reporter's words → dropped
  // (the executor carries them so the COMMERCIAL path keeps them; gov gets structural only).
  feedback: ["id", "type", "status", "voteCount", "workItemId", "createdAt"],
  // listMeetings/create/update return id/projectId/sprintId/customTypeId/meetingType/status/
  // meetingDate/createdById(+title). `title`/`notes`/`transcript` are content → not exposed.
  // `calendarCopies` is create_meeting's own "queued" | "none": a fixed enum, so the
  // model can say Outlook copies are on their way rather than that they arrived.
  meeting: [
    "id", "projectId", "sprintId", "customTypeId", "meetingType", "status",
    "meetingDate", "createdById", "createdAt", "updatedAt", "calendarCopies",
  ],
  // listGoals/create/update return id/projectId/ownerId/status/progress/progressMode/
  // targetDate/sortOrder(+title). `title`/`description` are content → dropped.
  goal: [
    "id", "projectId", "ownerId", "status", "progress", "progressMode",
    "targetDate", "sortOrder", "createdAt", "updatedAt",
  ],
  // listKpis/create/update return id/projectId/direction/autoSource/autoWindowDays/sortOrder
  // + name/unit/target|currentValue. `name`/`unit` content + the *Value metrics ambiguous → dropped.
  kpi: [
    "id", "projectId", "direction", "autoSource", "autoWindowDays",
    "sortOrder", "createdAt", "updatedAt",
  ],
  // listItemLinks/link_items return id/type/sourceItemId/targetItemId/source|targetTicketNumber
  // (+source|targetTitle). ticket numbers are structural; the titles are content → dropped.
  work_item_link: [
    "id", "type", "sourceItemId", "targetItemId", "sourceTicketNumber", "targetTicketNumber", "createdAt",
  ],
  // listTransitions returns { itemId, transitions: [{ id, name, to, toCategory, requiresInput,
  // input }] }. `name` is a workflow author's label and `to` a status key (free text, like
  // columnKey above), and an open workflow's `id` embeds that key → all three are handles,
  // never readable. `toCategory` is the 4-value enum; `requiresInput` a boolean.
  work_item_transition: ["toCategory", "requiresInput"],
  // listBoards returns id/projectId/type/sortOrder/createdAt/ownedByMe(+name). `name`/`slug` are
  // content/url-ish → dropped. `ownedByMe` is a boolean about the caller (did they make this
  // board), like team's `isMine`: it decides whether they may rename it, and names no one.
  board: ["id", "projectId", "type", "sortOrder", "createdAt", "ownedByMe"],
  // Saved views (saved filters): list/create/update/share return id/visibility/
  // projectId/teamId/ownerId/flags/updatedAt, flat. `name`/`description` are the
  // owner's words, `ownerName`/`teamName`/`projectKey` are names and `url` embeds
  // the org slug → all dropped. A create asked to share says so with the asked
  // visibility (an enum) and the next tool's name (a constant).
  saved_view: [
    "id", "visibility", "projectId", "teamId", "ownerId", "mine", "canEdit", "canDelete",
    "favorite", "partiallyRestricted", "updatedAt", "requestedVisibility", "nextStep",
  ],
  // Sprint ceremonies. get_ceremony nests a sprint, a board, its shipped work and
  // the ceremony; each nested object is projected through this one list, so it
  // names the structural scalars any of them carry. Note and action TEXT, board
  // and sprint names, column names and item titles are content → dropped.
  ceremony: [
    "id", "kind", "status", "closedAt", "type", "teamId", "number", "startDate", "endDate",
    "ticketNumber", "storyPoints", "noteCount", "actionCount", "showsNoteAuthors",
  ],
  // add/update/delete a retro note: `text` is the note, never kept; `authorId` is
  // already withheld by the service unless the board shows authors. `columnKey`
  // is dropped: a retro board's columns are named by its users, so the key is
  // free text, as a work item's columnKey is.
  ceremony_note: ["id", "authorId", "isMine", "createdAt"],
  // add/update/delete a retro action item: `text` is content → dropped.
  ceremony_action: ["id", "ownerId", "dueDate", "workItemId", "promotedWorkItemId", "createdAt"],
  // listDocuments returns id/projectId/uploadedById/contentType/format/status/size/pageCount/
  // classificationLevel(+title). `title`/`filename`/`storageKey` are content → dropped; the MIME
  // `contentType`, `format`, parse `status`, and `classificationLevel` are structural.
  document: [
    "id", "projectId", "uploadedById", "contentType", "format", "status", "size",
    "pageCount", "classificationLevel", "createdAt", "updatedAt",
  ],
  // listPartners returns id/type/status/socioEconomic/perfRating/ndaOnFile/ndaExpiry(+name).
  // `name`/contact* fields are PII → dropped; the set-aside category + rating are structural.
  partner: [
    "id", "type", "status", "socioEconomic", "perfRating", "ndaOnFile", "ndaExpiry", "createdAt", "updatedAt",
  ],
  // listProducts returns id/status/currency(+name/category). `name`/`category` are content,
  // `price` is money (not selected) → dropped; `status`/`currency` are structural.
  product: ["id", "status", "currency", "createdAt", "updatedAt"],
  // EXTERNAL connector entities (github_issue/github_pull_request — structural-only:
  // number/state/draft/timestamps, title/body WITHHELD) are merged in from the
  // connector registry (see github.descriptor.ts), not listed here.
  //
  // Intentionally NO entry (⇒ full withhold) for: finance/accounting (amounts +
  // client are sensitive), google email/doc/event/file/contact (bodies are the
  // worst CUI), generated briefs, fetch_url. Their commercial-unclassified case
  // still flows (the gate exposes BEFORE projection); their withheld case is total.
};

/**
 * NATIVE static entries merged with EXTERNAL connector contributions (registry).
 *
 * EXPORTED (read-only) so the cutover exposability-map snapshot/gate
 * (scripts/cutover/lib/exposability.ts) serializes the EXACT same merged map the
 * gate enforces — never a re-hardcoded copy that could drift. This is a pure
 * read of the already-computed constant; the gate/projection behavior is unchanged.
 */
export const EXPOSABLE_FIELDS: Record<string, readonly string[]> = {
  ...NATIVE_EXPOSABLE_FIELDS,
  ..._connectorEgress.exposableFields,
};

/**
 * HANDLEABLE_FIELDS — the per-entity allowlist of withheld CUI **string** fields
 * that may be surfaced to the CUI-blind model as an OPAQUE HANDLE (a token, never
 * the value) so the model can carry/route that value into a later tool call by
 * reference. This is ORTHOGONAL to EXPOSABLE_FIELDS (which is left UNCHANGED):
 * EXPOSABLE_FIELDS is the set of structural scalars the model may READ; a
 * HANDLEABLE field is content the model may NOT read but may REFERENCE.
 *
 * DEFAULT-DENY: a field is minted into a handle ONLY when (a) it is listed here for
 * the entity type AND (b) it is present as a NON-EMPTY STRING on the SOURCE entity.
 * Unknown entity types / non-entity results get NO handles (augmentWithHandles is a
 * no-op). Every field below is verified against the REAL executor return shapes
 * (src/lib/ai/executors/*.ts + tool-executor.ts) — only fields that actually appear
 * on a returned entity are listed (a listed-but-absent field simply never mints).
 *
 * ACCEPTED, DOCUMENTED TRADE (threat-model item 9): a handle reveals a CUI field's
 * PRESENCE / non-emptiness to the model (not its content) — a tiny metadata
 * increase over dropping it entirely, accepted for the act-by-reference capability.
 * It can be made opt-in per deployment later (the EGRESS_HANDLES_ENABLED flag in
 * the loop already gates the whole mechanism off).
 */
const NATIVE_HANDLEABLE_FIELDS: Record<string, readonly string[]> = {
  // work-items: create/update/list all return `title` (CUI). `description` is NOT
  // present on any work_item executor return shape today (input/embedding only),
  // so it is intentionally OMITTED — listing it would never mint (default-deny by
  // absence) and would misrepresent the shape contract.
  work_item: ["title"],
  // transitions: the model passes `id` back to transition_item by reference.
  work_item_transition: ["id", "name", "to"],
  // notes: create/update return `title` (CUI). `content` is NOT in the note return
  // shapes (only title + visibility), so it is omitted (default-deny by absence).
  note: ["title"],
  // comments: listComments returns full `content`; addComment returns a derived
  // `contentPreview` (a 200-char CUI slice). Both are referenceable content.
  comment: ["content", "contentPreview"],
  // crm: queryCrm returns full CrmContact rows → `name` (PII) + `notes` (content).
  crm_contact: ["name", "notes"],
  // semantic_search hits carry `title` + `snippet` (both derive CUI content).
  search_result: ["title", "snippet"],
  // No entry (⇒ no handles) for: project/interval/time_entry/org_member/
  // compliance_control/github_* and all unmapped (finance/google/...) — either
  // their content fields aren't surfaced or referencing them isn't in scope yet.
  // EXTERNAL connectors may contribute handleable fields via the registry; they
  // are merged in below. (github contributes none today.)
};

/** NATIVE static entries merged with EXTERNAL connector contributions (registry). */
export const HANDLEABLE_FIELDS: Record<string, readonly string[]> = {
  ...NATIVE_HANDLEABLE_FIELDS,
  ..._connectorEgress.handleableFields,
};

const NATIVE_TOOL_ENTITY: Record<string, string> = {
  query_work_items: "work_item", list_work_items: "work_item",
  // get_work_item returns the full body; `description` is content and stays
  // OUT of EXPOSABLE_FIELDS, so a withheld result drops it like `title`.
  get_work_item: "work_item",
  // CQL search: rows are work items; its `cql`/`url` strings are dropped with
  // the rest of the free text when withheld. describe_cql has no entry: the
  // values it lists are names, so a withheld result is withheld whole.
  search_work_items: "work_item",
  create_work_item: "work_item", update_work_item: "work_item", delete_work_item: "work_item",
  draft_work_item_batch: "work_item_batch",
  // archive_work_item returns the same shape delete_work_item does
  // ({ id, ticketNumber, title, archived }). Its `archived` flag passes since
  // `archived` was allowlisted for the item lists (USMCPO-84); `title` is
  // excluded by the same entry that already excludes it for its sibling.
  archive_work_item: "work_item",
  list_transitions: "work_item_transition", transition_item: "work_item",
  list_notes: "note", get_note: "note",
  create_note: "note", update_note: "note", share_note: "note", delete_note: "note",
  add_comment: "comment", list_comments: "comment", delete_comment: "comment",
  log_time: "time_entry", list_time_entries: "time_entry",
  list_projects: "project",
  query_intervals: "interval", list_intervals: "interval", create_interval: "interval",
  query_crm: "crm_contact",
  list_org_members: "org_member",
  list_project_members: "project_member", add_project_member: "project_member",
  remove_project_member: "project_member", get_person: "person",
  add_team_member: "team_membership", remove_team_member: "team_membership",
  bulk_update_work_items: "work_item",
  query_compliance_controls: "compliance_control", update_compliance_control: "compliance_control",
  semantic_search: "search_result",
  // Projects + intervals (writes reuse the existing project/interval structural entities).
  create_project: "project", update_project: "project",
  update_interval: "interval", complete_interval: "interval",
  // PM register writes (blocker/deliverable/change_request structural-only).
  create_blocker: "blocker", update_blocker: "blocker", list_blockers: "blocker",
  create_deliverable: "deliverable", update_deliverable: "deliverable", list_deliverables: "deliverable",
  create_change_request: "change_request", update_change_request: "change_request", list_changes: "change_request",
  // OKRs.
  list_objectives: "objective", create_objective: "objective",
  update_objective: "objective", delete_objective: "objective",
  create_key_result: "key_result", update_key_result: "key_result",
  add_kr_checkin: "kr_checkin", link_key_result_item: "key_result_link",
  add_objective_dependency: "objective_dependency", remove_objective_dependency: "objective_dependency",
  // Milestones.
  list_teams: "team",
  list_milestones: "milestone", create_milestone: "milestone",
  update_milestone: "milestone", delete_milestone: "milestone",
  // Feedback (title/description withheld for gov — see feedback exposable comment).
  list_feedback: "feedback", create_feedback: "feedback", set_feedback_status: "feedback",
  // Meetings.
  list_meetings: "meeting", get_meeting: "meeting", create_meeting: "meeting",
  update_meeting: "meeting", delete_meeting: "meeting",
  // Goals + KPIs.
  list_goals: "goal", create_goal: "goal", update_goal: "goal",
  list_kpis: "kpi", create_kpi: "kpi", update_kpi: "kpi",
  // Work-item dependency links.
  list_item_links: "work_item_link", link_items: "work_item_link", unlink_items: "work_item_link",
  // Boards + documents (read).
  list_boards: "board", get_board: "board", create_board: "board",
  update_board: "board", set_board_columns: "board", delete_board: "board", list_documents: "document", get_document: "document",
  // Saved views + sprint ceremonies. Promoting an action item answers with the
  // work item it filed.
  list_saved_views: "saved_view", create_saved_view: "saved_view", update_saved_view: "saved_view",
  share_saved_view: "saved_view", delete_saved_view: "saved_view",
  get_ceremony: "ceremony", open_ceremony: "ceremony", close_ceremony: "ceremony",
  add_ceremony_note: "ceremony_note", update_ceremony_note: "ceremony_note", delete_ceremony_note: "ceremony_note",
  add_ceremony_action: "ceremony_action", update_ceremony_action: "ceremony_action",
  delete_ceremony_action: "ceremony_action", promote_ceremony_action: "work_item",
  // CRM contact writes (reuse crm_contact) + partner/product reads.
  create_crm_contact: "crm_contact", update_crm_contact: "crm_contact",
  list_partners: "partner", list_products: "product",
  // EXTERNAL connector tools (github read-only → structural-only github_issue/
  // github_pull_request so a gov tenant sees number/state/timestamps, never
  // titles/bodies) are merged in from the registry (github.descriptor.ts).
  // No mapping ⇒ undefined ⇒ full withhold: query_finance, get_finance_summary,
  // log_revenue, log_expense, get_trial_balance, get_profit_and_loss,
  // generate_interval_brief, fetch_url, process_transcript, and all google_* tools.
};

/**
 * NATIVE static entries merged with EXTERNAL connector contributions (registry).
 *
 * EXPORTED (read-only) for the cutover exposability-map snapshot/gate — see the
 * EXPOSABLE_FIELDS note above. `entityTypeForTool` remains the single-lookup
 * accessor used by the loop; the snapshot needs the WHOLE map, so the merged
 * constant is exported too (a pure read; no behavior change).
 */
export const TOOL_ENTITY: Record<string, string> = {
  ...NATIVE_TOOL_ENTITY,
  ..._connectorEgress.toolEntity,
};

export function entityTypeForTool(toolName: string): string | undefined {
  return TOOL_ENTITY[toolName];
}

const WITHHELD = { withheld: true as const, ref: "withheld:structural" };

/** Fields whose "not set" says something: a comment with no edit time has no recorded edit. */
const NULL_IS_AN_ANSWER = new Set(["editedAt"]);

function projectOne(value: unknown, fields: readonly string[]): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return WITHHELD;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = src[f];
    // Only keep allowlisted SCALARS (string id/enum/iso-date, number, boolean).
    // Drop nested objects/arrays even if the key is allowlisted — they could
    // carry un-allowlisted CUI. (A scalar allowlisted field is safe by construction.)
    if (v === null && NULL_IS_AN_ANSWER.has(f)) out[f] = null;
    if (v === null || v === undefined) continue;
    // Executors return Prisma's Dates, not strings: the same date either way.
    if (v instanceof Date) { out[f] = v.toISOString(); continue; }
    const t = typeof v;
    if (t === "string" || t === "number" || t === "boolean") out[f] = v;
  }
  return out;
}

/**
 * Project a withheld entity value to its model-safe structural view.
 * - unknown entityType ⇒ full withhold.
 * - array ⇒ element-wise projection.
 * - object ⇒ allowlisted top-level scalars only.
 * - anything else (string/number) ⇒ full withhold.
 *
 * NOTE: read/list executors wrap their items in an object (e.g. `{count, items}`),
 * so the LOOP should call `projectResult` (which unwraps wrappers) — not this
 * directly. This stays exported for the per-element/per-entity unit semantics
 * and for callers that already hold a bare entity or entity[].
 */
export function projectStructural(value: unknown, entityType: string | undefined): unknown {
  if (!entityType) return WITHHELD;
  const fields = EXPOSABLE_FIELDS[entityType];
  if (!fields) return WITHHELD;
  if (Array.isArray(value)) return value.map((el) => projectOne(el, fields));
  return projectOne(value, fields);
}

/**
 * Project a withheld TOOL RESULT (the executor's return value, including its
 * wrapper) to its model-safe structural view. This is what the agent loop uses.
 *
 * Read/list executors return WRAPPERS, not bare arrays — e.g.
 *   listWorkItems        → { count, items: [...] }
 *   listComments         → { count, comments: [...] }
 *   listTimeEntries      → { count, totalHours, entries: [...] }
 *   listProjects         → { count, projects: [...] }
 *   list/queryIntervals     → { count, intervals: [...] }
 *   queryCrm             → { count, contacts: [...] }
 *   queryComplianceCtrls → { total, summary, count, controls: [...] }
 *   semanticSearch       → { query, count, results: [...] }
 *   listOrgMembers       → { count, members: [...] }
 * Calling `projectStructural({count, items}, "work_item")` would project the
 * wrapper's OWN top-level keys (not entity keys) → `items` (array) dropped → `{}`.
 * So the model would get nothing useful. `projectResult` unwraps generically:
 *
 * - unknown entityType ⇒ FULL withhold.
 * - array ⇒ element-wise structural projection (a bare entity[] result).
 * - object ⇒ for each top-level key:
 *     • array value      → project it element-wise (the entity collection);
 *     • number/boolean   → KEEP (counts/flags/totals are non-CUI structural);
 *     • anything else     → DROP (strings, nested objects → default-deny: could be CUI).
 *   This preserves `{count: 3, items: [{id, status}]}` while dropping any
 *   free-text wrapper field (e.g. semanticSearch's echoed `query`).
 *     • nested object  → projected through the SAME allowlist, so a
 *       `{created: true, blocker: {...}}` wrapper keeps the entity's
 *       allowlisted scalars instead of collapsing to `{created: true}`;
 *   and FINALLY the whole object is run through `projectOne` as well, which
 *   is what makes a SINGLE-entity return work at all — see the note there.
 * - non-object/array (bare string/number) ⇒ FULL withhold.
 *
 * A REFUSAL (`{ error }`) is read first, mapped tool or not: the rules above
 * would drop its text and hand the model `{}`, which reads as "nothing there".
 * Only server-written text reaches the model; see refusal.ts. `toolName` is the
 * call's own, so this tool's internal-failure answer can be recognised.
 */
export function projectResult(value: unknown, entityType: string | undefined, toolName?: string): unknown {
  const refusal = refusalForModel(value, toolName);
  if (refusal) return refusal;
  if (!entityType) return WITHHELD;
  const fields = EXPOSABLE_FIELDS[entityType];
  if (!fields) return WITHHELD;

  if (Array.isArray(value)) {
    return value.map((el) => projectOne(el, fields));
  }
  if (value === null || typeof value !== "object") return WITHHELD;

  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (Array.isArray(v)) {
      out[k] = v.map((el) => projectOne(el, fields));
    } else if (typeof v === "number" || typeof v === "boolean") {
      // counts / totals / flags — non-CUI structural metadata.
      out[k] = v;
    } else if (v !== null && typeof v === "object") {
      // A nested ENTITY, as every create/update returns:
      // `{ created: true, blocker: {...} }`. Projected through the same
      // allowlist, so only allowlisted scalars of it survive. Dropping these
      // outright is what made ~30 MAPPED tools answer `{created: true}` and
      // nothing else. A nested object that is NOT an entity (a `summary`
      // aggregate, say) survives this as `{}` or as whatever allowlisted
      // scalar names it happens to share — which is default-deny either way,
      // and is pinned by a test so the behaviour is chosen, not incidental.
      out[k] = projectOne(v, fields);
    }
    // Bare strings at this level are still DROPPED here: a wrapper's own
    // string is free text (semanticSearch's echoed `query`). The allowlisted
    // scalars of a SINGLE entity are recovered below instead.
  }

  // The single-entity case, which this function never handled.
  //
  // Every branch above treats the top-level object as a WRAPPER around
  // entities. A tool that returns one entity flat — `get_work_item`,
  // `archive_work_item`, every `{updated: true, ...}` — fell through all of
  // them, because an entity's `id` is a string and strings are dropped. So
  // `get_work_item` answered `{ticketNumber: 7}`: not even the id the model
  // needs to refer to it again. The allowlist was never consulted at all.
  //
  // `projectOne` reads the ALLOWLIST rather than the source keys and keeps
  // only allowlisted scalars, so running it over the same object adds exactly
  // the allowlisted fields and nothing else. On a genuine wrapper it is a
  // no-op: `count` and `items` are not entity field names.
  Object.assign(out, projectOne(src, fields));
  return out;
}

/**
 * Mint opaque handles for the withheld CUI string fields of a SINGLE projected
 * entity, IN PLACE, against its matching source entity. Default-deny: only
 * `HANDLEABLE_FIELDS[entityType]` fields that are present as a NON-EMPTY STRING on
 * the source are minted; the projected (structural) fields are untouched — we only
 * ADD handle tokens. Returns the count of handles minted.
 */
async function augmentOneEntity(
  projected: unknown,
  source: unknown,
  fields: readonly string[],
  entityType: string,
  scope: HandleScope,
  ceiling: ClassificationLevel,
): Promise<number> {
  // We can only attach handles to a projected OBJECT entity matched to a source
  // OBJECT entity. (projectOne yields WITHHELD for non-objects → nothing to augment.)
  if (projected === null || typeof projected !== "object" || Array.isArray(projected)) return 0;
  if (source === null || typeof source !== "object" || Array.isArray(source)) return 0;
  const proj = projected as Record<string, unknown>;
  const src = source as Record<string, unknown>;
  let minted = 0;
  for (const field of fields) {
    const v = src[field];
    if (typeof v !== "string" || v.length === 0) continue; // present, non-empty STRING only
    // C1: bind the WITHHOLD ceiling to the handle so resolving it later forces the
    // resolving turn's result to re-gate at ≥ this ceiling (mint-ceiling binding).
    proj[field] = await mintHandle(scope, v, { entityType, fieldName: field }, ceiling);
    minted++;
  }
  return minted;
}

/**
 * augmentWithHandles — the MINT side of the opaque-handle resolver.
 *
 * Takes the already-projected, model-safe structural `modelView` (the output of
 * {@link projectResult}) plus the ORIGINAL `sourceOutput` the executor returned,
 * and ADDS an opaque handle TOKEN for each withheld CUI string field listed in
 * `HANDLEABLE_FIELDS[entityType]` that is present on the matching source entity.
 * The model then sees the structural fields (as before) PLUS a token standing in
 * for each handleable CUI field — letting it reference (move/file/route) a value it
 * cannot read.
 *
 * MATCHING: it mirrors `projectResult`'s unwrapping EXACTLY so projected elements
 * line up with their source elements by index:
 *   - unknown entityType / no HANDLEABLE_FIELDS / non-entity (WITHHELD) view ⇒
 *     no-op (returns the view unchanged, 0 minted) — default-deny.
 *   - bare array view  ⇒ element i ↔ sourceArray[i].
 *   - object wrapper   ⇒ for each top-level key whose model-view value is an ARRAY
 *     (the entity collection projectResult kept), element i ↔ source[key][i].
 *     Wrapper scalars (count/flags) carry no handleable content → skipped.
 *
 * `ceiling` is the WITHHOLD ceiling of THIS result (resolved by the loop). It is
 * bound to every minted handle (C1) so resolving a handle later forces the resolving
 * turn's result to re-gate at ≥ this ceiling.
 *
 * Returns the (mutated) model view and the total handle count for the AC-4 audit.
 * NOTE: mutates the modelView in place (it is freshly built by projectResult each
 * turn and not shared) — the source output is never mutated.
 */
export async function augmentWithHandles(
  modelView: unknown,
  sourceOutput: unknown,
  entityType: string | undefined,
  scope: HandleScope,
  ceiling: ClassificationLevel,
): Promise<{ modelView: unknown; minted: number }> {
  if (!entityType) return { modelView, minted: 0 };
  const fields = HANDLEABLE_FIELDS[entityType];
  if (!fields || fields.length === 0) return { modelView, minted: 0 };
  // A fully-withheld (non-entity) view has nothing structural to augment.
  if (modelView === null || typeof modelView !== "object") return { modelView, minted: 0 };

  let minted = 0;

  // Bare array view ↔ bare source array (projectResult mapped element-wise).
  if (Array.isArray(modelView)) {
    if (!Array.isArray(sourceOutput)) return { modelView, minted: 0 };
    for (let i = 0; i < modelView.length; i++) {
      minted += await augmentOneEntity(modelView[i], sourceOutput[i], fields, entityType, scope, ceiling);
    }
    return { modelView, minted };
  }

  // Object wrapper: for each key whose model-view value is an array (the projected
  // entity collection), match element-wise against the same key in the source.
  if (sourceOutput === null || typeof sourceOutput !== "object" || Array.isArray(sourceOutput)) {
    return { modelView, minted: 0 };
  }
  const view = modelView as Record<string, unknown>;
  const src = sourceOutput as Record<string, unknown>;
  for (const [key, projVal] of Object.entries(view)) {
    if (!Array.isArray(projVal)) continue; // wrapper scalars (count/flags) — no content
    const srcVal = src[key];
    if (!Array.isArray(srcVal)) continue; // shape changed under us → skip (default-deny)
    for (let i = 0; i < projVal.length; i++) {
      minted += await augmentOneEntity(projVal[i], srcVal[i], fields, entityType, scope, ceiling);
    }
  }
  return { modelView, minted };
}
