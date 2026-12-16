import { z } from "zod";
import { IsoDateTime, NullableUuid, Uuid } from "./common";
import { Priority } from "./enums.generated";

/**
 * Wire shapes of a work-item batch: a plan of many work items, drafted and
 * checked before any of them is created. Pure zod, so the route contracts can
 * import it (contracts may import only zod and lib/openapi).
 *
 * Saves are loose: every row field but `tempId` may be missing, so a half-typed
 * plan can be kept. The size limits hold on every save. What a commit needs
 * (a title, a type, a sprint for a Story) is reported by `validateBatch` as an
 * error instead, so an unfinished row is saved but never created.
 */

/** Most rows one batch may hold. Bigger plans are split into several batches. */
export const BATCH_MAX_ROWS = 250;
/** Most open drafts one person may keep in one project. */
export const BATCH_MAX_OPEN_DRAFTS = 20;
export const BATCH_TITLE_MAX = 500;
export const BATCH_DESCRIPTION_MAX = 20_000;
export const BATCH_MAX_ASSIGNEES = 10;
export const BATCH_MAX_TAGS = 20;
export const BATCH_TAG_MAX = 50;
export const BATCH_POINTS_MAX = 1000;
export const BATCH_HOURS_MAX = 10_000;
/** Largest request body a batch route reads. A full plan of 250 rows fits well inside this. */
export const BATCH_MAX_BODY_BYTES = 2 * 1024 * 1024;
/**
 * Largest stored plan Cosmo may build (its rows as JSON text). Below the body
 * limit, so the page can always save a draft Cosmo made.
 */
export const BATCH_MAX_STORED_BYTES = 1.5 * 1024 * 1024;
/** Most rows one Cosmo call may send. A bigger plan goes in chunks into one draft. */
export const DRAFT_CHUNK_MAX = 40;

/** A calendar day, as the date pickers hold it. Stored as UTC midnight. */
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31");

/**
 * A row's own key in the plan: letters, digits, "-" and "_". Never a name an
 * object has by default ("__proto__", "constructor"), since ids key maps.
 */
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TempId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Use letters, digits, - and _ only")
  .refine((v) => !RESERVED_KEYS.has(v), "That id is reserved. Use another.");

const ParentRef = z.union([
  z.object({ tempId: TempId }).strict(),
  z.object({ itemId: Uuid }).strict(),
]);

export const BatchRowDraft = z
  .object({
    /** Made by the client; unique in the batch. Rows name their parent by it. */
    tempId: TempId,
    /** Wins over `typeName` when both are given. */
    workItemTypeId: Uuid.optional(),
    /** A type by name or key, resolved on save when exactly one type matches. */
    typeName: z.string().max(100).optional(),
    /** Required (1..500) at commit; may be empty in a draft. */
    title: z.string().max(BATCH_TITLE_MAX).optional(),
    description: z.string().max(BATCH_DESCRIPTION_MAX).optional(),
    /** A row of this batch, an existing item, or none. */
    parent: ParentRef.nullable().optional(),
    teamId: NullableUuid.optional(),
    /** The first is the primary assignee. Repeats are removed on save. */
    assigneeIds: z.array(Uuid).max(BATCH_MAX_ASSIGNEES).optional(),
    tags: z.array(z.string().max(BATCH_TAG_MAX)).max(BATCH_MAX_TAGS).optional(),
    /** A sprint of the chosen PI, or the PI itself. */
    intervalId: NullableUuid.optional(),
    startDate: Day.nullable().optional(),
    dueDate: Day.nullable().optional(),
    /** Range-checked by validateBatch, so a draft keeps what was typed. */
    storyPoints: z.number().nullable().optional(),
    /** Hours; written as `originalEstimate` seconds (x 3600). */
    estimateHours: z.number().nullable().optional(),
    priority: z.enum(Priority).optional(),
  })
  .strict()
  .meta({ id: "BatchRowDraft" });

export type BatchRowDraft = z.infer<typeof BatchRowDraft>;

export const BatchRows = z.array(BatchRowDraft).max(BATCH_MAX_ROWS);

export const BatchFinding = z
  .object({
    /** The row it is about; absent for a finding about the whole batch. */
    tempId: z.string().optional(),
    field: z.string(),
    level: z.enum(["error", "warning"]),
    /** Stable, for code and tests. */
    code: z.string(),
    /** Plain words, for the person. */
    message: z.string(),
    /** The value the finding is about (a new tag's name, a type pair). */
    detail: z.string().optional(),
  })
  .meta({ id: "BatchFinding" });

export type BatchFinding = z.infer<typeof BatchFinding>;

const BatchStatus = z.enum(["DRAFT", "COMMITTED", "DISCARDED"]);
const BatchSource = z.enum(["WIZARD", "ASSISTANT"]);

export const BatchResultEntry = z.object({ id: Uuid, ticketNumber: z.number().int() });

