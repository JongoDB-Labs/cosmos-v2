import { prisma } from "@/lib/db/client";
import { findMovedKeys } from "@/lib/projects/moved.server";
import { movedNumber, sameProjectId } from "@/lib/projects/moved";
import { allocateTicketNumber } from "@/lib/work-items/allocate";
import { createWorkItemRow, updateWorkItems, updateWorkItemsUnchecked } from "@/lib/work-items/write.server";
import { IntervalKind, SprintStatus } from "@prisma/client";
import {
  IGNORE,
  parseDurationSeconds,
  type ImportRequest,
  type ImportReport,
  type ImportRowError,
  type PriorityValue,
  type TargetFieldId,
} from "./work-item-fields";
import { escapeLike } from "@/lib/query/like";

interface EngineCtx {
  orgId: string;
  projectId: string;
  userId: string;
}

/**
 * Valid targets for this org/project, loaded once and used to CLAMP every
 * client-supplied id — the wizard only offers legal options, but the API must
 * not trust the request (tenant isolation): an assignee must be an org member,
 * a type must belong to the org or be a built-in, a column must exist on the
 * project's boards.
 */
interface ValidSets {
  memberUserIds: Set<string>;
  /** Lowercased member email AND display name → userId, for server-side
   *  resolution of the multi-assignee column. */
  memberByToken: Map<string, string>;
  typeIds: Set<string>;
  columnKeys: Set<string>;
  /** Lowercased interval name, its bare number ("3"), and "sprint 3" → interval id,
   *  for the Sprint/Interval column. */
  intervalByToken: Map<string, string>;
  /**
   * Provenance + idempotency source, scoped PER PROJECT. The DB unique is
   * org-scoped (orgId, externalSource, externalId); encoding the projectId here
   * makes re-import idempotent per project and prevents a project-B re-import
   * from colliding with — or mutating — a project-A row, without a schema migration.
   */
  source: string;
}

async function loadValidSets(ctx: EngineCtx): Promise<ValidSets> {
  const [members, types, statuses, intervals] = await Promise.all([
    prisma.orgMember.findMany({
      where: { orgId: ctx.orgId },
      select: {
        userId: true,
        user: { select: { email: true, displayName: true } },
      },
    }),
    prisma.workItemType.findMany({
      where: { OR: [{ orgId: ctx.orgId }, { orgId: null, isBuiltIn: true }] },
      select: { id: true },
    }),
    // The statuses an item may be put in: the project's live ones (a ceremony
    // board's prompts are columns, not statuses, and an archived status is
    // hidden from people, so an import should not fill it either).
    prisma.workflowStatus.findMany({
      where: { projectId: ctx.projectId, archivedAt: null },
      select: { key: true },
    }),
    prisma.interval.findMany({
      where: { projectId: ctx.projectId },
      select: { id: true, name: true, number: true },
    }),
  ]);
  const columnKeys = new Set(statuses.map((st) => st.key));

  const memberByToken = new Map<string, string>();
  for (const m of members) {
    const email = m.user?.email?.trim().toLowerCase();
    const name = m.user?.displayName?.trim().toLowerCase();
    if (email && !memberByToken.has(email)) memberByToken.set(email, m.userId);
    if (name && !memberByToken.has(name)) memberByToken.set(name, m.userId);
  }

  const intervalByToken = new Map<string, string>();
  for (const c of intervals) {
    const name = c.name.trim().toLowerCase();
    if (name && !intervalByToken.has(name)) intervalByToken.set(name, c.id);
    const num = String(c.number);
    if (!intervalByToken.has(num)) intervalByToken.set(num, c.id);
    const sprintN = `sprint ${c.number}`;
    if (!intervalByToken.has(sprintN)) intervalByToken.set(sprintN, c.id);
  }

  return {
    memberUserIds: new Set(members.map((m) => m.userId)),
    memberByToken,
    typeIds: new Set(types.map((t) => t.id)),
    columnKeys,
    intervalByToken,
    source: `import:${ctx.projectId}`,
  };
}

