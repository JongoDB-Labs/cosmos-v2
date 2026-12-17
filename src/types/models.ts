export interface Board {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  type:
    | "KANBAN"
    | "SCRUM"
    | "BACKLOG"
    | "TABLE"
    | "CALENDAR"
    | "TIMELINE"
    | "OKR"
    | "DASHBOARD"
    | "PORTFOLIO"
    | "RAID"
    | "ROADMAP"
    | "CFD"
    | "PROGRAM";
  config: Record<string, unknown>;
  sortOrder: number;
  createdAt: string;
  columns?: BoardColumn[];
  /** The team that owns the board, if any (the board GET returns the full row). */
  teamId?: string | null;
}

export interface BoardColumn {
  id: string;
  boardId: string;
  name: string;
  key: string;
  color: string;
  wipLimit: number | null;
  sortOrder: number;
  category: "TODO" | "IN_PROGRESS" | "DONE" | "CANCELLED";
}

export interface WorkItemTypeInfo {
  id: string;
  key: string;
  name: string;
  icon: string | null;
  color: string | null;
  celebrateOnComplete?: boolean;
}

export interface WorkItem {
  id: string;
  orgId: string;
  projectId: string;
  workItemTypeId: string;
  title: string;
  description: string;
  columnKey: string;
  assigneeId: string | null;
  priority: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  intervalId: string | null;
  /** The team that owns this item, set apart from who it's assigned to. */
  teamId?: string | null;
  parentId: string | null;
  ticketNumber: number;
  storyPoints: number | null;
  /** Time tracking, in SECONDS (Jira's worklog unit). */
  originalEstimate?: number | null;
  remainingEstimate?: number | null;
  timeSpent?: number | null;
  sortOrder: number;
  dueDate: string | null;
  startDate: string | null;
  /** Unified date model: actual start (auto-captured on first in-progress). */
  actualStart: string | null;
  completedAt: string | null;
  /** SAFe classification: main-effort value vs enabling work. */
  workCategory: "BUSINESS" | "ENABLER";
  tags: string[];
  /** Hand-set meeting callout colour, painted as a coloured border on the card.
   *  A key of `WORK_ITEM_HIGHLIGHTS` (`@/lib/work-items/highlights`); narrow it
   *  with `isWorkItemHighlight` before use — the column is plain TEXT, so an
   *  unrecognised value from another build can reach here. */
  highlight?: string | null;
  /** Archived (out of the way, not deleted); null when active. */
  archivedAt?: string | null;
  /** Why it was cancelled (COSMOS-206); null when not cancelled with a reason. */
  cancelReason?: "OBE" | "OTHER" | "MERGED" | null;
  cancelNote?: string | null;
  /** Set when this item was merged into another (COSMOS-207). */
  mergedIntoId?: string | null;
  customFields: Record<string, unknown>;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  workItemType?: WorkItemTypeInfo;
  /** Populated by routes that `include` the hierarchy (detail + list GET). */
  parent?: WorkItemRef | null;
  children?: WorkItemRef[];
  /** Multi-assign (FR 1d38496a): the FULL assignee set, primary first.
   *  `assigneeId` stays the primary/owner. */
  assignees?: WorkItemAssigneeRef[];
}

/** One member of a work item's assignee set. */
export interface WorkItemAssigneeRef {
  userId: string;
  user?: { id: string; displayName: string; avatarUrl: string | null };
}

/** Lightweight work-item reference used for parent/children links. */
export interface WorkItemRef {
  id: string;
  title: string;
  ticketNumber: number;
  workItemTypeId: string;
  columnKey?: string;
  /** The ACTUAL end date. Present so a sub-item can be shown struck through
   *  when it is finished — `columnKey` alone cannot answer that on the board
   *  types that own no columns. See `@/lib/work-items/done-state`. */
  completedAt?: string | null;
}

export interface Interval {
  id: string;
  orgId: string;
  projectId: string;
  intervalKind: string;
  number: number;
  name: string;
  goal: string;
  startDate: string;
  endDate: string;
  status: "PLANNED" | "ACTIVE" | "COMPLETED";
  /** The Program Increment containing this interval, or null for a top-level
   *  one. The API has always returned it; intervals-workspace declared its own
   *  local copy of this type to get at it. */
  parentId: string | null;
  report: Record<string, unknown> | null;
}

export interface Comment {
  id: string;
  orgId: string;
  workItemId: string;
  authorId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  author?: OrgMember;
  /** Resolved server-side (comments GET) — author name + per-actor CRUD flags. */
  authorName?: string | null;
  authorAvatarUrl?: string | null;
  canEdit?: boolean;
  canDelete?: boolean;
}

export interface Activity {
  id: string;
  orgId: string;
  workItemId: string;
  userId: string;
  action: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
  user?: OrgMember;
}

