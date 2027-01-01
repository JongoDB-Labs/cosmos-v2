/**
 * The Linear import: one team's issues into one project of their own.
 *
 * Three steps, each sent a slice at a time by the client (a request body is
 * capped well below a large team's file): `items`, then `relations` once every
 * item exists, then `documents`.
 *
 * What a second run may touch. Each imported item keeps, in `sourceRecord`, a
 * fingerprint of the fields as the import last wrote them. If Linear's side
 * still gives that fingerprint there is nothing to do; if it changed and the
 * item still has it, the item is updated; if the item has changed too, someone
 * edited it here, so it is reported and left alone. The ids of the comments and
 * relations already brought over are kept as well, so one deleted in Cosmos
 * stays deleted.
 *
 * Quiet on purpose. Rows are written with the MIGRATION source, which the
 * outbox skips for both webhooks and automations, and comments are written
 * directly, without the notices the comment route sends.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { requireAccess, requireAccessForEach } from "@/lib/abac/require-access";
import type { ResourceAttributes } from "@/lib/abac/engine";
import { itemCreateRows } from "@/lib/work-items/create-access";
import { ProblemError } from "@/lib/openapi/problem";
import type { LinearImportBody, LinearImportReport, LinearIssue } from "@/lib/openapi/schemas/linear-import";
import { seedBoardColumns } from "@/lib/workflow/provision.server";
import { movedToOf, PROJECT_MOVED_TEXT } from "@/lib/projects/moved";
import { applyNamePattern, projectNumbering } from "@/lib/projects/numbering";
import { allocateProjectNumber } from "@/lib/projects/numbering.server";
import { allocateTicketNumber } from "@/lib/work-items/allocate";
import { addLabelsToNewItems, setWorkItemLabels } from "@/lib/work-items/labels";
import { lineage } from "@/lib/work-items/merge.server";
import { createWorkItemRow, updateWorkItemsUnchecked } from "@/lib/work-items/write.server";
import type { WriteMeta } from "@/lib/work-items/events.server";
import { directedDependencyEdge, wouldCreateDependencyCycle, type DirectedEdge } from "@/lib/work-items/dependency-graph";
import { ingestDocument } from "@/lib/files/ingest";
import { storeEmbedding } from "@/lib/rag/embed";
import {
  LINEAR_SOURCE, LINK_TYPE, displayName, enteredStateAt, fingerprint, labelNames, mapComment, mapIssue, originalRecord,
  otherTeamRefs, projectPage, statusColumns, textHash, uploadCount,
} from "./map";

/** What an import remembers about an item, in its `sourceRecord`. */
interface ImportState {
  fingerprint: string;
  commentIds: string[];
  relationIds: string[];
  /** The Linear id of the parent the import last set. */
  parentId: string | null;
}
type Stored = { import: ImportState; issue: Prisma.InputJsonObject };

const ITEM_SELECT = {
  id: true, projectId: true, externalId: true, title: true, description: true, columnKey: true, priority: true, assigneeId: true,
  storyPoints: true, dueDate: true, actualStart: true, completedAt: true, tags: true, customFields: true, sourceRecord: true,
  parentId: true, updatedAt: true,
} satisfies Prisma.WorkItemSelect;
type Item = Prisma.WorkItemGetPayload<{ select: typeof ITEM_SELECT }>;

interface Run {
  ctx: AuthContext;
  body: LinearImportBody;
  report: LinearImportReport;
  meta: WriteMeta;
  commit: boolean;
  projectId: string | null;
  /** Lower-case Linear email → Cosmos user id. */
  userIdOf: (email: string | null | undefined) => string | null;
  fields: { project: string; milestone: string; labels: string };
  labelsInField: boolean;
}

const stateOf = (row: Item): ImportState | null => (row.sourceRecord as unknown as Stored | null)?.import ?? null;
const projectRef = (teamId: string) => `linear:${teamId}`;

