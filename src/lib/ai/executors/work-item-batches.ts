/**
 * `draft_work_item_batch`: Cosmo writes a plan of many work items as a DRAFT
 * for the user to review on its page. It creates no work items; only the
 * user's Create click on the draft page does (a browser request, never a tool).
 *
 * Every refusal is a fixed text, returned before or instead of the batch
 * service's own errors, so the model (and a withheld-egress run, through
 * VERBATIM_REFUSALS) always learns the real reason. The service re-runs its
 * own gate; a refusal there can only come from a change between steps and
 * stays the internal-failure text.
 */
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { Permission } from "@/lib/rbac/permissions";
import { ProblemError } from "@/lib/openapi/problem";
import { isUuid } from "@/lib/ids";
import { refsError } from "@/lib/rbac/foreign-refs";
import { rateLimit } from "@/lib/rate-limit/bucket";
import {
  BATCH_MAX_STORED_BYTES,
  BatchRowDraft,
  DRAFT_CHUNK_MAX,
} from "@/lib/openapi/schemas/work-item-batch";
import {
  appendBatchRows,
  createBatch,
  TOO_MANY_DRAFTS,
  type AppendMiss,
  type BatchDetail,
} from "@/lib/work-items/batch/drafts.server";
import {
  assertAccess,
  assertPermission,
  assertProjectRead,
  loadAuthContext,
  type ToolContext,
} from "./_ctx";

/** How many titles the chat card lists. */
const CARD_TITLES = 10;

/**
 * A NUL, or half of a UTF-16 pair: Postgres refuses both in jsonb, so a row
 * holding one could never be saved.
 */
const UNSAVABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function hasUnsavableText(value: unknown): boolean {
  if (typeof value === "string") return UNSAVABLE.test(value);
  if (Array.isArray(value)) return value.some(hasUnsavableText);
  if (value !== null && typeof value === "object") return Object.values(value).some(hasUnsavableText);
  return false;
}

const draftSchema = z
  .object({
    projectId: z.string().uuid(),
    piIntervalId: z.string().uuid().optional(),
    batchId: z.string().uuid().optional(),
    revision: z.number().int().min(0).optional(),
    rows: z.array(BatchRowDraft).min(1).max(DRAFT_CHUNK_MAX),
  })
  .strict()
  .refine((d) => (d.batchId === undefined) === (d.revision === undefined), {
    message: "Give batchId and revision together (both from the previous call), or neither to start a new draft",
  })
  .refine((d) => !(d.batchId && d.piIntervalId), {
    message: "piIntervalId is set only when the draft is started; leave it out when adding rows",
  });

/** The append service's miss, in the words the model reads. */
function appendRefusal(miss: AppendMiss): { error: string } {
  switch (miss) {
    case "not_found":
      return { error: "Draft not found. Start a new draft without batchId. Nothing was saved." };
    case "closed":
      return { error: "That draft was already created or discarded. Start a new draft. Nothing was saved." };
    case "changed":
      return { error: "That revision is not the draft's current one. Use the revision from your latest result for this draft. If you did, the draft was changed on its page: ask the user to finish it there. Nothing was saved." };
    case "clash":
      return { error: "A tempId in these rows repeats, or is already in the draft. Use new tempIds. Nothing was saved." };
    case "rows":
      return { error: "A draft can hold at most 250 items. Start a second draft for the rest. Nothing was saved." };
    case "size":
      return { error: "The draft would be too large (over 1.5 MB). Shorten the descriptions or start a second draft. Nothing was saved." };
  }
}

/** What the model and the chat card get. Under withheld egress `card` reaches the model as `{}`. */
function draftResult(batch: BatchDetail, projectKey: string) {
  const typeName = new Map(batch.refs.types.map((t) => [t.id, t.name]));
  const groups: { type: string; titles: string[] }[] = [];
  for (const row of batch.rows.slice(0, CARD_TITLES)) {
    const type = (row.workItemTypeId && typeName.get(row.workItemTypeId)) || row.typeName || "Item";
    const title = row.title?.trim() || "(no title)";
    const group = groups.find((g) => g.type === type);
    if (group) group.titles.push(title);
    else groups.push({ type, titles: [title] });
  }
  return {
    batchId: batch.id,
    revision: batch.revision,
    rowCount: batch.rows.length,
    problemCount: batch.findings.length,
    card: { projectKey, groups },
  };
}