interface NormalizedRow {
  rowNum: number;
  title: string;
  description: string;
  workItemTypeId: string | null;
  columnKey: string;
  sourceStatus: string | null;
  priority: PriorityValue;
  assigneeId: string | null;
  /** Resolved multi-assignee set (null when the column wasn't mapped — a
   *  re-import without the column must never clobber an existing set). */
  assigneeIds: string[] | null;
  intervalId: string | null;
  /** Raw Sprint/Interval value that matched no existing interval — auto-created at
   *  commit (FR 1fe31122). null when the interval already resolved or none given. */
  intervalToken: string | null;
  tags: string[];
  storyPoints: number | null;
  dueDate: Date | null;
  startDate: Date | null;
  completedAt: Date | null;
  externalKey: string | null;
  externalId: string | null;
  parentKey: string | null;
  originalEstimate: number | null;
  remainingEstimate: number | null;
  timeSpent: number | null;
  resolution: string | null;
  customFields: Record<string, string>;
  sourceRecord: Record<string, string>;
  error: string | null;
  /** Non-blocking issues (dropped assignee tokens, unmatched sprint). */
  warnings: string[];
}

/** Strict integer parse — rejects hex/exponent/blank (Number() is too lenient). */
function num(raw: string): number | null {
  const v = raw.trim().replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(v)) return null;
  return Math.round(Number(v));
}