/** The project an earlier run made for this team, if any. */
export function findImportedProject(orgId: string, teamId: string) {
  return prisma.project.findUnique({
    where: { orgId_externalRef: { orgId, externalRef: projectRef(teamId) } },
    select: { id: true, key: true, teamScopedAccess: true, settings: true },
  });
}
export type ImportedProject = NonNullable<Awaited<ReturnType<typeof findImportedProject>>>;

/**
 * The bits and deny rules each write in this slice would meet if it were made
 * in the app, asked for every row before any is written: a slice is all or
 * nothing. The caller has already checked `project` is one this actor can see.
 *
 * With no project yet there is no id to ask about, so a rule about one is
 * unresolvable and refuses (the engine fails a deny closed).
 */
async function requireImportAccess(ctx: AuthContext, body: LinearImportBody, project: ImportedProject | null, userIdOf: Run["userIdOf"]): Promise<void> {
  const where: ResourceAttributes = project ? { projectId: project.id } : {};
  const importer = { createdById: ctx.userId, ...where };
  if (body.step === "documents") return requireAccess(ctx, "PROJECT_UPDATE", where);
  const existing = project
    ? await prisma.workItem.findMany({
        where: { orgId: ctx.orgId, projectId: project.id, externalSource: LINEAR_SOURCE, externalId: { in: body.issues.map((i) => i.id) } },
        select: { externalId: true, createdById: true, assigneeId: true },
      })
    : [];
  await requireAccessForEach(ctx, "ITEM_UPDATE", [
    { ...importer, assigneeId: null },
    ...existing.map(({ createdById, assigneeId }) => ({ createdById, assigneeId, ...where })),
  ]);
  if (body.step === "relations") return;
  const have = new Set(existing.map((e) => e.externalId));
  // As the importer, who makes the row, and as the person it will name.
  const rows = body.issues.filter((i) => !have.has(i.id)).flatMap((i) => {
    const assignee = userIdOf(i.assignee?.email);
    return [ctx.userId, userIdOf(i.creator?.email) ?? ctx.userId].flatMap((by) => itemCreateRows(by, "", assignee ? [assignee] : []));
  });
  await requireAccessForEach(ctx, "ITEM_CREATE", [
    { ...importer, assigneeId: null },
    ...rows.map(({ createdById, assigneeId }) => ({ createdById, assigneeId, ...where })),
  ]);
  const authors = body.issues.flatMap((i) => i.comments.map((c) => userIdOf(c.user?.email) ?? ctx.userId));
  await requireAccessForEach(ctx, "COMMENT_CREATE", [importer, ...authors.map((createdById) => ({ createdById, ...where }))]);
}

/** `existing` is `findImportedProject`'s answer, once the caller has checked this actor can see it. */
export async function runLinearImport(ctx: AuthContext, body: LinearImportBody, existing: ImportedProject | null): Promise<LinearImportReport> {
  const report: LinearImportReport = {
    mode: body.mode,
    step: body.step,
    project: { id: null, key: body.project.key, created: false },
    items: { created: 0, updated: 0, unchanged: 0 },
    comments: { created: 0, updated: 0 },
    relations: { parentsSet: 0, linksCreated: 0, otherProject: 0 },
    documents: { created: 0, existing: 0 },
    conflicts: [], errors: [], warnings: [], unmappedPeople: [], linearUploads: [],
  };
  const suffix = body.project.key.toLowerCase();
  const run: Run = {
    ctx, body, report,
    meta: { actorId: ctx.userId, source: "MIGRATION" },
    commit: body.mode === "commit",
    projectId: null,
    userIdOf: await peopleLookup(ctx.orgId, body, report),
    fields: { project: `linear_project_${suffix}`, milestone: `linear_milestone_${suffix}`, labels: `linear_labels_${suffix}` },
    labelsInField: (body.labels ?? ((existing ?? body.project).teamScopedAccess ? "field" : "catalog")) === "field",
  };
  await requireImportAccess(ctx, body, existing, run.userIdOf);
  await prepareProject(run, existing);
  if (body.step === "items") await importItems(run);
  else if (body.step === "relations") await importRelations(run);
  else await importDocuments(run);
  return report;
}