export async function draftWorkItemBatch(
  input: Record<string, unknown>,
  ctx: ToolContext & { conversationId?: string },
) {
  // (1) The permission, before any input is read.
  const denied = await assertPermission(ctx, Permission.ITEM_CREATE);
  if (denied) return denied;
  // (2) Drafts are made in the browser only.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  if (auth.isApiKey) {
    return { error: "Drafting a plan works only in the app, not with an API key. Nothing was saved." };
  }
  // A draft belongs to the assistant conversation that made it.
  const conversationId = ctx.conversationId;
  if (!isUuid(conversationId)) {
    return { error: "Drafting a plan works only in the assistant panel. Nothing was saved." };
  }

  // (3) The input.
  const parsed = draftSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const data = parsed.data;
  const tempIds = data.rows.map((r) => r.tempId);
  if (new Set(tempIds).size !== tempIds.length) return appendRefusal("clash");
  if (hasUnsavableText(data.rows)) {
    return { error: "A row holds a character that can't be saved (a NUL or a broken Unicode character). Remove it and send the rows again. Nothing was saved." };
  }

  // (4) The rate limit, one bucket for new drafts and one for appends.
  const appending = data.batchId !== undefined;
  const limit = appending
    ? rateLimit(`draft-append:${ctx.userId}`, { capacity: 30, refillPerSecond: 0.5 })
    : rateLimit(`draft-create:${ctx.userId}`, { capacity: 5, refillPerSecond: 5 / 60 });
  if (!limit.allowed) {
    return { error: "Too many draft calls in a minute. Wait a minute, then try again. Nothing was saved." };
  }

  // (5) A project the user can open, and not archived: the draft page's own test.
  const unreadable = await assertProjectRead(ctx, data.projectId, "PROJECT_READ");
  if (unreadable) return unreadable;
  const project = await prisma.project.findFirst({
    where: { id: data.projectId, orgId: ctx.orgId, archived: false },
    select: { key: true },
  });
  if (!project) return { error: "Project not found" };

  // (6) The create route's own question about an item by this user.
  const forbidden = await assertAccess(ctx, "ITEM_CREATE", {
    createdById: ctx.userId,
    assigneeId: null,
    projectId: data.projectId,
  });
  if (forbidden) return forbidden;

  const key = { orgId: ctx.orgId, projectId: data.projectId };
  if (appending) {
    const out = await appendBatchRows(auth, { ...key, batchId: data.batchId! }, {
      revision: data.revision!,
      rows: data.rows,
      conversationId,
    });
    if ("miss" in out) return appendRefusal(out.miss);
    return draftResult(out.batch, project.key);
  }

  // (7) A PI must be this project's.
  if (data.piIntervalId) {
    const foreign = await refsError(key, { interval: data.piIntervalId });
    if (foreign) return { error: "That PI is not in this project. Nothing was saved." };
  }
  // The size cap append keeps, measured on the rows as sent. The save then
  // swaps a type name for its id, which can add up to about 40 bytes a row
  // (1.6 KB for a full chunk): still far below the body limit the page's save
  // reads, so the page can always save the draft.
  const [size] = await prisma.$queryRaw<{ bytes: number }[]>`
    SELECT octet_length(${JSON.stringify(data.rows)}::jsonb::text) AS bytes`;
  if (Number(size?.bytes ?? 0) > BATCH_MAX_STORED_BYTES) return appendRefusal("size");
  // (8) The batch service, which runs its own gate and save checks again.
  try {
    const batch = await createBatch(
      auth,
      key,
      { piIntervalId: data.piIntervalId ?? null, rows: data.rows, conversationId },
      "ASSISTANT",
    );
    return draftResult(batch, project.key);
  } catch (e) {
    if (e instanceof ProblemError && e.message === TOO_MANY_DRAFTS) {
      return { error: "You have 20 open drafts in this project. Ask the user to finish or discard one first. Nothing was saved." };
    }
    throw e;
  }
}
