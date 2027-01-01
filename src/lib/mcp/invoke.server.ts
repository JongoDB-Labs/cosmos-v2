/**
 * One tool call from an outside app, through the same checks, in the same
 * order, as the in-app assistant's (lib/ai/agent-loop.ts): offered, rate,
 * agent policy, execute as the person within the token's scopes, then the
 * egress gate on what comes back. "The assistant loop with someone else's
 * model": the checks are its functions, not copies.
 */
import { prisma } from "@/lib/db/client";
import { logEgressDecision } from "@/lib/ai/egress/audit";
import { projectForModel, sha256Hex } from "@/lib/ai/egress/gate";
import { entityTypeForTool, projectResult } from "@/lib/ai/egress/projection";
import { getAgentPolicy, type AgentPolicy } from "@/lib/ai/policy";
import { checkAgentPolicy } from "@/lib/ai/policy/enforce";
import { narrowAuthToPolicyProjects } from "@/lib/ai/policy/project-scope";
import { executeTool } from "@/lib/ai/tool-executor";
import { withheldRecords } from "@/lib/ai/whole-record.server";
import { effectiveScopes, scopeMask } from "@/lib/auth/api-key-scopes";
import { conservativeCeiling } from "@/lib/classification/effective";
import { detectMarkings } from "@/lib/classification/markings";
import { Permission } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { rateLimit } from "@/lib/rate-limit/bucket";
import type { McpSession } from "./auth.server";
import { MCP_TOOLS, type McpTool } from "./catalog";

const PER_MINUTE = { read: 120, write: 60 };

export interface CallResult {
  value: unknown;
  isError: boolean;
}
const refuse = (error: string): CallResult => ({ value: { error }, isError: true });

/**
 * The tools this session is offered: its scopes, the address it used, and the
 * org's agent policy. A tool needs its own scope by name. On the REST API one
 * can stand in for another, for keys older than a split; here a person was shown
 * each separately, and may have said no to one. Only plain `read` comes with
 * what changes work items, as it does for every key.
 */
export function offeredTools(session: McpSession, policy: AgentPolicy, readonlyEndpoint: boolean): McpTool[] {
  const granted = session.ctx.scopes ?? [];
  const reads = effectiveScopes(granted).has("read");
  return MCP_TOOLS.filter((t) =>
    (granted.includes(t.scope) || (t.scope === "read" && reads))
    && !(t.orgWide && (session.ctx.projectScope || policy.allowedProjectIds))
    && !(readonlyEndpoint && t.write)
    && checkAgentPolicy(policy, t.name, {}).action !== "deny");
}