/** Linear people → org members, by the caller's map first, then by the same email. */
async function peopleLookup(orgId: string, body: LinearImportBody, report: LinearImportReport) {
  const members = await prisma.orgMember.findMany({ where: { orgId }, select: { userId: true, user: { select: { email: true } } } });
  const byEmail = new Map(members.map((m) => [m.user.email.toLowerCase(), m.userId]));
  const mapped = new Map(Object.entries(body.people).map(([from, to]) => [from.toLowerCase(), to.toLowerCase()]));
  // A typo in the map would quietly attribute someone's work to the importer.
  const unknown = [...mapped.values()].filter((to) => !byEmail.has(to));
  if (unknown.length) throw new ProblemError(400, "invalid_request", `people: not a member of this organization: ${[...new Set(unknown)].join(", ")}`);
  const lookup = (email: string | null | undefined) => {
    const e = email?.trim().toLowerCase();
    return e ? (byEmail.get(mapped.get(e) ?? e) ?? null) : null;
  };
  const everyone: ({ name?: string | null; email?: string | null } | null | undefined)[] = [
    ...body.team.members,
    ...body.issues.flatMap((i) => [i.assignee, i.creator, ...i.comments.map((c) => c.user ?? c.botActor ?? c.externalUser)]),
  ];
  const missing = everyone.filter((p): p is NonNullable<typeof p> => !!p && !lookup(p.email));
  report.unmappedPeople = [...new Set(missing.map(displayName))].sort();
  return lookup;
}

/**
 * The project this team goes in: the one an earlier run made for it, or a new
 * one. Never a project someone else made, whatever its key.
 */
async function prepareProject(run: Run, existing: ImportedProject | null): Promise<void> {
  const { ctx, body, report } = run;
  const { orgId } = ctx;
  const externalRef = projectRef(body.team.id);
  if (existing) {
    if (movedToOf(existing.settings)) throw new ProblemError(409, "project_moved", PROJECT_MOVED_TEXT);
    if (existing.key !== body.project.key) {
      throw new ProblemError(409, "conflict", `This Linear team was already imported into ${existing.key}`);
    }
    // The two must agree, whichever way they differ: the request says how
    // private the sender takes this data to be, and the project says who reads it.
    if (body.project.teamScopedAccess !== existing.teamScopedAccess) {
      throw new ProblemError(
        409,
        "conflict",
        existing.teamScopedAccess
          ? `${existing.key} is visible to its members only, and this import asks for one the whole organization can see`
          : `${existing.key} is visible to the whole organization, and this import asks for a members-only project`,
      );
    }
    run.projectId = existing.id;
    report.project.id = existing.id;
    if (run.commit && body.step === "items") {
      await addNewStatuses(run, existing.id);
      // A field removed since, or not needed by the first run.
      await prisma.customField.createMany({ data: fieldRows(run, existing.id), skipDuplicates: true });
    }
    return;
  }
  if (await prisma.project.findUnique({ where: { orgId_key: { orgId, key: body.project.key } }, select: { id: true } })) {
    throw new ProblemError(409, "conflict", `Project key ${body.project.key} is taken by a project this import didn't make`);
  }
  // A key limited to some projects can't make another.
  if (ctx.projectScope) throw new ProblemError(403, "forbidden", "This token is limited to existing projects");
  if (!run.commit) return;
  if (body.step !== "items") throw new ProblemError(409, "conflict", "Import the items before their relations and documents");

  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  const numbering = projectNumbering(org?.settings);
  const number = numbering.pattern ? await allocateProjectNumber(prisma, orgId, numbering.pattern) : null;
  const people = [...new Set([ctx.userId, ...body.team.members.map((m) => run.userIdOf(m.email)).filter((id): id is string => !!id)])];

  run.projectId = await prisma.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        orgId, externalRef, number,
        key: body.project.key,
        name: applyNamePattern(numbering.namePattern, { name: body.project.name, number }).slice(0, 100),
        description: `Imported from the Linear team ${body.team.key}.`,
        teamScopedAccess: body.project.teamScopedAccess,
        enabledFeatures: ["files"],
      },
      select: { id: true },
    });
    const board = await tx.board.create({ data: { orgId, projectId: project.id, name: "Board", type: "KANBAN", sortOrder: 0 } });
    await seedBoardColumns(tx, board, statusColumns(body.team.states));
    const members = await tx.orgMember.findMany({ where: { orgId, userId: { in: people } }, select: { id: true, userId: true } });
    await tx.projectMember.createMany({
      data: members.map((m) => ({ projectId: project.id, orgMemberId: m.id, role: m.userId === ctx.userId ? "MANAGER" as const : "MEMBER" as const })),
    });
    await tx.customField.createMany({ data: fieldRows(run, project.id) });
    return project.id;
  });
  report.project.id = run.projectId;
  report.project.created = true;
}

