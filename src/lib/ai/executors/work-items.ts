import { prisma, prismaUnfiltered } from "@/lib/db/client";
import { Permission } from "@/lib/rbac/permissions";
import { storeEmbedding } from "@/lib/rag/embed";
import {
  applyWorkItemChange,
  assertAssigneesInOrg,
  assigneeSetData,
  type WorkItemPatch,
} from "@/lib/work-items/apply-change.server";
import { itemCreateRows } from "@/lib/work-items/create-access";
import { requireAccessForEach } from "@/lib/abac/require-access";
import { ProblemError } from "@/lib/openapi/problem";
import { runAfterCommit } from "@/lib/work-items/after-commit";
import { listTransitions } from "@/lib/workflow/engine.server";
import { TransitionError } from "@/lib/workflow/contract";
import { createWorkItemRow } from "@/lib/work-items/write.server";
import {
  directedDependencyEdge,
  wouldCreateDependencyCycle,
  type DirectedEdge,
} from "@/lib/work-items/dependency-graph";
import { Prisma, Priority, LinkType } from "@prisma/client";
import { z } from "zod";
import {
  assertPermission,
  assertProjectRead,
  assertProjectVisible,
  loadActorPermissions,
  loadAuthContext,
  serviceRefusal,
  type ToolContext,
} from "./_ctx";
import { teamFilter } from "./teams";
import { calendarDateInput, toCalendarNoonUTC } from "../date-input";
import { allocateTicketNumber, allocateSortOrder } from "@/lib/work-items/allocate";
import { isProjectMoved } from "@/lib/projects/moved.server";
import { intervalRequirementError } from "@/lib/work-items/interval-required.server";
import { foreignRef, refsError } from "@/lib/rbac/foreign-refs";
import { escapeLike } from "@/lib/query/like";
import { publishToOrg } from "@/lib/realtime/broker";

// ─── Schemas ─────────────────────────────────────────────────────────────

const createWorkItemSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().min(1).max(500),
  type: z.string().optional(),
  workItemTypeId: z.string().uuid().optional(),
  columnKey: z.string().optional(),
  description: z.string().optional(),
  priority: z.nativeEnum(Priority).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  intervalId: z.string().uuid().nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  storyPoints: z.number().int().min(0).nullable().optional(),
  dueDate: calendarDateInput.nullable().optional(),
  startDate: calendarDateInput.nullable().optional(),
});

const updateWorkItemSchema = z.object({
  itemId: z.string().uuid(),
  title: z.string().min(1).max(500).optional(),
  description: z.string().optional(),
  priority: z.nativeEnum(Priority).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  intervalId: z.string().uuid().nullable().optional(),
  columnKey: z.string().optional(),
  storyPoints: z.number().int().min(0).nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  dueDate: calendarDateInput.nullable().optional(),
  startDate: calendarDateInput.nullable().optional(),
  tags: z.array(z.string()).optional(),
});

export const deleteWorkItemSchema = z.object({
  itemId: z.string().uuid(),
});

const listWorkItemsSchema = z.object({
  projectId: z.string().uuid(),
  columnKey: z.string().optional(),
  assigneeId: z.string().uuid().optional(),
  createdById: z.string().uuid().optional(),
  type: z.string().optional(),
  search: z.string().optional(),
  parentId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
  // Strict: a string "false" is refused rather than read as true.
  includeArchived: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
});

// ─── Helpers ─────────────────────────────────────────────────────────────

/**
 * Self-referential assignee tokens. When the model (or a user) passes one of
 * these as `assigneeId`, resolve it to the INVOKING user's id so "assign a
 * ticket to me" works without the model knowing/echoing the uuid. Any other
 * string passes through untouched (and is then uuid-validated as before).
 */
const SELF_ASSIGNEE_TOKENS = new Set(["me", "@me", "self", "@self", "myself", "current user", "current_user"]);

function resolveSelfAssignee(
  input: Record<string, unknown>,
  userId: string
): Record<string, unknown> {
  const out = { ...input };
  // Both slots take the same tokens: "tickets I raised" is as natural an ask
  // as "tickets assigned to me", and the model should not have to know either
  // uuid to answer it.
  for (const key of ["assigneeId", "createdById"] as const) {
    const v = out[key];
    if (typeof v === "string" && SELF_ASSIGNEE_TOKENS.has(v.trim().toLowerCase())) {
      out[key] = userId;
    }
  }
  return out;
}

/**
 * Display names for a set of assignee ids, from THIS org's member directory.
 *
 * COSMOS-192: these executors only ever handed back the raw `assigneeId`, so
 * Cosmo's own report of what it had just done named a GUID ("assigned to
 * 4e62cb3e-…"). The stored id is correct — it simply had no name attached to
 * it. Resolve it the same way every UI surface does (`User.displayName`) and
 * return the name alongside the id.
 *
 * Scoped through OrgMember so an id from another tenant resolves to NOTHING
 * rather than naming a stranger, but UNFILTERED on the soft delete: an item
 * assigned to someone who has since left must keep naming them, or their whole
 * history reads as assigned to nobody. The org scope is what distinguishes the
 * two — a stranger stays unnameable, a former colleague does not. Selected
 * explicitly down to
 * `user.displayName` — never OrgMember.permissions, which is a decimal-string
 * permission mask and must not ride out in a tool result.
 *
 * EGRESS: a person's name is PII, so `assigneeName` is deliberately NOT added
 * to `EXPOSABLE_FIELDS` in egress/projection.ts — a withheld (gov) result keeps
 * dropping it by default-deny, exactly as it drops `title` today. Only the
 * commercial-unclassified path, which already shows the model this same
 * directory via `list_org_members`, ever sees it.
 */