export async function callTool(
  session: McpSession, tool: McpTool, input: Record<string, unknown>,
): Promise<CallResult> {
  const { ctx, access, credential } = session;
  const conversationId = `mcp:${credential.id}`;
  const tenantClass = access.tenantClass === "GOV" ? ("gov" as const) : ("commercial" as const);
  const log = (decidedBy: "agentpolicy" | "classification") => logEgressDecision({
    conversationId, turn: 0, valueKind: "tool_args", toolName: tool.name, exposed: false, withheldCount: 1,
    contentHash: sha256Hex(JSON.stringify(input)), decidedBy, tenantClass, mode: "enforced",
  });

  const kind = tool.write ? "write" : "read";
  const rate = rateLimit(`mcp:${credential.id}|${kind}`, { capacity: PER_MINUTE[kind], refillPerSecond: PER_MINUTE[kind] / 60 });
  if (!rate.allowed) return refuse(`Too many requests. Wait ${rate.retryAfter} seconds, then try again.`);

  // The proxy's migration freeze reads the org from the URL; this URL has none.
  if (tool.write && (await prisma.frozenOrg.findUnique({ where: { orgId: ctx.orgId }, select: { id: true } }))) {
    return refuse("This organization is being migrated and can't be changed right now. Try again shortly.");
  }

  const policy = await getAgentPolicy(ctx.orgId);
  const decision = checkAgentPolicy(policy, tool.name, input);
  if (decision.action === "deny") {
    log("agentpolicy");
    return refuse(`Your organization's agent policy doesn't allow this: ${decision.reason}`);
  }
  // Marked text shouldn't have been in an outside model at all; don't file it too.
  if (tool.write && detectMarkings(input)) {
    log("classification");
    return refuse("This text carries a classification marking, so it can't be saved through a connected app. Nothing was changed.");
  }

  if (tool.orgWide && (ctx.projectScope || policy.allowedProjectIds)) {
    return refuse("This belongs to no project, and access here is limited to some projects.");
  }
  const args = withinPolicy(tool, { ...(decision.clampedArgs ?? input) }, policy);
  if (!args) {
    log("agentpolicy");
    return refuse("Your organization's agent policy doesn't allow searching these.");
  }
  // Refused by the schema already; not left to it alone.
  for (const k of tool.without ?? []) delete args[k];

  const output = await executeTool(tool.name, args, {
    orgId: ctx.orgId, userId: ctx.userId,
    auth: actorFor(session, policy, tool),
    insideCosmosOnly: true,
    tenantClass, conversationId, offered: new Set([tool.name]),
    agent: { via: "mcp", credential: credential.kind, credentialId: credential.id, client: credential.client },
  });

  const withheld = withheldRecords(output);
  const gate = projectForModel(output, { orgId: ctx.orgId, userId: ctx.userId, conversationId, turn: 0, tenantClass, mode: "enforced" }, {
    valueKind: "tool_result", toolName: tool.name, ceiling: await conservativeCeiling(ctx.orgId),
  });
  const full = gate.decision.exposed && access.mcpContentMode === "FULL";
  logEgressDecision(full ? { ...gate.decision, withheldCount: withheld } : { ...gate.decision, exposed: false, withheldCount: Math.max(1, withheld) });
  const value = full ? output : projectResult(output, entityTypeForTool(tool.name), tool.name);
  return {
    value,
    isError: !!output && typeof output === "object" && "error" in output,
  };
}

/**
 * Who a tool runs as: the person, within the projects the app and the org's
 * agent policy allow, and with only what this tool's own scope carries. The
 * app may hold more, but a tool shouldn't reach it by the way: searching by
 * meaning would otherwise read whatever any other scope happened to open.
 */
export function actorFor(session: McpSession, policy: AgentPolicy, tool: McpTool): AuthContext {
  const held = session.ctx.scopes ?? [];
  const scopes = ["read", tool.scope, ...held.filter((s) => s === "members:read")];
  const ctx = narrowAuthToPolicyProjects(
    { ...session.ctx, scopes, permissions: session.ctx.permissions & scopeMask(scopes, { viaMcp: true }) },
    policy.allowedProjectIds,
  );
  // A note belongs to no project, so within some projects there are none.
  return ctx.projectScope ? { ...ctx, permissions: ctx.permissions & ~NOTES } : ctx;
}
const NOTES = Permission.NOTE_READ | Permission.NOTE_CREATE | Permission.NOTE_UPDATE | Permission.NOTE_DELETE;

/** What each kind of hit is listed by: searching finds nothing the policy wouldn't let the app list. */
const SEARCHED = { work_item: "list_work_items", note: "list_notes", meeting: "list_meetings" } as const;

/** Searching by meaning crosses domains, so the policy's word on each is asked. Null: none is left. */
function withinPolicy(tool: McpTool, args: Record<string, unknown>, policy: AgentPolicy): Record<string, unknown> | null {
  if (tool.name !== "semantic_search") return args;
  const asked = Array.isArray(args.types) && args.types.length > 0 ? args.types : Object.keys(SEARCHED);
  const types = (Object.keys(SEARCHED) as (keyof typeof SEARCHED)[])
    .filter((t) => asked.includes(t) && checkAgentPolicy(policy, SEARCHED[t], {}).action !== "deny");
  return types.length > 0 ? { ...args, types } : null;
}