/**
 * Text fields of this project alone. A list of options would put every name in
 * the field's definition, which the whole org can read.
 */
function fieldRows(run: Run, projectId: string): Prisma.CustomFieldCreateManyInput[] {
  const names = [
    [run.fields.project, "Linear project"],
    [run.fields.milestone, "Linear milestone"],
    ...(run.labelsInField ? [[run.fields.labels, "Linear labels"]] : []),
  ];
  return names.map(([key, name], sortOrder) => ({ orgId: run.ctx.orgId, projectId, key, name, fieldType: "TEXT", sortOrder }));
}

/** A state added in Linear since the last run gets a status and a column. */
async function addNewStatuses(run: Run, projectId: string): Promise<void> {
  const columns = statusColumns(run.body.team.states);
  const have = new Set((await prisma.workflowStatus.findMany({ where: { projectId }, select: { key: true } })).map((s) => s.key));
  const missing = columns.filter((c) => !have.has(c.key));
  if (missing.length === 0) return;
  const board = await prisma.board.findFirst({
    where: { projectId, type: "KANBAN" },
    orderBy: { createdAt: "asc" },
    select: { id: true, orgId: true, projectId: true, type: true, _count: { select: { columns: true } } },
  });
  if (!board?.projectId) throw new ProblemError(409, "conflict", "The project has no board to add Linear's new states to");
  const { projectId: boardProject, _count, ...rest } = board;
  await prisma.$transaction((tx) =>
    seedBoardColumns(tx, { ...rest, projectId: boardProject }, missing.map((c, i) => ({ ...c, sortOrder: _count.columns + i }))),
  );
}

const loadItems = (run: Run, externalIds: readonly string[]): Promise<Item[]> =>
  prisma.workItem.findMany({
    where: { orgId: run.ctx.orgId, externalSource: LINEAR_SOURCE, externalId: { in: [...new Set(externalIds)] } },
    select: ITEM_SELECT,
  });

/** This issue as the fields the import writes. */
function wanted(run: Run, issue: LinearIssue) {
  const creatorId = run.userIdOf(issue.creator?.email);
  const fields = mapIssue(issue, { assigneeId: run.userIdOf(issue.assignee?.email), creatorKnown: !!creatorId });
  const names = labelNames(issue);
  const custom: Record<string, string> = {};
  if (issue.project) custom[run.fields.project] = issue.project.name;
  if (issue.projectMilestone) custom[run.fields.milestone] = issue.projectMilestone.name;
  if (run.labelsInField && names.length) custom[run.fields.labels] = names.join("; ");
  const labels = run.labelsInField ? [] : names;
  return { creatorId, fields, custom, labels, fingerprint: fingerprint({ ...fields, labels, custom }) };
}

