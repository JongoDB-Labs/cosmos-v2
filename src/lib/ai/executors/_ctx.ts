import { ZodError } from "zod";
import { hasPermission, type PermissionKey } from "@/lib/rbac/permissions";
import { requireProjectRead, requireProjectVisible } from "@/lib/rbac/require-project-read";
import { keyMay } from "@/lib/rbac/key-role";
import { requireProjectManage } from "@/lib/rbac/require-project-manage";
import { ConflictError, ForbiddenError, NotFoundError, type AuthContext } from "@/lib/rbac/check";
import { ProblemError } from "@/lib/openapi/problem";
import type { OrgRole } from "@prisma/client";
import { requireAccess } from "@/lib/abac/require-access";
import type { ResourceAttributes } from "@/lib/abac/engine";

/**
 * Context handed to every AI tool executor — the org and user the chat is
 * running on behalf of, and the AuthContext the CALLER actually authenticated
 * with.
 *
 * `auth` is the whole point. The routes that run the agent authenticate with
 * `getAuthContext`, which also accepts API keys, and a key's AuthContext is
 * deliberately NARROWER than its minting user: permissions ∩ the key's scope
 * mask, an optional `projectScope` ceiling, and `isApiKey` (which switches off
 * the OWNER break-glass). These helpers used to throw that away and rebuild the
 * actor from `userId` alone (`loadEffectivePermissions(orgId, userId)`), so a
 * read-only or single-project key could have the assistant create, update and
 * delete across the whole org with its owner's full authority.
 *
 * So every permission decision below is made against `auth` and nothing else.
 * There is no fallback to the user's own permissions: a context without `auth`,
 * or whose `auth` was issued for a different org or user, is refused outright.
 * Server-initiated callers that have no HTTP request must build an AuthContext
 * for the identity they act as and pass it here explicitly — that is a decision
 * a caller has to make on purpose, never one this module makes by default.
 */
export interface ToolContext {
  orgId: string;
  userId: string;
  /** The caller's own AuthContext, exactly as the route received it. */
  auth: AuthContext;
  /**
   * The user's own words in this run (their messages in this conversation, or the
   * invoker's prompt in a bot). Never model or assistant text. `fetch_url` opens
   * only a link that appears here.
   */
  userTexts?: readonly string[];
  /**
   * Filled with the result before marked records lose their text. Only for what
   * stays inside Cosmos (the asker's own screen, minting handles), never a model.
   */
  original?: { value?: unknown };
  /**
   * The caller is an app outside Cosmos: a tool must not reach another service
   * (someone's Outlook or Teams) for it, and refuses what would.
   */
  insideCosmosOnly?: boolean;
  /**
   * What a confirmed preview bound for this call (an email's final text and
   * thread), set by the confirmation step from the stored preview, never from
   * the model's arguments. Only `send_email` reads it.
   */
  confirmedBound?: unknown;
}

/**
 * Result of `loadActorPermissions` — the caller's org role and the permission
 * bitmask it may act with (already narrowed by any API-key scope).
 */
export interface ActorPermissions {
  orgRole: OrgRole;
  permissions: bigint;
}

/**
 * The caller's AuthContext, or `null` when the ToolContext does not carry one
 * that belongs to it.
 *
 * The org/user cross-check is not decoration: `orgId` and `userId` are what the
 * executors scope their queries and stamp their rows with, so an `auth` issued
 * for anyone else would authorise one principal while acting as another. A
 * mismatch is a wiring bug, and a wiring bug in an authorization path must deny.
 *
 * Read at RUNTIME, not trusted from the type: plugin dispatchers, `as` casts
 * and JavaScript callers can all hand over a context the compiler never saw.
 */
function callerAuth(ctx: ToolContext): AuthContext | null {
  const auth = (ctx as Partial<ToolContext> | null | undefined)?.auth;
  if (!auth || typeof auth.permissions !== "bigint") return null;
  if (auth.orgId !== ctx.orgId || auth.userId !== ctx.userId) return null;
  return auth;
}

/**
 * The caller's org role and effective permission bitmask, or `null` when the
 * context carries no usable caller AuthContext — callers treat that as
 * "forbidden, no permissions".
 *
 * IMPORTANT: do not `include`/`select` raw `permissions: true` and ship it
 * through JSON — BigInt isn't serializable. Tool executors only ever read it via
 * `assertPermission`.
 */