function date(raw: string): Date | null {
  const v = raw.trim();
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function splitTags(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function buildIndex(mapping: Record<string, string>): {
  first: Partial<Record<TargetFieldId, string>>;
  customHeaders: string[];
} {
  const first: Partial<Record<TargetFieldId, string>> = {};
  const customHeaders: string[] = [];
  for (const [header, target] of Object.entries(mapping)) {
    if (!target || target === IGNORE) continue;
    if (target === "custom") {
      customHeaders.push(header);
      continue;
    }
    const t = target as TargetFieldId;
    if (first[t] === undefined) first[t] = header;
  }
  return { first, customHeaders };
}

function normalizeRows(req: ImportRequest, sets: ValidSets): NormalizedRow[] {
  const { first, customHeaders } = buildIndex(req.mapping);
  const vm = req.valueMaps;
  const get = (row: Record<string, string>, t: TargetFieldId): string => {
    const h = first[t];
    return h ? (row[h] ?? "").toString().trim() : "";
  };

  // Clamp the defaults too (defense in depth — the page computes valid ones).
  const defType = sets.typeIds.has(req.defaults.workItemTypeId)
    ? req.defaults.workItemTypeId
    : null;
  const defColumn = req.defaults.columnKey;

  return req.rows.map((row, i) => {
    const rowNum = i + 1;
    const title = get(row, "title");

    const typeRaw = get(row, "type");
    const mappedType = typeRaw ? vm.type?.[typeRaw] : undefined;
    const workItemTypeId =
      mappedType && sets.typeIds.has(mappedType) ? mappedType : defType;

    const statusRaw = get(row, "status");
    const mappedColumn = statusRaw ? vm.status?.[statusRaw] : undefined;
    const columnKey =
      mappedColumn && sets.columnKeys.has(mappedColumn) ? mappedColumn : defColumn;

    const prioRaw = get(row, "priority");
    const priority: PriorityValue =
      (prioRaw && vm.priority?.[prioRaw]) || req.defaults.priority;

    const assigneeRaw = get(row, "assignee");
    const mappedAssignee = assigneeRaw ? vm.assignee?.[assigneeRaw] : undefined;
    let assigneeId =
      mappedAssignee && sets.memberUserIds.has(mappedAssignee) ? mappedAssignee : null;

    const warnings: string[] = [];

    // Multi-assignee (only when the column is mapped): split on ,/; and resolve
    // each token by member email or display name, case-insensitive. Unresolved
    // tokens are DROPPED — surfaced as a warning so nothing vanishes silently
    // (imports never create or invite users). The first resolved member becomes
    // the primary when no single-assignee column set one.
    let assigneeIds: string[] | null = null;
    if (first.assignees !== undefined) {
      const tokens = splitTags(get(row, "assignees"));
      const resolved: string[] = [];
      for (const t of tokens) {
        const userId = sets.memberByToken.get(t.toLowerCase());
        if (userId) resolved.push(userId);
        else warnings.push(`Assignee "${t}" matched no org member — dropped`);
      }
      assigneeIds = [...new Set(resolved)];
      if (!assigneeId && assigneeIds.length > 0) assigneeId = assigneeIds[0];
      // Keep the set consistent with the primary (the routes' invariant).
      if (assigneeId && !assigneeIds.includes(assigneeId)) assigneeIds.unshift(assigneeId);
    }

    // Sprint/Interval: resolve by name, bare number, or "sprint N" (case-insensitive).
    // An unmatched value is NOT dropped — it's carried as `intervalToken` and the
    // sprint is auto-created at commit (FR 1fe31122), so importing tickets can
    // stand up sprints that don't exist yet without pre-creating them.
    const intervalRaw = get(row, "interval").trim();
    const intervalId = intervalRaw ? (sets.intervalByToken.get(intervalRaw.toLowerCase()) ?? null) : null;
    const intervalToken = intervalRaw && !intervalId ? intervalRaw : null;

    const customFields: Record<string, string> = {};
    for (const h of customHeaders) {
      const val = (row[h] ?? "").toString();
      if (val.trim() !== "") customFields[h] = val;
    }

    const error = !title
      ? "Missing title (Summary)"
      : !workItemTypeId
        ? "No valid work-item type"
        : !sets.columnKeys.has(columnKey)
          ? `No status "${columnKey}" in this project — map the status column or pick another default`
          : null;

    return {
      rowNum,
      title,
      description: get(row, "description"),
      workItemTypeId,
      columnKey,
      sourceStatus: statusRaw || null,
      priority,
      assigneeId,
      assigneeIds,
      intervalId,
      intervalToken,
      tags: splitTags(get(row, "tags")),
      storyPoints: num(get(row, "storyPoints")),
      dueDate: date(get(row, "dueDate")),
      startDate: date(get(row, "startDate")),
      completedAt: date(get(row, "completedAt")),
      externalKey: get(row, "externalKey") || null,
      externalId: get(row, "externalId") || null,
      parentKey: get(row, "parentKey") || null,
      originalEstimate: parseDurationSeconds(get(row, "originalEstimate")),
      remainingEstimate: parseDurationSeconds(get(row, "remainingEstimate")),
      timeSpent: parseDurationSeconds(get(row, "timeSpent")),
      resolution: get(row, "resolution") || null,
      customFields,
      sourceRecord: { ...row },
      error,
      warnings,
    };
  });
}

async function existingExternalIds(
  ctx: EngineCtx,
  source: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await prisma.workItem.findMany({
    where: {
      orgId: ctx.orgId,
      projectId: ctx.projectId,
      externalSource: source,
      externalId: { in: ids },
    },
    select: { externalId: true },
  });
  return new Set(found.map((f) => f.externalId).filter((x): x is string => !!x));
}

export async function runImport(
  ctx: EngineCtx,
  req: ImportRequest,
): Promise<ImportReport> {
  const sets = await loadValidSets(ctx);
  const normalized = normalizeRows(req, sets);
  const errors: ImportRowError[] = [];
  const valid: NormalizedRow[] = [];
  for (const n of normalized) {
    if (n.error) errors.push({ row: n.rowNum, message: n.error });
    else valid.push(n);
  }

  const mappedIds = valid.map((n) => n.externalId).filter((x): x is string => !!x);
  const existing = await existingExternalIds(ctx, sets.source, mappedIds);

  // Within-batch + against-DB classification with dedup: a externalId seen
  // earlier in THIS file (or already in the DB) routes to UPDATE, never a
  // second CREATE (which would hit the unique constraint).
  const seen = new Set(existing);
  let willCreate = 0;
  let willUpdate = 0;
  for (const n of valid) {
    if (n.externalId && seen.has(n.externalId)) willUpdate++;
    else {
      willCreate++;
      if (n.externalId) seen.add(n.externalId);
    }
  }

  // Non-blocking warnings (dropped assignees, unmatched sprints) — one entry
  // per issue, row-tagged, capped like errors.
  const warnings: ImportRowError[] = [];
  for (const n of normalized) {
    for (const w of n.warnings) warnings.push({ row: n.rowNum, message: w });
  }

  // Sprints referenced by the import that don't exist yet (FR 1fe31122): dedupe
  // the unmatched Sprint tokens case-insensitively (keeping first-seen casing
  // for the new interval's name). Reported at validate time, created at commit.
  const missingIntervals = new Map<string, string>();
  for (const n of valid) {
    if (n.intervalId === null && n.intervalToken) {
      const k = n.intervalToken.toLowerCase();
      if (!missingIntervals.has(k)) missingIntervals.set(k, n.intervalToken);
    }
  }
  for (const name of missingIntervals.values()) {
    warnings.push({ row: 0, message: `Sprint "${name}" will be created` });
  }

  const report: ImportReport = {
    total: normalized.length,
    willCreate,
    willUpdate,
    skipped: errors.length,
    errors: errors.slice(0, 200),
    warnings: warnings.slice(0, 200),
  };

  if (req.mode === "validate") return report;

  // Auto-create the missing sprints, then link every row that referenced one.
  // Dates default to a two-week window from today — they're editable on the
  // sprint/dashboards afterward, so the import never has to supply them.
  let createdIntervals = 0;
  if (missingIntervals.size > 0) {
    const maxInterval = await prisma.interval.aggregate({
      where: { orgId: ctx.orgId, projectId: ctx.projectId },
      _max: { number: true },
    });
    let nextNum = (maxInterval._max.number ?? 0) + 1;
    const start = new Date();
    const end = new Date(start.getTime() + 14 * 24 * 3600 * 1000);
    const tokenToId = new Map<string, string>();
    for (const [key, name] of missingIntervals) {
      const c = await prisma.interval.create({
        data: {
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          name,
          number: nextNum++,
          intervalKind: IntervalKind.SPRINT,
          status: SprintStatus.PLANNED,
          startDate: start,
          endDate: end,
        },
      });
      tokenToId.set(key, c.id);
      createdIntervals++;
    }
    for (const n of valid) {
      if (n.intervalId === null && n.intervalToken) {
        n.intervalId = tokenToId.get(n.intervalToken.toLowerCase()) ?? null;
      }
    }
  }

  // ── commit ──
  // Ticket numbers are allocated per row, inside that row's own transaction,
  // rather than counted up from one reading taken here. An import can run for a
  // long time and its rows commit independently, so a counter captured up front
  // goes stale the moment anyone else creates a ticket in this project — and
  // every remaining row then collides with the unique constraint and lands in
  // `commitErrors`. Allocating per row keeps each lock brief and lets an import
  // interleave with ordinary work instead of failing against it.

  const done = new Set(existing); // externalIds already materialized (DB + this run)
  const keyToId = new Map<string, string>(); // externalKey → item id (this run)
  const idByRow = new Map<number, string>(); // rowNum → item id (this run) — lets a
  // row WITHOUT an Issue Key still receive a parent link in pass 2.
  let created = 0;
  let updated = 0;
  const commitErrors: ImportRowError[] = [];

  for (const n of valid) {
    const base = {
      title: n.title,
      description: n.description,
      columnKey: n.columnKey,
      workItemTypeId: n.workItemTypeId!,
      priority: n.priority,
      assigneeId: n.assigneeId,
      intervalId: n.intervalId,
      tags: n.tags,
      storyPoints: n.storyPoints,
      dueDate: n.dueDate,
      startDate: n.startDate,
      completedAt: n.completedAt,
      customFields: n.customFields,
      externalSource: sets.source,
      externalId: n.externalId,
      externalKey: n.externalKey,
      sourceStatus: n.sourceStatus,
      resolution: n.resolution,
      sourceRecord: n.sourceRecord,
      originalEstimate: n.originalEstimate,
      remainingEstimate: n.remainingEstimate,
      timeSpent: n.timeSpent,
    };
    try {
      let id: string;
      if (n.externalId && done.has(n.externalId)) {
        // A re-import restores the source system's recorded state, status and
        // dates included, so it writes them as given rather than as a
        // transition (`updateWorkItemsUnchecked`; the import is one of the
        // two callers allowed to).
        const up = await prisma.workItem.findUniqueOrThrow({
          where: {
            orgId_externalSource_externalId: {
              orgId: ctx.orgId,
              externalSource: sets.source,
              externalId: n.externalId,
            },
          },
          select: { id: true },
        });
        await updateWorkItemsUnchecked(prisma, [up.id], base, { actorId: ctx.userId, source: "IMPORT" });
        id = up.id;
        updated++;
      } else {
        const cr = await prisma.$transaction(async (tx) => {
          const ticketNumber = await allocateTicketNumber(tx, {
            orgId: ctx.orgId,
            projectId: ctx.projectId,
          });
          return createWorkItemRow(tx, {
            data: {
              ...base,
              orgId: ctx.orgId,
              projectId: ctx.projectId,
              ticketNumber,
              sortOrder: 0,
              columnEnteredAt: new Date(),
              createdById: ctx.userId,
            },
            select: { id: true },
          }, { actorId: ctx.userId, source: "IMPORT" });
        });
        id = cr.id;
        created++;
        if (n.externalId) done.add(n.externalId);
      }
      if (n.externalKey) keyToId.set(n.externalKey, id);
      idByRow.set(n.rowNum, id);

      // Multi-assignee sync (only when the Assignees column was mapped):
      // replace-the-set semantics, matching the work-items routes' invariant —
      // the set holds everyone incl. the primary, primary first.
      if (n.assigneeIds !== null) {
        await prisma.workItemAssignee.deleteMany({ where: { workItemId: id } });
        if (n.assigneeIds.length > 0) {
          await prisma.workItemAssignee.createMany({
            data: n.assigneeIds.map((userId, i) => ({
              workItemId: id,
              userId,
              sortOrder: i,
            })),
            skipDuplicates: true,
          });
        }
      }
    } catch (e) {
      commitErrors.push({
        row: n.rowNum,
        message: e instanceof Error ? e.message : "Failed to import row",
      });
    }
  }

  // ── Pass 2: hierarchy. Resolve parentKey → id from this run, falling back to
  // a DB lookup (parents imported in a PRIOR run), then to a cosmos ticket key
  // or unique title (native items). The child no longer needs its own Issue Key
  // — its id is tracked per row. ──
  const linkRows = valid.filter((n) => n.parentKey);
  if (linkRows.length > 0) {
    // DB fallback for parent keys not created/updated in this run.
    const unresolved = Array.from(
      new Set(
        linkRows
          .map((n) => n.parentKey!)
          .filter((k) => !keyToId.has(k)),
      ),
    );
    if (unresolved.length > 0) {
      const dbParents = await prisma.workItem.findMany({
        where: {
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          externalSource: sets.source,
          externalKey: { in: unresolved },
        },
        select: { id: true, externalKey: true },
      });
      for (const p of dbParents) if (p.externalKey) keyToId.set(p.externalKey, p.id);
    }

    // Generalized parent resolution (user report): a parent link can also be a
    // COSMOS ticket key ("ACME-123" → ticketNumber 123) or an exact title —
    // reaching NATIVE items, not just previously-imported ones (the lookups
    // above are scoped to this importer's provenance). Any item type can be a
    // parent (epic/feature/story/task). Ticket keys resolve in one batch;
    // titles resolve per-distinct-key (capped) and only on a UNIQUE match.
    const stillUnresolved = Array.from(
      new Set(linkRows.map((n) => n.parentKey!).filter((k) => !keyToId.has(k))),
    );
    if (stillUnresolved.length > 0) {
      // The key is read from the end of the cell, where the number is, so
      // `Epic ACME-45` and a pasted link work too. The key of a project that
      // moved INTO this one (src/lib/projects/moved.ts) gives the moved number;
      // one that moved elsewhere, or a number that did not move, no match by
      // number at all.
      // The key part is bounded (project keys are at most 10 characters) and
      // must start the cell or follow a non-word character, so a long cell
      // costs linear time, not quadratic.
      const keyOf = (k: string) =>
        /(?:^|[^A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]{0,19})-\d+$/.exec(k.trim())?.[1] ?? null;
      const movedKeys = await findMovedKeys(
        prisma,
        ctx.orgId,
        stillUnresolved.map(keyOf).filter((x): x is string => x !== null),
      );
      const numOf = (k: string): number | null => {
        const m = /-(\d+)\s*$/.exec(k.trim());
        if (!m) return null;
        const n = parseInt(m[1], 10);
        const key = keyOf(k);
        const moved = key ? movedKeys.get(key.toLowerCase()) : undefined;
        if (!moved) return n;
        return sameProjectId(moved.marker.projectId, ctx.projectId) ? movedNumber(moved.marker, n) : null;
      };
      const ticketNums = [
        ...new Set(stillUnresolved.map(numOf).filter((x): x is number => x !== null)),
      ];
      if (ticketNums.length > 0) {
        const byTicket = await prisma.workItem.findMany({
          where: { orgId: ctx.orgId, projectId: ctx.projectId, ticketNumber: { in: ticketNums } },
          select: { id: true, ticketNumber: true },
        });
        const ticketToId = new Map(byTicket.map((p) => [p.ticketNumber, p.id]));
        for (const k of stillUnresolved) {
          const num = numOf(k);
          if (num !== null && ticketToId.has(num)) keyToId.set(k, ticketToId.get(num)!);
        }
      }
      // Title fallback — unique, case-insensitive exact match (capped at 50
      // distinct keys so a pathological file can't fan out unbounded queries).
      const titleKeys = stillUnresolved.filter((k) => !keyToId.has(k)).slice(0, 50);
      for (const k of titleKeys) {
        const matches = await prisma.workItem.findMany({
          where: {
            orgId: ctx.orgId,
            projectId: ctx.projectId,
            title: { equals: escapeLike(k.trim()), mode: "insensitive" },
          },
          select: { id: true },
          take: 2,
        });
        if (matches.length === 1) keyToId.set(k, matches[0].id);
      }
    }

    // Batch parentKey graph for cycle detection (childKey → parentKey). Only
    // keyed rows can participate in an in-batch cycle — a keyless row can't be
    // referenced as a parent within the file, so it can't close a loop.
    const parentOf = new Map<string, string>();
    for (const n of linkRows) if (n.externalKey) parentOf.set(n.externalKey, n.parentKey!);
    const createsCycle = (childKey: string, parentKey: string): boolean => {
      let cur: string | undefined = parentKey;
      const guard = new Set<string>();
      while (cur) {
        if (cur === childKey) return true;
        if (guard.has(cur)) return true;
        guard.add(cur);
        cur = parentOf.get(cur);
      }
      return false;
    };

    for (const n of linkRows) {
      const childId = idByRow.get(n.rowNum);
      const parentId = keyToId.get(n.parentKey!);
      if (!childId || !parentId || childId === parentId) continue;
      if (n.externalKey && createsCycle(n.externalKey, n.parentKey!)) continue;
      try {
        await updateWorkItems(prisma, [childId], { parentId }, { actorId: ctx.userId, source: "IMPORT" });
      } catch {
        /* non-fatal: leave unparented if the link can't be set */
      }
    }
  }

  report.created = created;
  report.updated = updated;
  if (createdIntervals > 0) report.createdIntervals = createdIntervals;
  if (commitErrors.length) {
    report.errors = [...report.errors, ...commitErrors].slice(0, 200);
    report.skipped += commitErrors.length;
  }
  return report;
}
