/**
 * The ONLY writer of a work item's labels.
 *
 * Labels live in two places: `work_item_labels` (the source of truth) and
 * `work_items.tags` (a denormalised mirror the RAID board, the AI tools, ingest
 * and feedback all still read). Any code path that writes one without the other
 * puts them out of step, and the symptom — a label that filters correctly but
 * vanishes from the RAID board, or vice versa — is miserable to trace back. So
 * routes call this and never touch either directly.
 */
import { Prisma } from "@prisma/client";
import { rebuildTagMirror, setTagMirrorOfNewItems, updateWorkItems } from "@/lib/work-items/write.server";
import { PLUGIN_WRITE, type WriteMetaOrCaller } from "@/lib/work-items/events.server";
import { asOrmWriteError } from "@/lib/db/raw-write-errors";

/** Prisma client or an interactive-transaction client. */
type Db = Prisma.TransactionClient;

/**
 * Trim, drop blanks, and collapse case-variants to one entry each, keeping the
 * first spelling seen. Mirrors the migration's folding rule so a name typed
 * here resolves to the same row the backfill created.
 */
export function normalizeLabelNames(names: readonly string[]): string[] {
  const byFold = new Map<string, string>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const fold = name.toLowerCase();
    if (!byFold.has(fold)) byFold.set(fold, name);
  }
  return [...byFold.values()];
}

/**
 * Find-or-create the org's label rows for `names`, returning them in the
 * catalogue's own spelling.
 *
 * Raw SQL because uniqueness is a FUNCTIONAL index on `(org_id, lower(name))` —
 * Prisma has no way to express that, so `upsert` cannot target it and a
 * find-then-create would race two concurrent requests into a duplicate-key
 * error. `ON CONFLICT` makes the insert idempotent instead.
 *
 * Within one call, new rows go in the database's lower(name) order: two
 * transactions that each add the same new labels in one call then wait on
 * each other instead of each holding one and deadlocking (USMCPO-99). A
 * transaction that calls this more than once can still deadlock; that comes
 * back as P2034 (see below). The ORDER BY is on the
 * database's lower(), which is the unique key (JavaScript lower-cases a few
 * letters differently); `ord` keeps the first spelling given when two names
 * are one to Postgres but two to JavaScript. Through asOrmWriteError, so a
 * deadlock is P2034 (retried by a batch commit, a 409 elsewhere) and a foreign
 * key P2003, as the ORM gives (USMCPO-99).
 */
export async function resolveLabels(
  db: Db,
  orgId: string,
  names: readonly string[],
): Promise<{ id: string; name: string }[]> {
  const clean = normalizeLabelNames(names);
  if (clean.length === 0) return [];

  await asOrmWriteError(
    "Label",
    db.$executeRaw`
      INSERT INTO labels (org_id, name)
      SELECT ${orgId}::uuid, n
      FROM unnest(${clean}::text[]) WITH ORDINALITY AS t(n, ord)
      ORDER BY lower(n), ord
      ON CONFLICT (org_id, lower(name)) DO NOTHING
    `,
  );

  const folds = clean.map((n) => n.toLowerCase());
  return db.$queryRaw<{ id: string; name: string }[]>`
    SELECT id, name FROM labels
    WHERE org_id = ${orgId}::uuid AND lower(name) = ANY(${folds}::text[])
  `;
}

/**
 * Set the SAME label set on many items at once.
 *
 * The per-item helper would be N round-trips inside a bulk edit that can span
 * 500 items a batch; this is three statements regardless of count. Semantics
 * match setWorkItemLabels — the set is replaced, not merged.
 */
export async function setLabelsForMany(
  db: Db,
  orgId: string,
  workItemIds: readonly string[],
  names: readonly string[],
  meta: WriteMetaOrCaller = PLUGIN_WRITE,
): Promise<void> {
  if (workItemIds.length === 0) return;
  const ids = [...workItemIds];
  const labels = await resolveLabels(db, orgId, names);
  const labelIds = labels.map((l) => l.id);

  if (labelIds.length === 0) {
    await db.workItemLabel.deleteMany({ where: { workItemId: { in: ids } } });
  } else {
    await db.workItemLabel.deleteMany({
      where: { workItemId: { in: ids }, labelId: { notIn: labelIds } },
    });
    // Cross-join the two id lists in the database rather than materialising
    // items × labels rows in JS.
    await asOrmWriteError(
      "WorkItemLabel",
      db.$executeRaw`
        INSERT INTO work_item_labels (org_id, work_item_id, label_id)
        SELECT ${orgId}::uuid, i, l
        FROM unnest(${ids}::uuid[]) AS i
        CROSS JOIN unnest(${labelIds}::uuid[]) AS l
        ON CONFLICT (work_item_id, label_id) DO NOTHING
      `,
    );
  }

  await recomputeTagMirror(db, ids, meta);
}