async function assigneeNames(
  orgId: string,
  userIds: readonly string[]
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const members = await prismaUnfiltered.orgMember.findMany({
    where: { orgId, userId: { in: ids } },
    select: { userId: true, user: { select: { displayName: true } } },
  });
  return new Map(members.map((m) => [m.userId, m.user.displayName] as const));
}

/** One id → its display name, or null when the directory has no name for it. */
async function assigneeName(orgId: string, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  return (await assigneeNames(orgId, [userId])).get(userId) || null;
}

/**
 * Refuse an assignee who can't be given work in this org.
 *
 * A well-formed uuid that names nobody here is exactly how a ticket ended up
 * "assigned to a GUID": the scalar stored happily and every surface that tried
 * to put a name to it came up empty. Same `{error} | null` shape as the gates in
 * _ctx.ts, and the message names the lookup tool so the model can recover — it
 * does NOT echo the offending id back.
 *
 * The question is the routes' own (`assertAssigneesInOrg`): a member still in
 * the org, with an account that isn't deactivated. Not `assigneeNames`, which
 * answers a different one: it NAMES someone who has left, so their old tickets
 * keep saying who had them, and so it let the assistant assign new work to
 * them, which the create route refuses.
 *
 * It also keeps the assignee SET writable: `WorkItemAssignee.userId` is a real
 * foreign key, so an id belonging to no user would otherwise surface as a raw
 * driver error instead of an answer.
 */
async function assertAssigneeInOrg(
  orgId: string,
  assigneeId: string | null | undefined
): Promise<{ error: string } | null> {
  try {
    await assertAssigneesInOrg(prisma, orgId, [assigneeId]);
    return null;
  } catch (e) {
    if (!(e instanceof ProblemError && e.code === "assignee_not_in_org")) throw e;
    return {
      error:
        "That assigneeId is not a member of this organization. " +
        "Look the person up with list_org_members and pass their userId.",
    };
  }
}

/**
 * Resolve `type` (a short name like 'task' OR a full key like 'software.task'
 * OR a work-item-type UUID) to a concrete WorkItemType id for the given
 * project, honoring the project's template sector when present.
 *
 * Returns null when nothing matches — caller surfaces a friendly error.
 *
 * NOTE: this is sector-aware lookup (uses the project template's `sector`
 * prefix) but it deliberately does NOT carry over okr-dashboard's hardcoded
 * card-hierarchy auto-rules (no auto-creating "General" epics, no
 * auto-promoting stories to objectives).
 */
async function resolveWorkItemTypeId(
  orgId: string,
  projectId: string,
  typeOrId: string
): Promise<string | null> {
  // Already a uuid? Only this org's types or a shared one (the create API's
  // own reference rule), never another org's.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(typeOrId)) {
    if (!(await foreignRef(prisma, { orgId }, { workItemType: typeOrId }))) return typeOrId;
  }

  const normalized = typeOrId.trim().toLowerCase();

  // Sector-aware exact match
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { projectTemplateId: true },
  });
  let sector = "software";
  if (project?.projectTemplateId) {
    const tpl = await prisma.projectTemplate.findUnique({
      where: { id: project.projectTemplateId },
      select: { sector: true },
    });
    if (tpl?.sector) sector = tpl.sector;
  }

  const sectorMatch = await prisma.workItemType.findFirst({
    where: {
      isBuiltIn: true,
      key: normalized.includes(".") ? normalized : `${sector}.${normalized}`,
    },
    select: { id: true },
  });
  if (sectorMatch) return sectorMatch.id;

  // Fallback: any builtin type ending in `.${normalized}`
  const fallback = await prisma.workItemType.findFirst({
    where: { isBuiltIn: true, key: { endsWith: escapeLike(`.${normalized}`) } },
    select: { id: true },
  });
  return fallback?.id ?? null;
}

// ─── Executors ───────────────────────────────────────────────────────────