/** The same fields as the item has them now. Another custom field filled in here is not the import's business. */
function current(run: Run, row: Item): string {
  const cf = (row.customFields ?? {}) as Record<string, unknown>;
  const custom = Object.fromEntries(Object.values(run.fields).map((k) => [k, cf[k]]));
  return fingerprint({ ...row, labels: row.tags, custom });
}

/**
 * Which row and what kind of error, and no more: a Prisma message can quote
 * the row it was writing, and this data may be a members-only project's.
 */
function logFailure(what: string, id: string, e: unknown): void {
  const code = e instanceof Prisma.PrismaClientKnownRequestError ? e.code : undefined;
  console.error("[linear-import] not written", { what, id, error: e instanceof Error ? e.constructor.name : typeof e, code });
}

const message = (e: unknown) => (e instanceof ProblemError ? e.message : "Could not be written");

async function importItems(run: Run): Promise<void> {
  const { report, body } = run;
  const issues = [...new Map(body.issues.map((i) => [i.id, i])).values()];
  const existing = new Map((await loadItems(run, issues.map((i) => i.id))).map((r) => [r.externalId, r]));
  const written: { id: string; text: string }[] = [];
  for (const issue of issues) {
    const uploads = uploadCount(issue);
    if (uploads) report.linearUploads.push({ issue: issue.identifier, count: uploads });
    if (issue.assignee && !run.userIdOf(issue.assignee.email)) {
      report.warnings.push({ issue: issue.identifier, reason: `Left unassigned: ${displayName(issue.assignee)} has no Cosmos account` });
    }
    try {
      const row = existing.get(issue.id);
      const id = row ? await syncItem(run, issue, row) : await createItem(run, issue);
      if (id) written.push({ id, text: `${issue.title}\n${issue.description ?? ""}` });
    } catch (e) {
      logFailure("item", issue.id, e);
      report.errors.push({ issue: issue.identifier, reason: message(e) });
    }
  }
  // For semantic search, as every other create does. Best effort: an item
  // without one is still found by everything else.
  for (const w of written) await storeEmbedding("work_items", w.id, w.text).catch(() => undefined);
}

function commentRow(run: Run, issue: LinearIssue, c: LinearIssue["comments"][number], workItemId: string, ids: ReadonlyMap<string, string>) {
  const author = run.userIdOf(c.user?.email);
  const content = mapComment(c, author);
  return {
    id: ids.get(c.id)!,
    orgId: run.ctx.orgId,
    workItemId,
    authorId: author ?? run.ctx.userId,
    content,
    parentId: c.parent ? (ids.get(c.parent.id) ?? null) : null,
    createdAt: new Date(c.createdAt),
    updatedAt: new Date(c.editedAt ?? c.createdAt),
    editedAt: c.editedAt ? new Date(c.editedAt) : null,
    meta: { linear: { id: c.id, hash: textHash(content) } },
  };
}

