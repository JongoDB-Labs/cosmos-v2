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
import { effectiveScopes } from "@/lib/auth/api-key-scopes";
import { conservativeCeiling } from "@/lib/classification/effective";
import { detectMarkings } from "@/lib/classification/markings";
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
 * org's agent policy. A tool that writes needs its own scope by name. The REST
 * API lets items:write stand in for planning:write, for keys older than the
 * split; here a person was shown the two separately and may have said no to one.
 */
export function offeredTools(session: McpSession, policy: AgentPolicy, readonlyEndpoint: boolean): McpTool[] {
  const granted = session.ctx.scopes ?? [];
  const implied = effectiveScopes(granted);
  return MCP_TOOLS.filter((t) =>
    (t.write ? granted.includes(t.scope) : implied.has(t.scope))
    // A new project would be outside the projects this credential is limited to.
    && !(t.name === "create_project" && session.ctx.projectScope)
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

  const output = await executeTool(tool.name, decision.clampedArgs ?? input, {
    orgId: ctx.orgId, userId: ctx.userId,
    auth: narrowAuthToPolicyProjects(ctx, policy.allowedProjectIds),
    tenantClass, conversationId, offered: new Set([tool.name]),
    agent: { via: "mcp", credential: credential.kind, credentialId: credential.id, client: credential.client },
  });

  const gate = projectForModel(output, { orgId: ctx.orgId, userId: ctx.userId, conversationId, turn: 0, tenantClass, mode: "enforced" }, {
    valueKind: "tool_result", toolName: tool.name, ceiling: await conservativeCeiling(ctx.orgId),
  });
  const full = gate.decision.exposed && access.mcpContentMode === "FULL";
  logEgressDecision(full ? gate.decision : { ...gate.decision, exposed: false, withheldCount: 1 });
  const value = full ? output : projectResult(output, entityTypeForTool(tool.name), tool.name);
  return {
    value,
    isError: !!output && typeof output === "object" && "error" in output,
  };
}