export async function createWorkItem(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.ITEM_CREATE);
  if (denied) return denied;

  input = resolveSelfAssignee(input, ctx.userId);
  const parsed = createWorkItemSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const data = parsed.data;

  const project = await prisma.project.findFirst({
    where: { id: data.projectId, orgId: ctx.orgId },
    select: { id: true },
  });
  if (!project) return { error: "Project not found" };

  // Creating a ticket in a project you cannot open plants work in someone
  // else's board and confirms the project exists.
  const outOfScope = await assertProjectVisible(ctx, data.projectId);
  if (outOfScope) return outOfScope;

  // The create route's own question, about the same set the item is written
  // with: ITEM_CREATE and any deny policy, once for each person it will be
  // assigned to (one row with no assignee when there is nobody).
  const assigneeIds = data.assigneeId ? [data.assigneeId] : [];
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  try {
    await requireAccessForEach(auth, "ITEM_CREATE", itemCreateRows(ctx.userId, data.projectId, assigneeIds));
  } catch (e) {
    const refusal = serviceRefusal(e);
    if (refusal) return refusal;
    throw e;
  }

  // A project whose tickets moved takes no new ones: said here, before the
  // parent and sprint checks, so the answer is "moved" and not one of theirs.
  // Written out, not imported: the withheld-result list reads constants only
  // (refusal.arch.test.ts); src/lib/projects/moved.test.ts keeps it equal to
  // PROJECT_MOVED_TEXT.
  if (await isProjectMoved(prisma, { orgId: ctx.orgId, projectId: data.projectId })) {
    return { error: "This project moved to another project. Its old ticket ids still work." };
  }

  const strangerAssignee = await assertAssigneeInOrg(ctx.orgId, data.assigneeId);
  if (strangerAssignee) return strangerAssignee;

  // The same rule as the create API: the parent and interval must be this
  // project's, the type this org's or a built-in one.
  const foreignRow = await refsError(
    { orgId: ctx.orgId, projectId: data.projectId },
    { workItem: data.parentId, interval: data.intervalId, workItemType: data.workItemTypeId },
  );
  if (foreignRow) return { error: foreignRow };

  let resolvedTypeId = data.workItemTypeId ?? null;
  if (!resolvedTypeId) {
    resolvedTypeId = await resolveWorkItemTypeId(
      ctx.orgId,
      data.projectId,
      data.type ?? "task"
    );
    if (!resolvedTypeId) {
      return { error: `No work item type found for "${data.type ?? "task"}"` };
    }
  }

  // Same rule as the create API (COSMOS-205): the model gets the reason back
  // and can ask which sprint or PI the story belongs in.
  const needsInterval = await intervalRequirementError({
    projectId: data.projectId,
    workItemTypeId: resolvedTypeId,
    intervalId: data.intervalId,
  });
  if (needsInterval) return { error: needsInterval };

  const columnKey = data.columnKey ?? "todo";

  // A move that lands after the check above is refused by the allocator; the
  // Teams form shows the returned `error`, so it gets the same text. Any other
  // failure is thrown, as before.
  let item;
  try {
    item = await prisma.$transaction(async (tx) => {
      const ticketNumber = await allocateTicketNumber(tx, {
        orgId: ctx.orgId,
        projectId: data.projectId,
      });

      const sortOrder = await allocateSortOrder(tx, {
        orgId: ctx.orgId,
        projectId: data.projectId,
        columnKey,
      });

      const created = await createWorkItemRow(tx, {
        data: {
          orgId: ctx.orgId,
          projectId: data.projectId,
          workItemTypeId: resolvedTypeId!,
          title: data.title,
          description: data.description ?? "",
          columnKey,
          // Multi-assign: the SET (`WorkItemAssignee`) is what the ticket's
          // Assignees control reads, and it is what the REST create route writes.
          // Setting only the legacy scalar left that set empty, so a ticket Cosmo
          // had just assigned opened on "Unassigned" (COSMOS-192). Written as the
          // route writes it, from the set the check above asked about.
          ...assigneeSetData(assigneeIds),
          priority: data.priority ?? Priority.MEDIUM,
          intervalId: data.intervalId ?? null,
          parentId: data.parentId ?? null,
          ticketNumber,
          storyPoints: data.storyPoints ?? null,
          dueDate: toCalendarNoonUTC(data.dueDate),
          startDate: toCalendarNoonUTC(data.startDate),
          sortOrder,
          columnEnteredAt: new Date(),
          createdById: ctx.userId,
        },
      }, { actorId: ctx.userId, source: "AI" });

      await tx.activity.create({
        data: {
          orgId: ctx.orgId,
          workItemId: created.id,
          userId: ctx.userId,
          action: "created",
        },
      });

      return created;
    });
  } catch (e) {
    if (e instanceof ProblemError && e.code === "project_moved") {
      return { error: "This project moved to another project. Its old ticket ids still work." };
    }
    throw e;
  }

  // RAG: embed-on-write. Runs AFTER the row is committed; best-effort.
  await storeEmbedding("work_items", item.id, `${item.title}\n${item.description}`).catch(() => {
    /* best-effort */
  });

  return {
    created: true,
    id: item.id,
    ticketNumber: item.ticketNumber,
    title: item.title,
    columnKey: item.columnKey,
    workItemTypeId: item.workItemTypeId,
    assigneeId: item.assigneeId,
    assigneeName: await assigneeName(ctx.orgId, item.assigneeId),
  };
}