/** Returns the new item's id, or null when nothing was written. */
async function createItem(run: Run, issue: LinearIssue): Promise<string | null> {
  const { ctx, report } = run;
  const want = wanted(run, issue);
  report.items.created++;
  report.comments.created += issue.comments.length;
  if (!run.commit) return null;
  const projectId = run.projectId!;
  const stored: Stored = {
    import: { fingerprint: want.fingerprint, commentIds: issue.comments.map((c) => c.id), relationIds: [], parentId: null },
    issue: originalRecord(issue),
  };
  try {
    return await prisma.$transaction(async (tx) => {
      // Takes the project's ticket lock, so the number checked below stays free.
      const next = await allocateTicketNumber(tx, { orgId: ctx.orgId, projectId });
      const taken = await tx.workItem.findFirst({ where: { orgId: ctx.orgId, projectId, ticketNumber: issue.number }, select: { id: true } });
      if (taken) report.warnings.push({ issue: issue.identifier, reason: `Number ${issue.number} was taken by an item made in Cosmos; imported as ${next}` });
      const { id } = await createWorkItemRow(
        tx,
        {
          data: {
            ...want.fields,
            orgId: ctx.orgId,
            projectId,
            workItemTypeId: await taskTypeId(ctx.orgId),
            ticketNumber: taken ? next : issue.number,
            sortOrder: issue.number,
            columnEnteredAt: enteredStateAt(issue),
            customFields: want.custom,
            createdById: want.creatorId ?? ctx.userId,
            createdAt: new Date(issue.createdAt),
            updatedAt: new Date(issue.updatedAt),
            externalSource: LINEAR_SOURCE,
            externalId: issue.id,
            externalKey: issue.identifier,
            sourceStatus: issue.state.name,
            sourceRecord: stored as unknown as Prisma.InputJsonObject,
          },
          select: { id: true },
        },
        run.meta,
      );
      if (want.fields.assigneeId) await tx.workItemAssignee.create({ data: { workItemId: id, userId: want.fields.assigneeId, sortOrder: 0 } });
      await addLabelsToNewItems(tx, ctx.orgId, [{ workItemId: id, names: want.labels }], run.meta);
      const ids = new Map(issue.comments.map((c) => [c.id, randomUUID()]));
      await tx.comment.createMany({ data: issue.comments.map((c) => commentRow(run, issue, c, id, ids)) });
      return id;
    }, { timeout: 30_000 });
  } catch (e) {
    report.items.created--;
    report.comments.created -= issue.comments.length;
    throw e;
  }
}

let taskType: { orgId: string; id: string } | null = null;
/** The org's plain task type: a Linear issue has no type of its own. */
async function taskTypeId(orgId: string): Promise<string> {
  if (taskType?.orgId === orgId) return taskType.id;
  const types = await prisma.workItemType.findMany({
    where: { OR: [{ orgId }, { orgId: null, isBuiltIn: true }], key: { in: ["task", "software.task"] } },
    select: { id: true, key: true },
  });
  const type = types.find((t) => t.key === "software.task") ?? types[0];
  if (!type) throw new ProblemError(409, "conflict", "This organization has no Task type to import into");
  taskType = { orgId, id: type.id };
  return type.id;
}

