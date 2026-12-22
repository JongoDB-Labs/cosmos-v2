/**
 * The only module that writes `work_items` rows.
 *
 * Every create and update of a work item, from any route, executor, import or
 * background job, goes through one of the functions below, and
 * `single-writer.arch.test.ts` fails the build on a `workItem.create/update…`
 * (or raw `UPDATE work_items`) anywhere else in `src/`. Seven write paths used to
 * each carry their own copy of what a status change does, and they disagreed:
 * bulk moves stamped no dates, the assistant decided "done" from the column's
 * spelling. One door is what lets a rule be enforced once.
 *
 * Status is special. A status change has consequences (dates, cancel fields,
 * history), and those live in `applyWorkItemChange`. So `updateWorkItems`
 * refuses the status fields outright; only the change service, and an import
 * restoring another system's recorded state, may write them, through
 * `updateWorkItemsUnchecked`, which the architecture test restricts to those
 * two callers.
 *
 * Every primitive also records the change in the domain-event outbox
 * (`events.server.ts`), in the same transaction as the write, so automations
 * and webhooks see every committed change and none that rolled back. Each one
 * takes a `WriteMeta` (who, through what) for that; the change service passes
 * `RECORDED_BY_CALLER` instead and records richer events itself. `meta` is
 * optional for the composed plugins' sake only (see PLUGIN_WRITE).
 */
import { randomUUID } from "node:crypto";
import { Prisma, type Priority, type PrismaClient } from "@prisma/client";
import {
  PLUGIN_WRITE,
  RECORDED_BY_CALLER,
  eventValue,
  inTransaction,
  recordEvents,
  recordEventsInOneStatement,
  type DomainEventInput,
  type WriteMeta,
  type WriteMetaOrCaller,
} from "@/lib/work-items/events.server";
import { foreignRef, refMessage, type Refs } from "@/lib/rbac/foreign-refs";
import { ProblemError } from "@/lib/openapi/problem";
import { asOrmWriteError } from "@/lib/db/raw-write-errors";

/** The root client or an interactive-transaction client. */
export type WorkItemDb = Prisma.TransactionClient | PrismaClient;

/**
 * Fields that only a status change may write: the status itself and everything
 * derived from moving between statuses.
 */
export const STATUS_FIELDS = [
  "columnKey",
  "columnEnteredAt",
  "actualStart",
  "completedAt",
  "cancelReason",
  "cancelNote",
  "mergedIntoId",
] as const;

export class StatusFieldWriteError extends Error {
  constructor(fields: string[]) {
    super(`Status fields (${fields.join(", ")}) change only through applyWorkItemChange.`);
    this.name = "StatusFieldWriteError";
  }
}

// The type a plain `workItem.create(args)` returns: a PrismaPromise, which a
// caller can put in an array `$transaction([...])`.
declare const workItemDelegate: PrismaClient["workItem"];
type PlainCreate<T extends Prisma.WorkItemCreateArgs> = ReturnType<typeof workItemDelegate.create<T>>;

/**
 * Create one work item row, and its `work_item.created` event.
 *
 * Without `meta` (a composed plugin's call, written before the outbox) this is
 * exactly the plain create it always was, PrismaPromise and all, so a plugin
 * that batches it in an array `$transaction([...])` keeps working; such a write
 * records no event until it passes meta. Every call in this repository passes
 * it (write-meta.arch.test.ts).
 */