export async function updateWorkItem(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.ITEM_UPDATE);
  if (denied) return denied;

  input = resolveSelfAssignee(input, ctx.userId);
  const parsed = updateWorkItemSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const data = parsed.data;

  const existing = await prisma.workItem.findFirst({
    where: { id: data.itemId, orgId: ctx.orgId },
  });
  if (!existing) return { error: "Work item not found" };

  // The org check above only proves the row EXISTS. Its project may be
  // team-scoped and closed to this actor — see _ctx.ts. Same message either
  // way, so a refusal never confirms the row is real.
  const outOfScope = await assertProjectRead(ctx, existing.projectId, "ITEM_UPDATE");
  if (outOfScope) return { error: "Work item not found" };

  const strangerAssignee = await assertAssigneeInOrg(ctx.orgId, data.assigneeId);
  if (strangerAssignee) return strangerAssignee;

  // As the PUT route: a parent and an interval must be this item's project's.
  const foreignRow = await refsError(
    { orgId: ctx.orgId, projectId: existing.projectId },
    { workItem: data.parentId, interval: data.intervalId },
  );
  if (foreignRow) return { error: foreignRow };

  // Dates are calendar days for the assistant: stored at noon UTC, as the
  // create path stores them, then written like any other edit.
  const toIso = (d: string | null | undefined) =>
    d === undefined ? undefined : (toCalendarNoonUTC(d)?.toISOString() ?? null);
  const patch: WorkItemPatch = {
    title: data.title,
    description: data.description,
    priority: data.priority,
    assigneeId: data.assigneeId,
    intervalId: data.intervalId,
    parentId: data.parentId,
    storyPoints: data.storyPoints,
    dueDate: toIso(data.dueDate),
    startDate: toIso(data.startDate),
    tags: data.tags,
    columnKey: data.columnKey,
  };
  for (const k of Object.keys(patch) as (keyof WorkItemPatch)[]) {
    if (patch[k] === undefined) delete patch[k];
  }

  // The same writer as the PUT route: done/started follow the destination
  // status's CATEGORY, the move is recorded in history, tags go through the
  // label catalogue, and the edit is audited and published like any other.
  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      const change = await applyWorkItemChange(tx, {
        actorId: ctx.userId,
        orgId: ctx.orgId,
        projectId: existing.projectId,
        itemIds: [existing.id],
        patch,
        source: "AI",
        actor: ctx.auth,
      });
      const item = await tx.workItem.findUniqueOrThrow({ where: { id: existing.id } });
      return { item, effects: change.effects };
    });
  } catch (e) {
    // The workflow's refusal, as the model can act on it: what blocked the
    // move and, for missing input, which fields to ask for (list_transitions
    // shows the rest).
    if (e instanceof TransitionError) return transitionRefusal(e);
    throw e;
  }
  const { item, effects } = result;
  await runAfterCommit(effects);

  return {
    updated: true,
    id: item.id,
    ticketNumber: item.ticketNumber,
    title: item.title,
    columnKey: item.columnKey,
    assigneeId: item.assigneeId,
    assigneeName: await assigneeName(ctx.orgId, item.assigneeId),
  };
}

/**
 * A workflow refusal as the assistant sees it: the code to branch on, which
 * transition, the fields to ask for, the kinds of check that failed. Not the
 * messages: a check's message can quote item content (a sub-item's title), and
 * the model is told what to ask, not shown what the item holds.
 */
function transitionRefusal(e: TransitionError) {
  const b = e.body;
  return {
    error: TRANSITION_REFUSALS[b.code],
    code: b.code,
    ...(b.transition && { transitionId: b.transition.id }),
    ...(b.fields && { fields: b.fields.map((f) => ({ field: f.field, required: f.required, ...(f.options && { options: f.options.map((o) => o.value) }) })) }),
    ...(b.reasons && { failedChecks: b.reasons.map((r) => r.validator) }),
    ...(b.candidates && { candidates: b.candidates.map((c) => c.id) }),
  };
}

const TRANSITION_REFUSALS: Record<TransitionError["body"]["code"], string> = {
  transition_not_allowed: "The workflow has no way to that status from where the item is. Call list_transitions.",
  transition_ambiguous: "Several transitions lead there; call transition_item with one of the candidates.",
  transition_forbidden: "This user may not take that transition.",
  transition_invalid: "The transition's checks failed; tell the user which checks (failedChecks) and stop.",
  transition_input_required: "The transition needs input: ask the user for the listed fields, then call transition_item with them.",
  type_change_needs_status: "The new type's workflow doesn't have the item's status.",
};

async function itemForTransitions(itemId: unknown, ctx: ToolContext) {
  if (typeof itemId !== "string") return { error: "itemId is required" } as const;
  const item = await prisma.workItem.findFirst({ where: { id: itemId, orgId: ctx.orgId } });
  if (!item) return { error: "Work item not found" } as const;
  const outOfScope = await assertProjectRead(ctx, item.projectId, "ITEM_UPDATE");
  if (outOfScope) return { error: "Work item not found" } as const;
  return { item } as const;
}

