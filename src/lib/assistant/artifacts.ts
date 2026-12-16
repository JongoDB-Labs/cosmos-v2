/**
 * Chat artifacts — turning a mutating tool call into a linked entity card.
 *
 * Mirrors the v1 (okr-dashboard) `ToolCallBadge`, which mapped
 * `create_card`/`update_card`/`delete_card` tool calls to a label describing the
 * affected entity ("Created: <title>", "Updated card <id>"). We keep that
 * result→label idea but upgrade the badge into a real, clickable card that
 * deep-links to the entity's detail page (the app is route-based, unlike v1's
 * single board), reusing the shared `entityUrl` builder so a chat link is
 * byte-identical to an @-mention link.
 *
 * CUI-blind masking: the card is built from the tool call's USER-facing result
 * (the executor's full output, which already flows to the UI and is the same
 * data the "Tool result" panel shows) plus the arguments the invoking user
 * typed. It LINKS BY ID; the entity's own detail page enforces authorization and
 * classification on click. We surface only the entity's own title/name — never
 * another member's PII or a withheld field.
 *
 * PURE module (no server/client deps) so it is importable by the chat component
 * and unit-testable.
 */
import type { EntityType } from "@/lib/mentions/refs";
import { ENTITY_LABEL, ENTITY_PREFIX } from "@/lib/mentions/refs";
import { entityUrl } from "@/lib/mentions/urls";
import { isUuid } from "@/lib/ids";

export type ArtifactAction = "created" | "updated" | "deleted";

/**
 * What an artifact can point at: a mentions `EntityType`, or a PLUGIN surface.
 *
 * A plugin entity is deliberately NOT added to `EntityType`. That type drives
 * the @-mention picker, so a new member there needs a resolver and a search
 * index — and a card that deep-links needs neither. Keeping them separate also
 * avoids a "whiteboard" sitting confusingly beside the existing "board".
 */
export type ArtifactEntityType = EntityType | "whiteboard";

export interface ChatArtifact {
  /** The tool_use id this artifact came from (stable React key). */
  toolCallId: string;
  entityType: ArtifactEntityType;
  /** The single-character badge glyph, resolved here so the card need not know
   *  whether the entity is a core or a plugin one. */
  glyph: string;
  action: ArtifactAction;
  /** The entity id (deep-link target). */
  id: string;
  /** Human display label (title/name, or an id fallback). */
  label: string;
  /** Singular entity-type label, e.g. "Work item". */
  typeLabel: string;
  /** Deep-link, or null when the entity has no linkable page (or was deleted). */
  url: string | null;
}

/**
 * Mutating tools that produce a chat artifact, mapped to the mentions
 * `EntityType` used for deep-linking. Only create/update/delete tools whose
 * entity has a detail surface are listed; read tools (list_ and query_ prefixes)
 * and non-navigable entities (intervals, comments, time entries) are intentionally
 * omitted so we don't spam cards for queries.
 */
const TOOL_ARTIFACT_TYPE: Record<string, EntityType> = {
  create_work_item: "workItem",
  update_work_item: "workItem",
  delete_work_item: "workItem",
  create_project: "project",
  update_project: "project",
  create_note: "note",
  update_note: "note",
  share_note: "note",
  delete_note: "note",
  create_meeting: "meeting",
  update_meeting: "meeting",
  delete_meeting: "meeting",
  create_objective: "objective",
  update_objective: "objective",
  delete_objective: "objective",
  // key results live on the OKRs page — link there.
  create_key_result: "objective",
  update_key_result: "objective",
  create_milestone: "milestone",
  update_milestone: "milestone",
  delete_milestone: "milestone",
  create_goal: "goal",
  update_goal: "goal",
  create_kpi: "kpi",
  update_kpi: "kpi",
  create_risk: "risk",
  update_risk: "risk",
  create_blocker: "blocker",
  update_blocker: "blocker",
  create_deliverable: "deliverable",
  update_deliverable: "deliverable",
  create_change_request: "changeRequest",
  update_change_request: "changeRequest",
  create_crm_contact: "crmContact",
  update_crm_contact: "crmContact",
  create_board: "board",
  update_board: "board",
  delete_board: "board",
};