export function createWorkItemRow<T extends Prisma.WorkItemCreateArgs>(
  db: WorkItemDb,
  args: Prisma.SelectSubset<T, Prisma.WorkItemCreateArgs>,
): PlainCreate<T>;
export function createWorkItemRow<T extends Prisma.WorkItemCreateArgs>(
  db: WorkItemDb,
  args: Prisma.SelectSubset<T, Prisma.WorkItemCreateArgs>,
  meta: WriteMeta | undefined,
): Promise<Awaited<PlainCreate<T>>>;
export function createWorkItemRow<T extends Prisma.WorkItemCreateArgs>(
  db: WorkItemDb,
  args: Prisma.SelectSubset<T, Prisma.WorkItemCreateArgs>,
  meta?: WriteMeta,
): PlainCreate<T> | Promise<Awaited<PlainCreate<T>>> {
  if (meta === undefined) return db.workItem.create<T>(args);
  // The id is chosen here so the event can name the row whatever `select` the
  // caller asked for; the rest of the event is read back from the row, so a
  // `project: { connect }` form works like a plain projectId.
  const data = args.data as { id?: string };
  const id = data.id ?? randomUUID();
  const write = inTransaction(db, async (tx) => {
    const row = await tx.workItem.create<T>({ ...args, data: { ...args.data, id } } as Prisma.SelectSubset<T, Prisma.WorkItemCreateArgs>);
    const created = await tx.workItem.findUniqueOrThrow({
      where: { id },
      select: {
        orgId: true, projectId: true, ticketNumber: true, columnKey: true, workItemTypeId: true, parentId: true,
        intervalId: true, teamId: true,
      },
    });
    // The rows the new item points at must be its own project's (its type: its
    // org's or built in), whichever caller built `data`. Checked on the row as
    // written, so the `connect` form is held to it too, and a refusal rolls
    // the create back. Callers that take these ids from a request also check
    // them first, for a friendlier answer; this is the backstop.
    const scope = { orgId: created.orgId, projectId: created.projectId };
    const foreign = await foreignRef(tx, scope, {
      workItem: created.parentId,
      interval: created.intervalId,
      team: created.teamId,
      workItemType: created.workItemTypeId,
    });
    if (foreign) throw new ProblemError(400, "invalid_request", refMessage(foreign, scope));
    await recordEvents(tx, meta, [
      {
        orgId: created.orgId,
        projectId: created.projectId,
        type: "work_item.created",
        subjectId: id,
        payload: {
          ticketNumber: created.ticketNumber,
          columnKey: created.columnKey,
          workItemTypeId: created.workItemTypeId,
          parentId: created.parentId,
        },
      },
    ]);
    return row;
  });
  return write as unknown as Promise<Awaited<PlainCreate<T>>>;
}

/**
 * A row for `createWorkItemRows`: exactly the columns that writer writes.
 * `description`, `priority` and `sortOrder` have database defaults, so they
 * are required here (a missing one must not become NULL). Any other column
 * (archive, custom fields, import fields…) is left to the database.
 */
export interface NewWorkItemRow {
  id?: string;
  orgId: string;
  projectId: string;
  workItemTypeId: string;
  title: string;
  description: string;
  columnKey: string;
  priority: Priority;
  assigneeId?: string | null;
  parentId?: string | null;
  intervalId?: string | null;
  teamId?: string | null;
  storyPoints?: number | null;
  originalEstimate?: number | null;
  startDate?: Date | null;
  dueDate?: Date | null;
  columnEnteredAt?: Date | null;
  ticketNumber: number;
  sortOrder: number;
  createdById: string;
}

/** The keys of NewWorkItemRow, checked against the type both ways by `satisfies`. */
const NEW_WORK_ITEM_KEY_SET = {
  id: true, orgId: true, projectId: true, workItemTypeId: true, title: true, description: true, columnKey: true,
  priority: true, assigneeId: true, parentId: true, intervalId: true, teamId: true, storyPoints: true,
  originalEstimate: true, startDate: true, dueDate: true, columnEnteredAt: true, ticketNumber: true, sortOrder: true,
  createdById: true,
} as const satisfies Record<keyof NewWorkItemRow, true>;
export const NEW_WORK_ITEM_KEYS = Object.keys(NEW_WORK_ITEM_KEY_SET) as readonly (keyof NewWorkItemRow)[];