/**
 * Give each of many NEW items its own label set, in a fixed number of
 * statements whatever the count: one catalogue resolve, one join-row insert,
 * one mirror update (setTagMirrorOfNewItems, which records each tagged item's
 * tags event, as the per-item helpers do, and refuses an item that already
 * has tags). For items just created, which have no labels yet, so it only
 * adds. A batch commit creates up to 250 items with up to 250 different tag
 * sets inside the project's ticket lock, where a write per set was half the
 * time the lock was held.
 */
export async function addLabelsToNewItems(
  db: Db,
  orgId: string,
  assignments: readonly { workItemId: string; names: readonly string[] }[],
  meta: WriteMetaOrCaller,
): Promise<void> {
  const tagged = assignments.filter((a) => normalizeLabelNames(a.names).length > 0);
  if (tagged.length === 0) return;
  // Creates the labels that don't exist yet (unique on the database's lower(name)).
  await resolveLabels(db, orgId, tagged.flatMap((a) => a.names));
  const items: string[] = [];
  const names: string[] = [];
  for (const a of tagged) {
    for (const name of normalizeLabelNames(a.names)) {
      items.push(a.workItemId);
      names.push(name);
    }
  }
  // Matched in the database, with its own lower(): JavaScript's toLowerCase
  // and Postgres' lower() disagree on some letters ("ΟΔΟΣ", "İstanbul"), and a
  // name matched in JavaScript could find no label and insert none. A name no
  // label matches is left off, as setWorkItemLabels does; nothing is ever
  // inserted without a label.
  await asOrmWriteError(
    "WorkItemLabel",
    db.$executeRaw`
      INSERT INTO work_item_labels (org_id, work_item_id, label_id)
      SELECT DISTINCT ${orgId}::uuid, t.i, l.id
      FROM unnest(${items}::uuid[], ${names}::text[]) AS t(i, n)
      JOIN labels l ON l.org_id = ${orgId}::uuid AND lower(l.name) = lower(t.n)
      ON CONFLICT (work_item_id, label_id) DO NOTHING
    `,
  );
  await setTagMirrorOfNewItems(db, tagged.map((a) => a.workItemId), meta);
}

/**
 * Rebuild the `tags` mirror for the given items from their join rows.
 *
 * Needed by the org-wide operations, where the label changes but the
 * assignments don't: renaming a label has to rewrite the array on every item
 * carrying it, and deleting one has to drop it from all of them. Cascade
 * removes the join rows but knows nothing about the mirror — so without this a
 * deleted label lingers forever on the RAID board.
 */
export async function recomputeTagMirror(
  db: Db,
  workItemIds: readonly string[],
  meta: WriteMetaOrCaller = PLUGIN_WRITE,
): Promise<void> {
  await rebuildTagMirror(db, workItemIds, meta);
}

/**
 * Replace a work item's labels with exactly `names`.
 *
 * The mirror is written from the resolved CATALOGUE spellings, not the caller's
 * input — so tagging an item "security" when the org's label is "Security"
 * stores "Security", and the tag array cannot drift into case-variants that the
 * migration just spent effort collapsing.
 */
export async function setWorkItemLabels(
  db: Db,
  orgId: string,
  workItemId: string,
  names: readonly string[],
  meta: WriteMetaOrCaller = PLUGIN_WRITE,
): Promise<{ id: string; name: string }[]> {
  const labels = await resolveLabels(db, orgId, names);
  const keep = labels.map((l) => l.id);

  // `notIn: []` is not a reliable "match everything" in SQL, so the clear-all
  // case is spelled out rather than left to an empty IN-list.
  if (keep.length === 0) {
    await db.workItemLabel.deleteMany({ where: { workItemId } });
  } else {
    await db.workItemLabel.deleteMany({
      where: { workItemId, labelId: { notIn: keep } },
    });
  }

  if (keep.length > 0) {
    await db.workItemLabel.createMany({
      data: keep.map((labelId) => ({ orgId, workItemId, labelId })),
      skipDuplicates: true,
    });
  }

  await updateWorkItems(db, [workItemId], { tags: labels.map((l) => l.name) }, meta);

  return labels;
}