export interface OrgMember {
  id: string;
  orgId: string;
  userId: string;
  role: string;
  user?: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    email: string;
  };
}

/** An objective another one depends on, as the board shows it. */
export interface ObjectiveDependsOn {
  id: string;
  title: string;
  projectId: string;
  status: Objective["status"];
  targetDate: string | null;
  progress: number;
  health: NonNullable<Objective["health"]>;
  overdue: boolean;
}

/** @deprecated OKRs are now managed as WorkItems with an objective/key-result work-item type. */
export interface Objective {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  description: string | null;
  ownerId: string | null;
  period: string | null;
  status: "DRAFT" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  progress: number;
  /** Target/end date for health (FR a94ff583); null = no dated signal. */
  targetDate?: string | null;
  /** Server-derived stoplight: progress vs. time toward targetDate. */
  health?: "done" | "on_track" | "at_risk" | "behind" | "no_date" | "cancelled";
  /** Past the end of its target day and neither completed nor cancelled. */
  overdue?: boolean;
  /** What this objective needs done first; only those the reader can see. */
  dependsOn?: ObjectiveDependsOn[];
  /** Manual display order within the project (drag-to-reorder). */
  sortOrder: number;
  /** Alignment: the objective this one ladders up to (null = top-level). */
  parentId: string | null;
  /** The timebox this belongs to — a PI for a PI Objective, a sprint for a
   *  sprint-level one. Null = not tied to an interval. */
  intervalId?: string | null;
  /** SAFe committed vs uncommitted. False = a stretch objective: planned for,
   *  deliberately not promised, and excluded from what the interval is
   *  accountable for. Defaults true server-side. */
  committed?: boolean;
  createdAt: string;
  updatedAt: string;
  keyResults?: KeyResult[];
  owner?: OrgMember;
  /** #52 — the work items this objective is delivered by. */
  linkedItems?: KeyResultLinkedItem[];
  linkedTotal?: number;
  linkedDone?: number;
  /** True when `progress` came from linked delivery rather than key results. */
  autoTracked?: boolean;
}

/** A ticket linked to a Key Result (as returned in the objectives payload). */
export interface KeyResultLinkedItem {
  id: string;
  ticketNumber: number;
  title: string;
  columnKey: string;
  completedAt: string | null;
}

/** @deprecated Key results are now managed as WorkItems. */
export interface KeyResult {
  id: string;
  objectiveId: string;
  title: string;
  description: string | null;
  startValue: number;
  currentValue: number;
  targetValue: number;
  unit: string;
  /** true = metric improves going down (latency/cost); progress runs start→target descending. */
  lowerIsBetter: boolean;
  status: "NOT_STARTED" | "IN_PROGRESS" | "AT_RISK" | "ON_TRACK" | "DONE";
  ownerId: string | null;
  sortOrder: number;
  /** Latest check-in snapshot (null until the first check-in). */
  confidence: number | null;
  rag: "GREEN" | "YELLOW" | "RED" | null;
  createdAt: string;
  updatedAt: string;
  owner?: OrgMember;
  /** OKR→tickets (FR a94ff583): when the KR has linked tickets it AUTO-tracks —
   *  currentValue = linkedDone. These are populated by the objectives GET. */
  autoTracked?: boolean;
  /** targetValue is linkedTotal because no target was set (lib/okr/progress). */
  targetFromLinks?: boolean;
  linkedTotal?: number;
  linkedDone?: number;
  linkedItems?: KeyResultLinkedItem[];
}

export interface CrmContact {
  id: string;
  orgId: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  title: string | null;
  stage: "LEAD" | "QUALIFIED" | "PROPOSAL" | "NEGOTIATION" | "CLOSED_WON" | "CLOSED_LOST";
  dealValue: string | null;
  ownerId: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  owner?: OrgMember;
}

export interface Note {
  id: string;
  orgId: string;
  projectId: string | null;
  authorId: string;
  title: string;
  content: string;
  visibility: "PRIVATE" | "PROJECT" | "ORG";
  createdAt: string;
  updatedAt: string;
  author?: OrgMember;
}

export interface Notification {
  id: string;
  orgId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  refType: string | null;
  refId: string | null;
  read: boolean;
  url?: string | null;
  createdAt: string;
}

export interface BuilderWidget {
  id: string;
  type: string;
  config: Record<string, unknown>;
  layout: { x: number; y: number; w: number; h: number };
}

export type CustomFieldType =
  | "TEXT"
  | "NUMBER"
  | "DATE"
  | "SELECT"
  | "MULTI_SELECT"
  | "CHECKBOX"
  | "URL"
  | "EMAIL"
  | "USER";

/** A custom field's binding to a specific work-item type. When a field has one
 *  or more bindings it only renders for items of those types; no bindings ⇒ the
 *  field shows on every item. */
export interface WorkItemTypeFieldBinding {
  id: string;
  workItemTypeId: string;
  customFieldId: string;
  required: boolean;
  sortOrder: number;
}