/** Returns the item's id when its own fields were rewritten, else null. */
async function syncItem(run: Run, issue: LinearIssue, row: Item): Promise<string | null> {
  const { ctx, report } = run;
  const state = stateOf(row);
  if (!state || row.projectId !== run.projectId) {
    report.conflicts.push({ issue: issue.identifier, reason: "Already imported into another project, or by other means" });
    return null;
  }
  const want = wanted(run, issue);
  const changed = want.fingerprint !== state.fingerprint;
  const edited = changed && current(run, row) !== state.fingerprint;
  if (edited) report.conflicts.push({ issue: issue.identifier, reason: "Changed in both Linear and Cosmos; the Cosmos version was kept" });
  const update = changed && !edited;

  const have = await prisma.comment.findMany({
    where: { orgId: ctx.orgId, workItemId: row.id },
    select: { id: true, content: true, meta: true },
  });
  const linearId = (m: unknown) => (m as { linear?: { id: string; hash: string } } | null)?.linear;
  const byLinearId = new Map(have.flatMap((c) => { const l = linearId(c.meta); return l ? [[l.id, { ...c, hash: l.hash }] as const] : []; }));
  const known = new Set([...state.commentIds, ...byLinearId.keys()]);
  const fresh = issue.comments.filter((c) => !known.has(c.id));
  const ids = new Map([...[...byLinearId].map(([k, c]) => [k, c.id] as const), ...fresh.map((c) => [c.id, randomUUID()] as const)]);
  const rewritten = issue.comments.flatMap((c) => {
    const old = byLinearId.get(c.id);
    if (!old) return [];
    const next = commentRow(run, issue, c, row.id, ids);
    return next.meta.linear.hash !== old.hash && textHash(old.content) === old.hash ? [next] : [];
  });

  if (run.commit && (update || fresh.length || rewritten.length)) {
    await prisma.$transaction(async (tx) => {
      const stored: Stored = {
        import: { ...state, commentIds: [...known, ...fresh.map((c) => c.id)], ...(update && { fingerprint: want.fingerprint }) },
        issue: update ? originalRecord(issue) : (row.sourceRecord as unknown as Stored).issue,
      };
      if (update) await setWorkItemLabels(tx, ctx.orgId, row.id, want.labels, run.meta);
      if (update && want.fields.assigneeId !== row.assigneeId) {
        await tx.workItemAssignee.deleteMany({ where: { workItemId: row.id } });
        if (want.fields.assigneeId) await tx.workItemAssignee.create({ data: { workItemId: row.id, userId: want.fields.assigneeId, sortOrder: 0 } });
      }
      const cf = { ...((row.customFields ?? {}) as Record<string, Prisma.InputJsonValue>) };
      for (const k of Object.values(run.fields)) delete cf[k];
      await updateWorkItemsUnchecked(
        tx,
        [row.id],
        {
          ...(update && {
            ...want.fields,
            customFields: { ...cf, ...want.custom },
            sourceStatus: issue.state.name,
            externalKey: issue.identifier,
            ...(want.fields.columnKey !== row.columnKey && { columnEnteredAt: enteredStateAt(issue) }),
          }),
          sourceRecord: stored as unknown as Prisma.InputJsonObject,
          updatedAt: update ? new Date(issue.updatedAt) : row.updatedAt,
        },
        run.meta,
      );
      await tx.comment.createMany({ data: fresh.map((c) => commentRow(run, issue, c, row.id, ids)) });
      for (const c of rewritten) {
        await tx.comment.update({ where: { id: c.id }, data: { content: c.content, editedAt: c.editedAt, meta: c.meta } });
      }
    }, { timeout: 30_000 });
  }
  if (update) report.items.updated++;
  else report.items.unchanged++;
  report.comments.created += fresh.length;
  report.comments.updated += rewritten.length;
  return run.commit && update ? row.id : null;
}