export const WorkItemBatchSummary = z
  .object({
    id: Uuid,
    projectId: Uuid,
    source: BatchSource,
    status: BatchStatus,
    revision: z.number().int(),
    piIntervalId: NullableUuid,
    rowCount: z.number().int(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
  })
  .meta({ id: "WorkItemBatchSummary" });

/** The refs the grid needs, limited to what the caller may read. */
export const BatchRefsView = z.object({
  types: z.array(z.object({ id: Uuid, key: z.string(), name: z.string(), defaultParentTypeKey: z.string().nullable() })),
  teams: z.array(z.object({ id: Uuid, name: z.string() })),
  people: z.array(z.object({ userId: Uuid, displayName: z.string(), teamIds: z.array(Uuid) })),
  /** Empty without sprint access (`sprintAccess: false`). */
  intervals: z.array(
    z.object({
      id: Uuid,
      name: z.string(),
      kind: z.string(),
      parentId: NullableUuid,
      status: z.string(),
      startDate: IsoDateTime,
      endDate: IsoDateTime,
    }),
  ),
  sprintAccess: z.boolean(),
  /** Without project read access, `teams` and `people` are empty. */
  projectAccess: z.boolean(),
  /** Existing parents the rows name, readable by the caller. */
  parents: z.array(z.object({ id: Uuid, ticketNumber: z.number().int(), title: z.string(), workItemTypeId: Uuid })),
});

export const WorkItemBatchDetail = WorkItemBatchSummary.extend({
  rows: BatchRows,
  /** tempId -> created item, after commit. */
  result: z.record(z.string(), BatchResultEntry).nullable(),
  committedAt: IsoDateTime.nullable(),
  findings: z.array(BatchFinding),
  /** The server's hash of what a commit of this revision would write and warn about. */
  reviewHash: z.string(),
  refs: BatchRefsView,
  /**
   * Per type the rows use: the status a new item of that type starts in, or
   * null when the project has none it can start in. The key is what a commit
   * writes (and the review hash covers); the name is for display.
   */
  startingStatus: z.record(z.string(), z.object({ key: z.string(), name: z.string() }).nullable()),
}).meta({ id: "WorkItemBatchDetail" });

export const CreateWorkItemBatchBody = z
  .object({
    piIntervalId: NullableUuid.optional(),
    rows: BatchRows.optional(),
  })
  .strict();

export const SaveWorkItemBatchBody = z
  .object({
    /** The revision the page read. Another save since: 409. */
    revision: z.number().int().min(0),
    piIntervalId: NullableUuid.optional(),
    rows: BatchRows,
  })
  .strict();

export const CommitWorkItemBatchBody = z
  .object({
    /** The revision the person reviewed. */
    revision: z.number().int().min(0),
    /** The review hash the page showed with that revision. */
    reviewHash: z.string().min(1).max(128),
  })
  .strict();

export const WorkItemBatchCommitResult = z
  .object({
    batchId: Uuid,
    /** tempId -> created item. */
    result: z.record(z.string(), BatchResultEntry),
    /** True when an earlier request had already created the items: this is its result. */
    alreadyCommitted: z.boolean(),
  })
  .meta({ id: "WorkItemBatchCommitResult" });

/** Longest parent search text. */
export const BATCH_PARENT_QUERY_MAX = 100;
/** Most parent search results. */
export const BATCH_PARENT_RESULTS_MAX = 20;

export const WorkItemBatchParent = z
  .object({
    id: Uuid,
    ticketNumber: z.number().int(),
    title: z.string(),
    workItemTypeId: Uuid,
  })
  .meta({ id: "WorkItemBatchParent" });

/**
 * One line of the capacity view. `null` means unavailable (existing load the
 * caller can't read) or not set (no capacity stored). `over` is null when it
 * can't be told: no capacity, a team where not every member has capacity set,
 * load unavailable, or a project with no template (capacity there is in hours).
 */
const CapacityNumbers = {
  before: z.number().nullable(),
  added: z.number(),
  after: z.number().nullable(),
  capacity: z.number().nullable(),
  over: z.boolean().nullable(),
};

export const BatchCapacityPerson = z.object({
  /** A project member's id, or one of the two buckets. */
  userId: z.union([Uuid, z.literal("not_in_project"), z.literal("unassigned")]),
  name: z.string(),
  ...CapacityNumbers,
});

export const BatchCapacityTeam = z.object({
  teamId: z.union([Uuid, z.literal("no_team")]),
  name: z.string(),
  /** Some of this team's work also counts for another team (a person on both). */
  shared: z.boolean(),
  /** How many of the team's current members have capacity set. */
  capacitySet: z.enum(["all", "some", "none"]),
  setCount: z.number().int(),
  memberCount: z.number().int(),
  ...CapacityNumbers,
});

export const WorkItemBatchCapacity = z
  .object({
    /** The stored draft's revision these numbers are for. */
    revision: z.number().int(),
    unit: z.enum(["points", "hours"]),
    /** False: load is in points and capacity is as stored in sprint planning (hours); no over or under. */
    hasTemplate: z.boolean(),
    sprints: z.array(
      z.object({
        intervalId: Uuid,
        name: z.string(),
        total: z.object(CapacityNumbers),
        /** Absent without project read access. */
        people: z.array(BatchCapacityPerson).optional(),
        teams: z.array(BatchCapacityTeam).optional(),
      }),
    ),
    /** Rows with an estimate whose interval is the chosen PI itself. */
    notCountedOnPi: z.number().int(),
    /** Other rows with an estimate that add no load (no kept sprint, or a bad estimate). */
    notCounted: z.number().int(),
    /** Existing items could not be read: before, after and over are null. */
    loadUnavailable: z.boolean(),
    /** No project read access: no people or teams. */
    peopleUnavailable: z.boolean(),
  })
  .meta({ id: "WorkItemBatchCapacity" });