/** The transitions the user may take on an item, with what each asks for. */
export async function listTransitionsForItem(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.ITEM_UPDATE);
  if (denied) return denied;
  const found = await itemForTransitions(input.itemId, ctx);
  if ("error" in found) return found;
  const transitions = await prisma.$transaction((tx) =>
    listTransitions(tx, { orgId: ctx.orgId, projectId: found.item.projectId, actor: ctx.auth, item: found.item }),
  );
  return {
    itemId: found.item.id,
    transitions: transitions.map((t) => ({
      id: t.id,
      name: t.name,
      to: t.to,
      toCategory: t.toCategory,
      requiresInput: t.input.some((f) => f.required),
      input: t.input.map((f) => ({ field: f.field, required: f.required, ...(f.options && { options: f.options.map((o) => o.value) }) })),
    })),
  };
}

const transitionItemSchema = z.object({
  itemId: z.string().uuid(),
  transitionId: z.string().min(1).max(64),
  input: z.record(z.string().max(120), z.unknown()).optional(),
});

/** Take a named transition, with the input it asked for. */
export async function transitionItem(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.ITEM_UPDATE);
  if (denied) return denied;
  const parsed = transitionItemSchema.safeParse(input);
  if (!parsed.success) return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  const found = await itemForTransitions(parsed.data.itemId, ctx);
  if ("error" in found) return found;
  const { item: existing } = found;

  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      // Only a transition this user is offered: hidden and restricted ones are not.
      const offered = await listTransitions(tx, { orgId: ctx.orgId, projectId: existing.projectId, actor: ctx.auth, item: existing });
      const t = offered.find((o) => o.id === parsed.data.transitionId);
      if (!t) throw new TransitionError({ error: "That transition isn't available.", code: "transition_not_allowed" });
      const change = await applyWorkItemChange(tx, {
        actorId: ctx.userId,
        orgId: ctx.orgId,
        projectId: existing.projectId,
        itemIds: [existing.id],
        patch: { columnKey: t.to },
        source: "AI",
        actor: ctx.auth,
        transition: { id: t.id, input: parsed.data.input },
      });
      const item = await tx.workItem.findUniqueOrThrow({ where: { id: existing.id } });
      return { item, effects: change.effects };
    });
  } catch (e) {
    if (e instanceof TransitionError) return transitionRefusal(e);
    throw e;
  }
  await runAfterCommit(result.effects);
  return {
    updated: true,
    id: result.item.id,
    ticketNumber: result.item.ticketNumber,
    title: result.item.title,
    columnKey: result.item.columnKey,
    assigneeId: result.item.assigneeId,
    completedAt: result.item.completedAt,
  };
}

const archiveWorkItemSchema = z.object({
  itemId: z.string().uuid(),
  /** Omitted means archive; `false` restores. */
  archived: z.boolean().optional(),
});

/**
 * Archive a work item, or restore it.
 *
 * The reversible counterpart to deleting: the row stays, its history stays,
 * and it drops out of the active lists. It runs through `applyWorkItemChange`
 * like every other edit, so the change is recorded, audited and published the
 * same way — archiving is an UPDATE, which is why it needs only ITEM_UPDATE
 * and is open to a member.
 */
export async function archiveWorkItem(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.ITEM_UPDATE);
  if (denied) return denied;

  const parsed = archiveWorkItemSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const { itemId, archived = true } = parsed.data;

  const existing = await prisma.workItem.findFirst({
    where: { id: itemId, orgId: ctx.orgId },
    select: { id: true, title: true, ticketNumber: true, projectId: true },
  });
  if (!existing) return { error: "Work item not found" };

  // Existence in the org is not access: the project may be team-scoped and
  // closed to this actor. Same message either way, so a refusal never
  // confirms the row is real.
  const outOfScope = await assertProjectRead(ctx, existing.projectId, "ITEM_UPDATE");
  if (outOfScope) return { error: "Work item not found" };

  const change = await prisma.$transaction(async (tx) =>
    applyWorkItemChange(tx, {
      actorId: ctx.userId,
      orgId: ctx.orgId,
      projectId: existing.projectId,
      itemIds: [existing.id],
      patch: { archivedAt: archived ? new Date().toISOString() : null },
      source: "AI",
      actor: ctx.auth,
    }),
  );
  await runAfterCommit(change.effects);

  return {
    id: existing.id,
    ticketNumber: existing.ticketNumber,
    title: existing.title,
    archived,
  };
}

/**
 * Destroying a ticket takes an OWNER or an ADMIN — the permission bit alone is
 * not enough.
 *
 * `ITEM_DELETE` is an ADMIN bit by default, but a WORK ROLE can widen it onto
 * a MEMBER, and a member who may delete in the app should still not have the
 * assistant do it on a sentence. Deletion is the one action here with no undo:
 * `archive_work_item` is the reversible way to clear things away, and it is
 * what the model is pointed at.
 */
async function assertOwnerOrAdmin(ctx: ToolContext): Promise<{ error: string } | null> {
  const actor = await loadActorPermissions(ctx);
  if (!actor) return { error: "Insufficient permissions" };
  if (actor.orgRole !== "OWNER" && actor.orgRole !== "ADMIN") {
    return {
      error:
        "Deleting a work item takes an owner or an admin. Archive it instead with " +
        "archive_work_item, which hides it without destroying it and can be undone.",
    };
  }
  return null;
}