async function importRelations(run: Run): Promise<void> {
  const { ctx, body, report } = run;
  for (const i of body.issues) report.relations.otherProject += otherTeamRefs(i).reduce((n, line) => n + line.split(", ").length, 0);
  if (!run.projectId) return;
  const projectId = run.projectId;
  const rows = await loadItems(run, body.issues.flatMap((i) => [i.id, ...(i.parent ? [i.parent.id] : []), ...i.relations.map((r) => r.relatedIssue.id)]));
  // Only this project's items: a parent or a link never leaves its project.
  const byExternal = new Map(rows.filter((r) => r.projectId === projectId).map((r) => [r.externalId!, r]));
  const links = await prisma.workItemLink.findMany({
    where: { orgId: ctx.orgId, sourceItem: { projectId } },
    select: { type: true, sourceItemId: true, targetItemId: true },
  });
  const pair = (type: string, a: string, b: string) => (type === "RELATES" ? `${type}:${[a, b].sort().join(":")}` : `${type}:${a}:${b}`);
  const have = new Set(links.map((l) => pair(l.type, l.sourceItemId, l.targetItemId)));
  const edges = links.map((l) => directedDependencyEdge(l.type, l.sourceItemId, l.targetItemId)).filter((e): e is DirectedEdge => !!e);

  for (const issue of body.issues) {
    const row = byExternal.get(issue.id);
    const state = row && stateOf(row);
    if (!row || !state) continue;
    try {
      const next: ImportState = { ...state, relationIds: [...state.relationIds] };
      let parentId: string | null | undefined;
      const lastSet = state.parentId ? (byExternal.get(state.parentId) ?? (await loadItems(run, [state.parentId]))[0])?.id ?? null : null;
      const target = issue.parent ? byExternal.get(issue.parent.id) : undefined;
      const wantParent = target && issue.parent ? issue.parent.id : null;
      if (wantParent !== state.parentId) {
        if (row.parentId !== lastSet) {
          report.conflicts.push({ issue: issue.identifier, reason: "Its parent was changed in Cosmos; the Cosmos parent was kept" });
        } else if (target && (await lineage(prisma, ctx.orgId, target.id)).includes(row.id)) {
          report.warnings.push({ issue: issue.identifier, reason: "Parent not set: it would make a loop" });
        } else {
          parentId = target?.id ?? null;
          next.parentId = wantParent;
          if (target) report.relations.parentsSet++;
        }
      }

      const create: Prisma.WorkItemLinkCreateManyInput[] = [];
      for (const r of issue.relations) {
        const type = LINK_TYPE[r.type];
        const other = byExternal.get(r.relatedIssue.id);
        if (!type || !other || other.id === row.id || state.relationIds.includes(r.id)) continue;
        next.relationIds.push(r.id);
        const key = pair(type, row.id, other.id);
        if (have.has(key)) continue;
        const edge = directedDependencyEdge(type, row.id, other.id);
        if (edge && wouldCreateDependencyCycle(edges, edge)) {
          report.warnings.push({ issue: issue.identifier, reason: `Not linked as blocking ${r.relatedIssue.identifier}: the two would block each other` });
          continue;
        }
        if (edge) edges.push(edge);
        have.add(key);
        create.push({ orgId: ctx.orgId, sourceItemId: row.id, targetItemId: other.id, type, createdAt: new Date(issue.createdAt) });
      }
      report.relations.linksCreated += create.length;

      if (run.commit && (parentId !== undefined || next.relationIds.length > state.relationIds.length)) {
        await prisma.$transaction(async (tx) => {
          if (create.length) await tx.workItemLink.createMany({ data: create });
          await updateWorkItemsUnchecked(
            tx,
            [row.id],
            {
              ...(parentId !== undefined && { parentId }),
              sourceRecord: { ...(row.sourceRecord as unknown as Stored), import: next } as unknown as Prisma.InputJsonObject,
              updatedAt: row.updatedAt,
            },
            run.meta,
          );
        });
      }
    } catch (e) {
      logFailure("relations", issue.id, e);
      report.errors.push({ issue: issue.identifier, reason: message(e) });
    }
  }
}

/**
 * Each Linear project as a Markdown page in the project's files, and each of
 * its documents as another. The file name carries the Linear id, which is how a
 * second run knows it. A page is never rewritten: a file here is a copy someone
 * may be working from.
 */
async function importDocuments(run: Run): Promise<void> {
  const { ctx, body, report } = run;
  const pages = body.projects.flatMap((p) => [
    { filename: `linear-project-${p.id}.md`, title: p.name, text: projectPage(p) },
    ...p.documents.map((d) => ({ filename: `linear-document-${d.id}.md`, title: d.title, text: `# ${d.title}\n\n${d.content ?? ""}\n` })),
  ]);
  const have = new Set(
    run.projectId
      ? (await prisma.document.findMany({ where: { orgId: ctx.orgId, projectId: run.projectId, filename: { in: pages.map((p) => p.filename) } }, select: { filename: true } })).map((d) => d.filename)
      : [],
  );
  for (const page of pages) {
    if (have.has(page.filename)) {
      report.documents.existing++;
      continue;
    }
    have.add(page.filename);
    try {
      if (run.commit) {
        await ingestDocument({
          orgId: ctx.orgId, projectId: run.projectId, uploadedById: ctx.userId, filename: page.filename,
          contentType: "text/markdown", title: page.title || "Untitled", buffer: Buffer.from(page.text, "utf8"),
        });
      }
      report.documents.created++;
    } catch (e) {
      logFailure("document", page.filename, e);
      report.errors.push({ issue: page.filename, reason: message(e) });
    }
  }
}