/**
 * PLUGIN-contributed tools whose entity has a page worth linking.
 *
 * Kept beside `TOOL_ARTIFACT_TYPE` rather than in it because the value there is
 * a mentions `EntityType` and these are not (see `ArtifactEntityType`). Each
 * entry owns its own label, glyph and path, so a plugin surface can be linked
 * without the mentions registry growing a member it cannot resolve.
 *
 * The path mirrors the plugin's own route — `(plugin-whiteboard)` is a route
 * GROUP, so it does not appear in the URL.
 */
const PLUGIN_ARTIFACT: Record<
  string,
  {
    entityType: ArtifactEntityType;
    typeLabel: string;
    glyph: string;
    url: (a: { orgSlug: string; id: string }) => string;
  }
> = {
  create_whiteboard: {
    entityType: "whiteboard",
    typeLabel: "Whiteboard",
    glyph: "\u25a6",
    url: ({ orgSlug, id }) => `/${orgSlug}/whiteboard/${id}`,
  },
};

const ACTION_BY_VERB: Record<string, ArtifactAction> = {
  create: "created",
  update: "updated",
  delete: "deleted",
};

/** A tool call as it reaches the renderer (live, `done` event, or persisted). */
export interface ToolCallForArtifact {
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  result?: unknown;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

/** First nested plain-object value (e.g. the `project`/`objective` the executor nests). */
function firstNestedEntity(result: Record<string, unknown>): Record<string, unknown> | undefined {
  for (const v of Object.values(result)) {
    const rec = asRecord(v);
    if (rec) return rec;
  }
  return undefined;
}

/**
 * Map a single tool call to a linked artifact, or null when it is not a
 * mutating entity call, failed (no id / error result), or has an unknown type.
 */
export function toolCallToArtifact(
  tc: ToolCallForArtifact,
  opts: { orgSlug: string },
): ChatArtifact | null {
  const name = tc.name;
  if (!name) return null;
  const m = /^(create|update|delete)_(.+)$/.exec(name);
  if (!m) return null;
  const plugin = PLUGIN_ARTIFACT[name];
  const entityType: ArtifactEntityType | undefined = plugin?.entityType ?? TOOL_ARTIFACT_TYPE[name];
  if (!entityType) return null;
  const action = ACTION_BY_VERB[m[1]];

  const result = asRecord(tc.result) ?? {};
  // A failed mutation (executor returned `{ error }`) produced no entity → no card.
  if (result.error !== undefined) return null;
  // Nor did a confirm-class call made without its token: the loop answered
  // with a preview (lib/ai/confirmation.ts) and nothing has changed yet.
  if (result.status === "confirmation_required") return null;
  const args = asRecord(tc.arguments) ?? {};
  const nested = firstNestedEntity(result);

  // The entity id: the executor returns `id` at the top level on every
  // create/update/delete success; fall back to the id the user passed for updates.
  const id =
    str(result.id) ??
    str(args.id) ??
    str(args.itemId) ??
    str(args.workItemId) ??
    str(args.projectId) ??
    (nested ? str(nested.id) : undefined);
  if (!id) return null;

  const typeLabel = plugin?.typeLabel ?? ENTITY_LABEL[entityType as EntityType];
  const glyph = plugin?.glyph ?? ENTITY_PREFIX[entityType as EntityType];

  // Display label: prefer a concrete title/name from the result, then the args
  // the user typed, then a nested entity's; fall back to a short id.
  const ticket = result.ticketNumber ?? nested?.ticketNumber;
  const title =
    str(result.title) ??
    str(result.name) ??
    str(args.title) ??
    str(args.name) ??
    (nested ? str(nested.title) ?? str(nested.name) : undefined);
  let label = title ?? `${typeLabel} ${id.slice(0, 8)}`;
  if (entityType === "workItem" && (typeof ticket === "number" || typeof ticket === "string")) {
    label = `#${ticket}${title ? ` ${title}` : ""}`;
  }

  // Project deep-links need the owning project's KEY. `create_project` carries it
  // in the args; project-scoped types (objective/milestone/…) only expose a
  // projectId, so their URL builder returns null and the card renders un-linked.
  // A board's tools return the key beside the board as `projectKey`.
  const projectKey = str(args.key) ?? (nested ? str(nested.key) : undefined) ?? str(result.projectKey);

  // A deleted entity has no page to open → never link it.
  const url =
    action === "deleted"
      ? null
      : plugin
        ? plugin.url({ orgSlug: opts.orgSlug, id })
        : entityUrl(entityType as EntityType, { orgSlug: opts.orgSlug, projectKey, id });

  return { toolCallId: str(tc.id) ?? id, entityType, glyph, action, id, label, typeLabel, url };
}

/** Map a list of tool calls to their artifacts (skipping non-artifact calls). */
export function artifactsFromToolCalls(
  tcs: readonly ToolCallForArtifact[] | undefined,
  opts: { orgSlug: string },
): ChatArtifact[] {
  if (!tcs || tcs.length === 0) return [];
  const out: ChatArtifact[] = [];
  for (const tc of tcs) {
    const a = toolCallToArtifact(tc, opts);
    if (a) out.push(a);
  }
  return out;
}

/**
 * A draft plan Cosmo saved (`draft_work_item_batch`): its size, the first
 * titles, and the link to review it. Its own type, not a `ChatArtifact`: a
 * draft is not an entity that was created, updated or deleted.
 */
export interface DraftArtifact {
  /** The tool_use id this card came from (stable React key). */
  toolCallId: string;
  batchId: string;
  url: string;
  projectKey: string;
  /** Rows in the whole draft after this call. */
  rowCount: number;
  /** The first titles of the draft, by type. Empty when the result's list is malformed. */
  groups: { type: string; titles: string[] }[];
}

/** The tool that saves a draft plan. It applies nothing; only the user's Create click does. */
export const DRAFT_TOOL = "draft_work_item_batch";
export const PROJECT_KEY_RE = /^[A-Za-z0-9]+$/;

function draftGroups(v: unknown): DraftArtifact["groups"] {
  if (!Array.isArray(v)) return [];
  const ok = v.every((g) => {
    const r = asRecord(g);
    return !!r && typeof r.type === "string" && Array.isArray(r.titles) && r.titles.every((t) => typeof t === "string");
  });
  return ok ? (v as DraftArtifact["groups"]) : [];
}

/**
 * The draft card for one stored `draft_work_item_batch` call, or null. The
 * link is built here from checked parts only: a result with no `error`, a UUID
 * `batchId` and a project key of letters and digits.
 */
export function toolCallToDraftArtifact(
  tc: ToolCallForArtifact,
  opts: { orgSlug: string },
): DraftArtifact | null {
  if (tc.name !== DRAFT_TOOL) return null;
  const result = asRecord(tc.result);
  if (!result || result.error !== undefined) return null;
  const batchId = isUuid(result.batchId) ? result.batchId : null;
  const card = asRecord(result.card);
  const projectKey = card && typeof card.projectKey === "string" && PROJECT_KEY_RE.test(card.projectKey) ? card.projectKey : null;
  if (!batchId || !projectKey) return null;
  const rowCount = typeof result.rowCount === "number" ? result.rowCount : 0;
  return {
    toolCallId: str(tc.id) ?? batchId,
    batchId,
    url: `/${encodeURIComponent(opts.orgSlug)}/projects/${projectKey}/plan-items/${batchId}`,
    projectKey,
    rowCount,
    groups: draftGroups(card?.groups),
  };
}

/**
 * The draft cards of one message: one per draft, from its last successful
 * call, so a plan sent in three chunks shows one card with the whole draft.
 */
export function draftArtifactsFromToolCalls(
  tcs: readonly ToolCallForArtifact[] | undefined,
  opts: { orgSlug: string },
): DraftArtifact[] {
  if (!tcs || tcs.length === 0) return [];
  const byBatch = new Map<string, DraftArtifact>();
  for (const tc of tcs) {
    const d = toolCallToDraftArtifact(tc, opts);
    if (!d) continue;
    byBatch.delete(d.batchId);
    byBatch.set(d.batchId, d);
  }
  return [...byBatch.values()];
}