export async function deleteWorkItem(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.ITEM_DELETE);
  if (denied) return denied;
  const notAdmin = await assertOwnerOrAdmin(ctx);
  if (notAdmin) return notAdmin;

  const parsed = deleteWorkItemSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }

  const existing = await prisma.workItem.findFirst({
    where: { id: parsed.data.itemId, orgId: ctx.orgId },
    select: { id: true, title: true, ticketNumber: true, projectId: true },
  });
  if (!existing) return { error: "Work item not found" };

  // The org check above only proves the row EXISTS. Its project may be
  // team-scoped and closed to this actor — see _ctx.ts. Same message either
  // way, so a refusal never confirms the row is real.
  const outOfScope = await assertProjectRead(ctx, existing.projectId, "ITEM_DELETE");
  if (outOfScope) return { error: "Work item not found" };

  await prisma.workItem.delete({ where: { id: existing.id } });
  // Tell open boards, as the app's route does. The delete is done: a
  // live-update error never fails the tool.
  try {
    publishToOrg(ctx.orgId, "work-item.deleted", {
      id: existing.id,
      projectId: existing.projectId,
      ticketNumber: existing.ticketNumber,
    });
  } catch {
    /* boards catch up on their next refresh */
  }
  return { deleted: true, id: existing.id, ticketNumber: existing.ticketNumber, title: existing.title };
}

const getWorkItemSchema = z.object({ itemId: z.string().uuid() });

/**
 * May this caller read this work item, as `get_work_item` decides it: ITEM_READ,
 * the row in this org, then its project's read gate. Returns the row with the
 * caller's `select`, or the refusal `get_work_item` answers with ("not found"
 * for missing and hidden alike). Shared with the assistant's page context
 * (`lib/ai/page-context.ts`), so the two can never disagree.
 */
export async function readableWorkItem<S extends Prisma.WorkItemSelect & { projectId: true }>(
  ctx: ToolContext,
  itemId: string,
  select: S,
): Promise<{ error: string } | { item: Prisma.WorkItemGetPayload<{ select: S }> }> {
  const denied = await assertPermission(ctx, Permission.ITEM_READ);
  if (denied) return denied;
  const item = (await prisma.workItem.findFirst({
    where: { id: itemId, orgId: ctx.orgId },
    select,
  })) as Prisma.WorkItemGetPayload<{ select: S }> | null;
  if (!item) return { error: "Work item not found" };

  // Existing in the org is NOT access: the project may be team-scoped and
  // closed to this actor. Same message either way, so a refusal never confirms
  // the row is real — `deleteWorkItem` above takes the same care.
  const outOfScope = await assertProjectRead(ctx, (item as { projectId: string }).projectId, "ITEM_READ");
  if (outOfScope) return { error: "Work item not found" };
  return { item };
}

/**
 * ONE work item, in full — the read the agent did not have.
 *
 * Every existing read projection omits `description`: `listWorkItems` selects
 * 14 structural fields and not that one, `queryWorkItems` the same, and
 * `SEARCH_FIELDS` offers nine of which none is the body. So Cosmo could WRITE a
 * description (createWorkItem does, and storeEmbedding indexes it for semantic
 * search) and never read one back. Asked "what does ACME-123 say", the most it
 * had was a 240-character search snippet.
 *
 * Deliberately a separate tool rather than a wider `listWorkItems`: a full body
 * times fifty rows is how a list answer stops fitting, and "read me this one"
 * is a different question from "which ones match".
 *
 * EGRESS: `description` is content, so it is correctly ABSENT from
 * `EXPOSABLE_FIELDS` in egress/projection.ts and drops by default-deny on a
 * withheld (gov) result, exactly as `title` does. Do not add it there.
 */
export async function getWorkItem(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.ITEM_READ);
  if (denied) return denied;

  const parsed = getWorkItemSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }

  const found = await readableWorkItem(ctx, parsed.data.itemId, {
    id: true, ticketNumber: true, title: true, description: true,
    columnKey: true, priority: true, assigneeId: true, createdById: true,
    intervalId: true, parentId: true, teamId: true, storyPoints: true,
    startDate: true, dueDate: true, completedAt: true, workItemTypeId: true,
    tags: true, archivedAt: true, projectId: true,
    createdAt: true, updatedAt: true,
  });
  if ("error" in found) return found;
  const item = found.item;

  const names = await assigneeNames(
    ctx.orgId,
    [item.assigneeId, item.createdById].filter((v): v is string => !!v),
  );
  const { createdById, ...rest } = item;
  return {
    ...rest,
    reporterId: createdById,
    assigneeName: item.assigneeId ? (names.get(item.assigneeId) ?? null) : null,
    reporterName: names.get(createdById) ?? null,
    archived: item.archivedAt !== null,
  };
}