export async function loadActorPermissions(
  ctx: ToolContext
): Promise<ActorPermissions | null> {
  const auth = callerAuth(ctx);
  if (!auth) return null;
  return { orgRole: auth.orgRole, permissions: auth.permissions };
}

/**
 * Permission gate for tool executors. Returns `null` on success or an
 * `{error}` object that the executor should return verbatim — keeps the
 * pattern uniform across every tool.
 */
export async function assertPermission(
  ctx: ToolContext,
  required: bigint
): Promise<{ error: string } | null> {
  const actor = await loadActorPermissions(ctx);
  if (!actor) return { error: "Insufficient permissions" };
  if (!hasPermission(actor.permissions, required)) {
    return { error: "Insufficient permissions" };
  }
  return null;
}

/**
 * `assertPermission` where no scope carries the session's bit (ORG_READ): a
 * person needs `sessionBit`; a key or connected app needs `keyBit` in its
 * scopes, and its person `sessionBit`. The routes' own rule (`keyMay`).
 */
export async function assertKeyMay(
  ctx: ToolContext,
  keyBit: PermissionKey,
  sessionBit: PermissionKey,
): Promise<{ error: string } | null> {
  const auth = callerAuth(ctx);
  return auth && keyMay(auth, keyBit, sessionBit) ? null : { error: "Insufficient permissions" };
}

/**
 * The actor as a full `AuthContext`, so a tool can reuse the SAME scope helpers
 * the HTTP routes use instead of re-deriving the rule.
 *
 * This exists because re-deriving is exactly how the assistant kept a read rule
 * the API had already fixed. `GET /time-entries` narrows through
 * `readableTimeUserIds` and strips rates via `canSeeRate`; the AI tool gated on
 * a bare TIME_READ — a permission MEMBER and VIEWER both hold — and then
 * queried the whole org with rates selected. Same table, different door.
 *
 * It returns the CALLER's AuthContext — the one `getAuthContext` built for the
 * request — so `projectScope` and `isApiKey` reach `getReadableProjectIds`,
 * `isProjectVisible` and `requireAccess` exactly as they do on the REST routes.
 * Rebuilding it from the user id is the bug this replaced: it produced a context
 * with neither field, i.e. an unrestricted session for whoever minted the key.
 *
 * Returns `null` when the context carries no caller AuthContext — callers treat
 * that as denied.
 */
export async function loadAuthContext(
  ctx: ToolContext,
): Promise<AuthContext | null> {
  return callerAuth(ctx);
}

/**
 * May this actor reach this PROJECT at all?
 *
 * `projectInOrg(projectId, orgId)` — what these tools used to ask — answers a
 * different question. It confirms the project EXISTS in the org, which is true
 * of a project the caller may not open. A project with `teamScopedAccess` is
 * restricted to its members, and #513 routed 48 HTTP routes through
 * `requireProjectRead` for exactly that reason; the tools kept the existence
 * check and so read straight past it.
 *
 * The gates the tools carry do not help: ANALYTICS_READ, ITEM_READ, OKR_READ
 * and PROJECT_READ are all held by MEMBER and VIEWER, so they authorise reading
 * SOME project data and say nothing about WHICH project.
 *
 * DELEGATES to `requireProjectRead` rather than re-implementing it — action bit,
 * ABAC policy and team visibility, in the route's own order. Re-deriving the
 * rule is what produced this class of bug twice; a wrapper that forwards cannot
 * drift from what the routes enforce.
 *
 * The error deliberately does not distinguish "not visible" from "does not
 * exist": that is `requireProjectRead`'s own contract, and telling them apart
 * would leak the existence of projects the caller cannot open.
 */
export async function assertProjectRead(
  ctx: ToolContext,
  projectId: string,
  action: PermissionKey,
): Promise<{ error: string } | null> {
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Project not found" };
  try {
    await requireProjectRead(auth, projectId, action);
    return null;
  } catch {
    return { error: "Project not found" };
  }
}

/**
 * May this actor open this project at all? The visibility half of
 * `assertProjectRead`, for a write that asks its own action through
 * `requireAccess` with the row's attributes (creator, assignee), as the HTTP
 * write routes pair `requireProjectVisible` with that call.
 *
 * `assertProjectRead(ctx, projectId, action)` asks the action about the
 * project alone. A rule over an attribute it leaves out (the assignee) can't
 * resolve there and fails closed, so the assistant refused every create a
 * policy over the assignee touched, including ones the create route allows.
 *
 * Same answer as `assertProjectRead` for a project the caller can't open:
 * "not found", never "forbidden". Any other failure is thrown, not read as a
 * refusal.
 */