export interface CustomField {
  id: string;
  orgId: string;
  /** null ⇒ org-wide; otherwise scoped to a single project. */
  projectId: string | null;
  name: string;
  key: string;
  fieldType: CustomFieldType;
  options: string[];
  required: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt?: string;
  /** Populated when the defs API `include`s type bindings. */
  typeBindings?: WorkItemTypeFieldBinding[];
}

// Phase 4: Time Tracking, Finance, Sync Meetings

export interface TimeEntry {
  id: string;
  orgId: string;
  userId: string;
  projectId: string | null;
  workItemId: string | null;
  clinId: string | null;
  date: string;
  hours: number;
  rate: string | null;
  client: string | null;
  description: string;
  billableType: "BILLABLE" | "NON_BILLABLE" | "INTERNAL";
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
  approvedById: string | null;
  approvedAt: string | null;
  /** Hours to bill; null bills what was logged. See lib/time/billed-hours. */
  billedHours: number | null;
  billedById: string | null;
  billedAt: string | null;
  tags: string[];
  /** Which kind of internal time, for an entry with no project. See lib/time/internal-categories. */
  internalCategory?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Revenue {
  id: string;
  orgId: string;
  amount: string;
  currency: string;
  date: string;
  client: string | null;
  product: string | null;
  type: "RECURRING" | "ONE_TIME" | "PROJECT_BASED";
  description: string;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface Expense {
  id: string;
  orgId: string;
  amount: string;
  currency: string;
  date: string;
  category: string;
  vendor: string | null;
  description: string;
  recurring: boolean;
  clinId: string | null;
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
  approvedById: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;  projectId: string | null;
  /** Billable to the client (needs a project). */
  reimbursable?: boolean;
}

export interface SyncMeeting {
  id: string;
  orgId: string;
  title: string;
  projectId: string | null;
  sprintId: string | null;
  meetingDate: string;
  meetingType: "STANDUP" | "SPRINT_PLANNING" | "SPRINT_REVIEW" | "RETROSPECTIVE" | "OTHER";
  status: "SCHEDULED" | "IN_PROGRESS" | "MEETING_COMPLETED" | "CANCELLED";
  transcript: string | null;
  aiSummary: string | null;
  aiTickets: Record<string, unknown>[];
  notes: string;
  meetingUrl: string | null;
  videoProvider: string | null;
  meetSpaceName: string | null;
  meetConferenceName: string | null;
  artifacts: unknown;
  /** A Teams meeting (through Outlook): whose Outlook holds it; null when it isn't one. */
  teamsHostId?: string | null;
  /** Its join link, once Microsoft has given one. */
  teamsJoinUrl?: string | null;
  /** "no_join_url": Microsoft made the event but no Teams meeting. */
  teamsIssue?: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  attendees?: MeetingAttendee[];
  /** Org-defined custom meeting-type label, synthesized onto the API response
   *  from the MeetingTypeOption relation (the Prisma model carries only the FK).
   *  Present on both the list and single-meeting GET responses. */
  customTypeLabel?: string | null;
}

export interface MeetingAttendee {
  id: string;
  meetingId: string;
  userId: string;
  doneSinceLast: string;
  workingOn: string;
  blockers: string;
  notes: string;
  user?: OrgMember;
}

// Phase 5: Integrations, Webhooks, Theming

export interface Integration {
  id: string;
  orgId: string;
  provider: string;
  displayName: string;
  config: Record<string, unknown>;
  status: "ACTIVE" | "INACTIVE" | "ERROR";
  installedById: string;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A webhook as reads send it: never its signing secret, which only the
 *  response that creates it carries. */
export interface Webhook {
  id: string;
  orgId: string;
  url: string;
  events: string[];
  active: boolean;
  /** Whose access it carries: it sends events only from projects this person can read. */
  createdById?: string | null;
  createdBy?: { displayName: string } | null;
  /** Why it sends nothing at all (its creator left, say), or null. */
  pausedReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  event: string;
  payload: Record<string, unknown>;
  status: "PENDING" | "SUCCESS" | "FAILED";
  statusCode: number | null;
  responseBody: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  createdAt: string;
}

export interface UserPreferences {
  id: string;
  userId: string;
  themeId: string | null;
  themeMode: "LIGHT" | "DARK" | "HIGH_CONTRAST" | null;
  sidebarPosition: "LEFT" | "RIGHT";
  navigationStyle: "TABS" | "BREADCRUMBS" | "BOTH";
  density: "COMPACT" | "COMFORTABLE" | "SPACIOUS";
  defaultBoardId: string | null;
  methodology: string | null;
  voiceCloseWord: string | null;
  skinId: string | null;
  bgDarkUrl: string | null;
  bgLightUrl: string | null;
  createdAt: string;
  updatedAt: string;
}