/**
 * The refusal a ticket list gives for a moved project, or null. Call it AFTER
 * reading the tickets: the move script moves the tickets and writes the marker
 * in one commit, so a list that came back empty because of the move always
 * sees the marker. Text written out for the withheld-result list (see
 * createWorkItem).
 */
export async function movedListRefusal(orgId: string, projectId: string): Promise<{ error: string } | null> {
  if (!(await isProjectMoved(prisma, { orgId, projectId }))) return null;
  return { error: "This project moved to another project. Its old ticket ids still work." };
}

export async function listWorkItems(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  const denied = await assertPermission(ctx, Permission.ITEM_READ);
  if (denied) return denied;

  // Listing takes the same self-tokens the writes do, so "the tickets I
  // raised" resolves without the model knowing its own uuid.
  const parsed = listWorkItemsSchema.safeParse(resolveSelfAssignee(input, ctx.userId));
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const data = parsed.data;

  // The projectId comes from the caller and only narrowed the query — it never
  // established that this actor may open that project.
  const outOfScope = await assertProjectRead(ctx, data.projectId, "ITEM_READ");
  if (outOfScope) return outOfScope;

  const where: Prisma.WorkItemWhereInput = {
    orgId: ctx.orgId,
    projectId: data.projectId,
  };
  // Archived items are out of the way, as on the board, unless asked for (USMCPO-84).
  if (!data.includeArchived) where.archivedAt = null;
  if (data.columnKey) where.columnKey = data.columnKey;
  if (data.assigneeId) where.assigneeId = data.assigneeId;
  if (data.createdById) where.createdById = data.createdById;
  if (data.search) where.title = { contains: escapeLike(data.search), mode: "insensitive" };
  if (data.parentId) where.parentId = data.parentId;
  // A moved project says so rather than listing nothing. Checked before each
  // early answer below, and after the tickets are read (see movedListRefusal).
  if (data.teamId) {
    const team = await teamFilter(ctx.orgId, data.teamId, [data.projectId]);
    if ("error" in team) return (await movedListRefusal(ctx.orgId, data.projectId)) ?? team;
    // Appended, not assigned, so a later AND clause added above can't be lost.
    const and = where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : [];
    where.AND = [...and, team.where];
  }

  if (data.type) {
    const typeId = await resolveWorkItemTypeId(ctx.orgId, data.projectId, data.type);
    if (typeId) where.workItemTypeId = typeId;
    // unresolved type → no results (don't 500)
    else return (await movedListRefusal(ctx.orgId, data.projectId)) ?? { count: 0, items: [] };
  }

  const limit = Math.min(data.limit ?? 50, 100);

  const items = await prisma.workItem.findMany({
    where,
    take: limit,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    select: {
      id: true,
      ticketNumber: true,
      title: true,
      columnKey: true,
      priority: true,
      assigneeId: true,
      createdById: true,
      intervalId: true,
      parentId: true,
      teamId: true,
      storyPoints: true,
      dueDate: true,
      workItemTypeId: true,
      tags: true,
      archivedAt: true,
    },
  });
  const moved = await movedListRefusal(ctx.orgId, data.projectId);
  if (moved) return moved;

  // Name every assignee in one directory lookup, so a listing reads "Ryan
  // Beatty" rather than the id the model would otherwise have to echo.
  // One directory lookup covers both slots, so a listing reads "Ryan Beatty"
  // rather than the id the model would otherwise have to echo.
  const names = await assigneeNames(ctx.orgId, [
    ...items.map((i) => i.assigneeId).filter((id): id is string => id !== null),
    ...items.map((i) => i.createdById),
  ]);

  return {
    count: items.length,
    items: items.map(({ createdById, archivedAt, ...i }) => ({
      ...i,
      // A flag, never the date. `!= null`: a row without the field is not archived.
      archived: archivedAt != null,
      assigneeName: i.assigneeId ? (names.get(i.assigneeId) ?? null) : null,
      reporterId: createdById,
      reporterName: names.get(createdById) ?? null,
    })),
  };
}

// ─── Work-item dependency links ────────────────────────────────────────────
// Directed edges between two work items in the SAME project. Mirrors
// `api/v1/orgs/[orgId]/projects/[projectId]/work-item-links/…`.

function linkInvalid(error: z.ZodError): { error: string } {
  return { error: `Invalid input: ${error.issues.map((i) => i.message).join("; ")}` };
}

// The old `projectInOrgWi` helper asked whether a project EXISTS in the org, which is
// true of one the caller may not open — a project with `teamScopedAccess` is
// restricted to its members. Replaced by `assertProjectRead`, which forwards to
// the same `requireProjectRead` the HTTP routes use. See _ctx.ts.

const listItemLinksSchema = z.object({
  projectId: z.string().uuid(),
  itemId: z.string().uuid().optional(),
  limit: z.number().int().positive().optional(),
});