export async function assertProjectVisible(
  ctx: ToolContext,
  projectId: string,
): Promise<{ error: string } | null> {
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Project not found" };
  try {
    await requireProjectVisible(auth, projectId);
    return null;
  } catch (e) {
    if (e instanceof ForbiddenError) return { error: "Project not found" };
    throw e;
  }
}

/**
 * May this actor WRITE to this project?
 *
 * `assertProjectRead` is not the right question for a mutation. The HTTP write
 * routes use `requireProjectManage(ctx, projectId, orgWideBit)` — the org-wide
 * permission OR being a manager of that project — and the agent asked something
 * different, which made it wrong in BOTH directions:
 *
 *   - STRICTER for a project manager without the org-wide bit: the app let them
 *     edit their own project's risks; the agent refused.
 *   - LOOSER wherever the agent picked a weaker bit than the route. `create_kpi`
 *     gated on OKR_CREATE, which MEMBER holds, while the KPI routes require
 *     PROJECT_UPDATE, which MEMBER does not — so a member could create KPIs
 *     through the assistant that the app would have refused.
 *
 * FORWARDS to `requireProjectManage`, so it cannot drift from what the routes
 * enforce. Pass the SAME `orgWideBit` the matching route passes; that pairing is
 * the whole contract, and getting it wrong is how the KPI gap appeared.
 */
export async function assertProjectManage(
  ctx: ToolContext,
  projectId: string,
  orgWideBit: bigint,
): Promise<{ error: string } | null> {
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Project not found" };
  // Visibility first: a project you cannot open must read as absent rather than
  // as forbidden, which is `requireProjectRead`'s contract and the reason a
  // refusal cannot be used to discover what exists.
  try {
    await requireProjectRead(auth, projectId, "PROJECT_READ");
  } catch {
    return { error: "Project not found" };
  }
  try {
    await requireProjectManage(auth, projectId, orgWideBit);
    return null;
  } catch {
    return { error: "You do not have permission to change this project" };
  }
}

/**
 * The route's own resource gate: `requireAccess(auth, action, resource)` with
 * the row's attributes (owner, creator, project), so an access rule over the
 * row binds on the assistant exactly as it does on the REST route. A refusal
 * comes back in the route's words; anything else is rethrown.
 */
export async function assertAccess(
  ctx: ToolContext,
  action: PermissionKey,
  resource: ResourceAttributes,
): Promise<{ error: string } | null> {
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };
  try {
    await requireAccess(auth, action, resource);
    return null;
  } catch (e) {
    const refusal = serviceRefusal(e);
    if (refusal) return refusal;
    throw e;
  }
}

/**
 * Same as `assertPermission` but for a small set of required permissions
 * (all-of). Returns `{error}` if any are missing.
 */
export async function assertAllPermissions(
  ctx: ToolContext,
  required: bigint[]
): Promise<{ error: string } | null> {
  const actor = await loadActorPermissions(ctx);
  if (!actor) return { error: "Insufficient permissions" };
  for (const p of required) {
    if (!hasPermission(actor.permissions, p)) {
      return { error: "Insufficient permissions" };
    }
  }
  return null;
}

/**
 * A refusal THROWN by code a route and a tool share, as the tool's `{error}`.
 *
 * Where a REST route's gate-and-write lives in a shared server function (one
 * gate, two entry points), that function refuses the way the route always did:
 * it throws `NotFoundError`, `ForbiddenError`, `ConflictError` or a
 * `ProblemError`, and the route's `handleApiError` makes the status. A tool has
 * no `handleApiError`. Left uncaught, the throw reaches `toolFailureResult`,
 * which tells the model the failure was INTERNAL and "not caused by anything in
 * the request" — the opposite of the truth for a refusal, and the model would
 * then tell the user to simply try again.
 *
 * So a tool folds exactly these classes into its answer, in the route's own
 * words, and returns `null` for anything else so the caller rethrows it as the
 * internal failure it really is.
 */
export function serviceRefusal(e: unknown): { error: string } | null {
  if (e instanceof NotFoundError) return { error: e.message || "Not found" };
  if (e instanceof ForbiddenError) return { error: e.message || "You do not have permission to do that" };
  if (e instanceof ConflictError) return { error: e.message };
  if (e instanceof ProblemError) return { error: e.message };
  if (e instanceof ZodError) {
    return { error: `Invalid input: ${e.issues.map((i) => i.message).join("; ")}` };
  }
  return null;
}