/** A date as the ISO text a raw statement takes (never a Date: see createWorkItemRows). */
const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * Create many work item rows of one project in one SQL statement, and their
 * `work_item.created` events in one more: the many-row form of
 * createWorkItemRow, for a batch commit that creates up to 250 items while it
 * holds the project's ticket lock. One statement with the values as arrays
 * (not Prisma building a multi-row insert in Node, then reading the rows
 * back) keeps that lock short (USMCPO-86).
 *
 * Same rules as the one-row form: each row's id is chosen here unless given,
 * and the rows the new items point at must be their own project's (one check
 * per kind, for all rows), or the whole write rolls back. A row may name
 * another row of the same call as its parent: the foreign keys are checked at
 * the end of the statement. Assignee rows are the caller's to write.
 *
 * A row may carry only NewWorkItemRow's fields; any other key, even one set to
 * undefined, is refused, so no field is dropped without a word. The column
 * list is held by raw-insert-columns.db.test.ts: a field added here goes in
 * the INSERT below and in that test. Times are ISO strings read AT TIME ZONE
 * 'UTC' (a Date would be read in the session's time zone); `created_at` and
 * `updated_at` are this call's moment, as Prisma sent them.
 */
export async function createWorkItemRows(
  db: WorkItemDb,
  data: readonly NewWorkItemRow[],
  meta: WriteMeta,
): Promise<string[]> {
  if (data.length === 0) return [];
  for (const d of data) {
    const other = Object.keys(d).filter((k) => !Object.hasOwn(NEW_WORK_ITEM_KEY_SET, k));
    if (other.length > 0) throw new Error(`createWorkItemRows: it does not write ${other.join(", ")}`);
  }
  const rows = data.map((d) => ({ ...d, id: d.id ?? randomUUID() }));
  const scope = { orgId: rows[0].orgId, projectId: rows[0].projectId };
  if (rows.some((r) => r.orgId !== scope.orgId || r.projectId !== scope.projectId)) {
    throw new Error("createWorkItemRows: every row must be in the same org and project");
  }
  const ids = rows.map((r) => r.id);
  // One array per column but the two the scope check made equal on every row.
  const col: Record<Exclude<keyof NewWorkItemRow, "orgId" | "projectId">, unknown[]> = {
    id: ids,
    title: rows.map((r) => r.title),
    description: rows.map((r) => r.description),
    columnKey: rows.map((r) => r.columnKey),
    assigneeId: rows.map((r) => r.assigneeId ?? null),
    priority: rows.map((r) => r.priority),
    parentId: rows.map((r) => r.parentId ?? null),
    ticketNumber: rows.map((r) => r.ticketNumber),
    storyPoints: rows.map((r) => r.storyPoints ?? null),
    originalEstimate: rows.map((r) => r.originalEstimate ?? null),
    sortOrder: rows.map((r) => r.sortOrder),
    startDate: rows.map((r) => isoOrNull(r.startDate)),
    dueDate: rows.map((r) => isoOrNull(r.dueDate)),
    columnEnteredAt: rows.map((r) => isoOrNull(r.columnEnteredAt)),
    intervalId: rows.map((r) => r.intervalId ?? null),
    teamId: rows.map((r) => r.teamId ?? null),
    workItemTypeId: rows.map((r) => r.workItemTypeId),
    createdById: rows.map((r) => r.createdById),
  };
  return inTransaction(db, async (tx) => {
    const at = new Date().toISOString();
    const created = await asOrmWriteError(
      "WorkItem",
      tx.$queryRaw<
        { id: string; ticketNumber: number; columnKey: string; workItemTypeId: string; parentId: string | null; intervalId: string | null; teamId: string | null }[]
      >`
        INSERT INTO work_items (id, org_id, project_id, title, description, column_key, assignee_id, priority,
          parent_id, ticket_number, story_points, original_estimate, sort_order, start_date, due_date,
          column_entered_at, interval_id, team_id, work_item_type_id, created_by_id, tags, created_at, updated_at)
        SELECT r.id, ${scope.orgId}::uuid, ${scope.projectId}::uuid, r.title, r.description, r.column_key, r.assignee_id,
               r.priority::"Priority", r.parent_id, r.ticket_number, r.story_points, r.original_estimate, r.sort_order,
               r.start_date AT TIME ZONE 'UTC', r.due_date AT TIME ZONE 'UTC', r.column_entered_at AT TIME ZONE 'UTC',
               r.interval_id, r.team_id, r.work_item_type_id, r.created_by_id, ARRAY[]::text[],
               ${at}::timestamptz AT TIME ZONE 'UTC', ${at}::timestamptz AT TIME ZONE 'UTC'
        FROM unnest(${col.id}::uuid[], ${col.title}::text[], ${col.description}::text[], ${col.columnKey}::text[],
                    ${col.assigneeId}::uuid[], ${col.priority}::text[], ${col.parentId}::uuid[], ${col.ticketNumber}::int[],
                    ${col.storyPoints}::int[], ${col.originalEstimate}::int[], ${col.sortOrder}::int[],
                    ${col.startDate}::timestamptz[], ${col.dueDate}::timestamptz[], ${col.columnEnteredAt}::timestamptz[],
                    ${col.intervalId}::uuid[], ${col.teamId}::uuid[], ${col.workItemTypeId}::uuid[], ${col.createdById}::uuid[])
             WITH ORDINALITY AS r(id, title, description, column_key, assignee_id, priority, parent_id, ticket_number,
                                  story_points, original_estimate, sort_order, start_date, due_date, column_entered_at,
                                  interval_id, team_id, work_item_type_id, created_by_id, ord)
        ORDER BY r.ord
        RETURNING id, ticket_number AS "ticketNumber", column_key AS "columnKey", work_item_type_id AS "workItemTypeId",
                  parent_id AS "parentId", interval_id AS "intervalId", team_id AS "teamId"
      `,
    );
    const foreign = await foreignRef(tx, scope, {
      workItem: created.map((c) => c.parentId),
      interval: created.map((c) => c.intervalId),
      team: created.map((c) => c.teamId),
      workItemType: created.map((c) => c.workItemTypeId),
    });
    if (foreign) throw new ProblemError(400, "invalid_request", refMessage(foreign, scope));
    // Built from the input ids, so the events follow input order whatever order RETURNING gives.
    const byId = new Map(created.map((c) => [c.id, c]));
    await recordEventsInOneStatement(
      tx,
      meta,
      ids.map((id) => {
        const c = byId.get(id)!;
        return {
          orgId: scope.orgId,
          projectId: scope.projectId,
          type: "work_item.created",
          subjectId: id,
          payload: { ticketNumber: c.ticketNumber, columnKey: c.columnKey, workItemTypeId: c.workItemTypeId, parentId: c.parentId },
        };
      }),
    );
    return ids;
  });
}

type ItemSnapshot = { id: string; orgId: string; projectId: string } & Record<string, unknown>;

/**
 * The events for rows read before and after a write: one per item where a
 * field changed, `work_item.transitioned` when its status did. A payload holds
 * each changed field's before and after (free text only named, see eventValue).
 */
export function changeEvents(
  before: readonly ItemSnapshot[],
  after: readonly ItemSnapshot[],
  fields: readonly string[],
): DomainEventInput[] {
  const afterById = new Map(after.map((r) => [r.id, r]));
  return before.flatMap((b): DomainEventInput[] => {
    const a = afterById.get(b.id);
    if (!a) return [];
    const changes: Record<string, { from: Prisma.InputJsonValue | null; to: Prisma.InputJsonValue | null }> = {};
    for (const f of fields) {
      if (JSON.stringify(b[f] ?? null) === JSON.stringify(a[f] ?? null)) continue;
      changes[f] = { from: eventValue(f, b[f]), to: eventValue(f, a[f]) };
    }
    if (Object.keys(changes).length === 0) return [];
    const moved = "columnKey" in changes;
    return [
      {
        orgId: b.orgId,
        projectId: b.projectId,
        type: moved ? "work_item.transitioned" : "work_item.updated",
        subjectId: b.id,
        payload: moved
          ? { from: b.columnKey as string, to: a.columnKey as string, changes }
          : { changes },
      },
    ];
  });
}

/** Read the given fields of the given items, with what an event needs to name them. */
export function snapshotItems(
  tx: Prisma.TransactionClient,
  ids: readonly string[],
  fields: readonly string[],
): Promise<ItemSnapshot[]> {
  const select: Record<string, true> = { id: true, orgId: true, projectId: true };
  for (const f of fields) select[f] = true;
  return tx.workItem.findMany({ where: { id: { in: [...ids] } }, select }) as unknown as Promise<ItemSnapshot[]>;
}

/**
 * Write non-status fields on the given items: the same data on each. Returns
 * how many rows matched.
 *
 * Throws `StatusFieldWriteError` if `data` names a status field: a status
 * change goes through `applyWorkItemChange`, which owns its consequences. And
 * a 400 `ProblemError`, writing nothing, if it points at a row outside an
 * item's org or project (`assertUpdateRefs`).
 */
export async function updateWorkItems(
  db: WorkItemDb,
  ids: readonly string[],
  data: Prisma.WorkItemUncheckedUpdateManyInput,
  meta: WriteMetaOrCaller = PLUGIN_WRITE,
): Promise<number> {
  const statusFields = STATUS_FIELDS.filter((f) => f in data);
  if (statusFields.length > 0) throw new StatusFieldWriteError(statusFields);
  return updateWorkItemsUnchecked(db, ids, data, meta);
}

/** An id an update writes: the value itself, or the `{ set }` form of it. */
function writtenId(value: unknown): string | null {
  if (typeof value === "string") return value;
  const set = value && typeof value === "object" ? (value as { set?: unknown }).set : undefined;
  return typeof set === "string" ? set : null;
}

/** The rows an update points at, by the rule each is held to; null when it names none. */
function updateRefs(data: Prisma.WorkItemUncheckedUpdateManyInput): Refs | null {
  const refs: Refs = {
    workItem: [writtenId(data.parentId), writtenId(data.mergedIntoId)],
    interval: writtenId(data.intervalId),
    team: writtenId(data.teamId),
    workItemType: writtenId(data.workItemTypeId),
    // Not `member`: a split carries an assignment forward, and the org keeps a
    // removed member's assignments. Requests that name a person are held to
    // current members by their own check (assertAssigneesInOrg), and a merge
    // or a copy by assigneesToCarry.
    memberOrFormer: [writtenId(data.assigneeId), writtenId(data.createdById)],
    project: writtenId(data.projectId),
  };
  const names = Object.values(refs).some((v) => (Array.isArray(v) ? v.some(Boolean) : !!v));
  return names ? refs : null;
}

/**
 * The backstop for an update, as `createWorkItemRow` has one for a create:
 * every row the data points at must be in each item's own org, and a project's
 * row (parent, sprint, team) in the item's project, or the one the data moves
 * it to. Callers that take these ids from a request check them first, for a
 * friendlier answer; this holds whichever caller built `data`.
 *
 * Cost: nothing when the data names no row. Otherwise one query for the
 * projects the items are in, then one count per kind named, per project:
 * never a query per item, however many the update covers.
 */
async function assertUpdateRefs(
  db: WorkItemDb,
  ids: readonly string[],
  data: Prisma.WorkItemUncheckedUpdateManyInput,
): Promise<void> {
  const refs = updateRefs(data);
  if (!refs) return;
  const movedTo = writtenId(data.projectId);
  const scopes = await db.workItem.findMany({
    where: { id: { in: [...ids] } },
    select: { orgId: true, projectId: true },
    distinct: ["orgId", "projectId"],
  });
  for (const row of scopes) {
    const scope = { orgId: row.orgId, projectId: movedTo ?? row.projectId };
    const foreign = await foreignRef(db, scope, refs);
    if (foreign) throw new ProblemError(400, "invalid_request", refMessage(foreign, scope));
  }
}

/**
 * `updateWorkItems` without the status-field check. Callers are limited by the
 * architecture test to the change service and the import engine.
 */
export async function updateWorkItemsUnchecked(
  db: WorkItemDb,
  ids: readonly string[],
  data: Prisma.WorkItemUncheckedUpdateManyInput,
  meta: WriteMetaOrCaller = PLUGIN_WRITE,
): Promise<number> {
  if (ids.length === 0) return 0;
  const write = async (tx: WorkItemDb) => {
    await assertUpdateRefs(tx, ids, data);
    return (await tx.workItem.updateMany({ where: { id: { in: [...ids] } }, data })).count;
  };
  if (meta === RECORDED_BY_CALLER) return write(db);
  const fields = Object.keys(data).filter((k) => data[k as keyof typeof data] !== undefined);
  return inTransaction(db, async (tx) => {
    const before = await snapshotItems(tx, ids, fields);
    const count = await write(tx);
    await recordEvents(tx, meta, changeEvents(before, await snapshotItems(tx, ids, fields), fields));
    return count;
  });
}

/**
 * The `tags` mirror of the item `w`, from its join rows, in name order. Shared
 * by rebuildTagMirror and setTagMirrorOfNewItems so the two cannot drift.
 */
const TAG_MIRROR_FROM_JOIN_ROWS = Prisma.sql`COALESCE((
      SELECT array_agg(l.name ORDER BY l.name)
      FROM work_item_labels wl
      JOIN labels l ON l.id = wl.label_id
      WHERE wl.work_item_id = w.id
    ), ARRAY[]::text[])`;

/**
 * Rebuild the `tags` mirror for the given items from their join rows. See
 * `recomputeTagMirror` in `labels.ts`, which owns when this runs.
 */
export async function rebuildTagMirror(
  db: WorkItemDb,
  workItemIds: readonly string[],
  meta: WriteMetaOrCaller = PLUGIN_WRITE,
): Promise<void> {
  if (workItemIds.length === 0) return;
  // The COALESCE is for the column's sake, not the caller's: array_agg over
  // zero rows yields NULL, and `tags` is nullable, so an item losing its last
  // label would be stored as NULL among rows that all hold '{}'. Prisma reads
  // either back as [], so this is invisible from the app — it matters to the
  // raw-SQL readers, where `= ANY(NULL)` is NULL rather than false.
  const write = (tx: WorkItemDb) => tx.$executeRaw`
    UPDATE work_items w
    SET tags = ${TAG_MIRROR_FROM_JOIN_ROWS}
    WHERE w.id = ANY(${[...workItemIds]}::uuid[])
  `;
  if (meta === RECORDED_BY_CALLER) {
    await write(db);
    return;
  }
  await inTransaction(db, async (tx) => {
    const before = await snapshotItems(tx, workItemIds, ["tags"]);
    await write(tx);
    await recordEvents(tx, meta, changeEvents(before, await snapshotItems(tx, workItemIds, ["tags"]), ["tags"]));
  });
}

/**
 * Set the `tags` mirror of items JUST CREATED, which have no tags yet, from
 * their join rows, and record a tags event for each item that got some: what
 * rebuildTagMirror does, without reading every item before and after (a new
 * item's "before" is always no tags). For a batch commit, under the ticket
 * lock (USMCPO-86).
 *
 * Refuses (throws, writing nothing) when any item given already has tags: the
 * no-tags-before assumption is checked, not hoped. The update and its events
 * run in one transaction, so a refusal rolls the update back. Events follow
 * the order of `workItemIds`. Like rebuildTagMirror, `updated_at` is left as
 * it is. `meta` has no default: every caller says who wrote.
 */
export async function setTagMirrorOfNewItems(
  db: WorkItemDb,
  workItemIds: readonly string[],
  meta: WriteMetaOrCaller,
): Promise<void> {
  const ids = [...new Set(workItemIds)];
  if (ids.length === 0) return;
  await inTransaction(db, async (tx) => {
    const set = await tx.$queryRaw<{ id: string; orgId: string; projectId: string; gotTags: boolean }[]>`
      UPDATE work_items w
      SET tags = ${TAG_MIRROR_FROM_JOIN_ROWS}
      WHERE w.id = ANY(${ids}::uuid[]) AND w.tags = ARRAY[]::text[]
      RETURNING w.id, w.org_id AS "orgId", w.project_id AS "projectId", cardinality(w.tags) > 0 AS "gotTags"
    `;
    if (set.length !== ids.length) throw new Error("setTagMirrorOfNewItems: only for items just created, with no tags yet");
    if (meta === RECORDED_BY_CALLER) return;
    const byId = new Map(set.map((r) => [r.id, r]));
    // The payload changeEvents gives a tags change: tags are named, never valued (VALUE_FIELDS).
    await recordEventsInOneStatement(
      tx,
      meta,
      ids.flatMap((id): DomainEventInput[] => {
        const r = byId.get(id)!;
        return r.gotTags
          ? [{ orgId: r.orgId, projectId: r.projectId, type: "work_item.updated", subjectId: id, payload: { changes: { tags: { from: null, to: null } } } }]
          : [];
      }),
    );
  });
}