export async function listItemLinks(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.ITEM_READ);
  if (denied) return denied;

  const parsed = listItemLinksSchema.safeParse(input);
  if (!parsed.success) return linkInvalid(parsed.error);
  const { projectId, itemId, limit } = parsed.data;

  const outOfScope = await assertProjectRead(ctx, projectId, "ITEM_READ");
  if (outOfScope) return outOfScope;

  const links = await prisma.workItemLink.findMany({
    where: {
      orgId: ctx.orgId,
      sourceItem: { projectId },
      ...(itemId ? { OR: [{ sourceItemId: itemId }, { targetItemId: itemId }] } : {}),
    },
    take: Math.min(limit ?? 100, 200),
    orderBy: { createdAt: "asc" },
    select: {
      id: true, type: true, sourceItemId: true, targetItemId: true, createdAt: true,
      sourceItem: { select: { ticketNumber: true, title: true } },
      targetItem: { select: { ticketNumber: true, title: true } },
    },
  });

  return {
    count: links.length,
    links: links.map((l) => ({
      id: l.id,
      type: l.type,
      sourceItemId: l.sourceItemId,
      targetItemId: l.targetItemId,
      sourceTicketNumber: l.sourceItem.ticketNumber,
      sourceTitle: l.sourceItem.title,
      targetTicketNumber: l.targetItem.ticketNumber,
      targetTitle: l.targetItem.title,
      createdAt: l.createdAt,
    })),
  };
}

const linkItemsSchema = z.object({
  projectId: z.string().uuid(),
  fromId: z.string().uuid(),
  toId: z.string().uuid(),
  type: z.nativeEnum(LinkType),
});

export async function linkItems(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.ITEM_UPDATE);
  if (denied) return denied;

  const parsed = linkItemsSchema.safeParse(input);
  if (!parsed.success) return linkInvalid(parsed.error);
  const { projectId, fromId, toId, type } = parsed.data;

  if (fromId === toId) return { error: "A work item cannot link to itself" };
  const outOfScope = await assertProjectRead(ctx, projectId, "ITEM_READ");
  if (outOfScope) return outOfScope;

  // BOTH ends must be work items in THIS org+project (no cross-project edges).
  const ends = await prisma.workItem.findMany({
    where: { id: { in: [fromId, toId] }, orgId: ctx.orgId, projectId },
    select: { id: true, projectId: true },
  });
  if (ends.length !== 2) return { error: "Both items must be in this project" };

  // Same invalid-state guard as the REST route: reject an exact duplicate link
  // or a directed link that would form a circular dependency. Keeps the
  // no-intervals invariant true no matter who creates the link (UI or Cosmo).
  const existingLinks = await prisma.workItemLink.findMany({
    where: { orgId: ctx.orgId, sourceItem: { projectId } },
    select: { type: true, sourceItemId: true, targetItemId: true },
  });
  if (
    existingLinks.some(
      (l) => l.sourceItemId === fromId && l.targetItemId === toId && l.type === type,
    )
  ) {
    return { error: "These items are already linked with that relationship." };
  }
  const candidate = directedDependencyEdge(type, fromId, toId);
  if (candidate) {
    const edges = existingLinks
      .map((l) => directedDependencyEdge(l.type, l.sourceItemId, l.targetItemId))
      .filter((e): e is DirectedEdge => e !== null);
    if (wouldCreateDependencyCycle(edges, candidate)) {
      return {
        error:
          "This link would create a circular dependency — the two items would each depend on the other.",
      };
    }
  }

  const link = await prisma.workItemLink.create({
    data: { orgId: ctx.orgId, sourceItemId: fromId, targetItemId: toId, type },
    select: { id: true, type: true, sourceItemId: true, targetItemId: true, createdAt: true },
  });
  // The row's project id, not the input's: listeners compare it as exact text.
  try {
    publishToOrg(ctx.orgId, "work-item-link.created", { projectId: ends[0].projectId, link });
  } catch {
    /* the link is made; boards catch up on their next refresh */
  }
  return { created: true, id: link.id, link };
}

export const unlinkItemsSchema = z.object({
  projectId: z.string().uuid(),
  linkId: z.string().uuid(),
});

export async function unlinkItems(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.ITEM_UPDATE);
  if (denied) return denied;

  const parsed = unlinkItemsSchema.safeParse(input);
  if (!parsed.success) return linkInvalid(parsed.error);
  const { projectId, linkId } = parsed.data;

  // The `projectId` below narrows the lookup but is supplied by the CALLER, so
  // it constrains which link is found without establishing that the actor may
  // touch that project. Team scoping has to be checked separately.
  const outOfScope = await assertProjectRead(ctx, projectId, "ITEM_UPDATE");
  if (outOfScope) return { error: "Link not found" };

  // Scope the link to this org + project (via its source item's project).
  const existing = await prisma.workItemLink.findFirst({
    where: { id: linkId, orgId: ctx.orgId, sourceItem: { projectId } },
    select: { id: true, sourceItem: { select: { projectId: true } } },
  });
  if (!existing) return { error: "Link not found" };

  await prisma.workItemLink.delete({ where: { id: existing.id } });
  try {
    publishToOrg(ctx.orgId, "work-item-link.deleted", { projectId: existing.sourceItem.projectId, linkId: existing.id });
  } catch {
    /* the link is gone; boards catch up on their next refresh */
  }
  return { deleted: true, id: existing.id };
}
