/**
 * What a connected app may be granted. PURE and client-safe: the consent
 * screen, the metadata documents and the token endpoint all read it.
 *
 * The same scope names as API keys, so one mask (`scopeMask`) decides what
 * each can do, plus two that carry no permission: `mcp` says the token is for
 * the MCP endpoint, and `offline_access` says it may be renewed.
 *
 * Left out on purpose: `items:delete` (an app can't delete until each deletion
 * needs the person's approval in Cosmos), and the scopes no MCP tool uses.
 */
import type { ApiKeyScope } from "@/lib/auth/api-key-scopes";

export const GRANTABLE_SCOPES = [
  "read",
  "items:write",
  "planning:write",
  "time:read",
  "time:write",
  "members:read",
] as const satisfies readonly ApiKeyScope[];
export type GrantableScope = (typeof GRANTABLE_SCOPES)[number];

export const MCP_SCOPE = "mcp";
export const OFFLINE_SCOPE = "offline_access";

export const OAUTH_SCOPES: readonly string[] = [MCP_SCOPE, ...GRANTABLE_SCOPES, OFFLINE_SCOPE];

/**
 * What a client is told to ask for. Creating and updating tickets is what most
 * people connect an app to do, so it is asked for up front; the person sees it
 * on the consent screen and can turn it off there.
 */
export const DEFAULT_SCOPES: readonly string[] = [MCP_SCOPE, "read", "items:write", OFFLINE_SCOPE];

/** The consent screen's words. */
export const SCOPE_LABEL: Record<GrantableScope, { title: string; detail: string }> = {
  read: { title: "Read projects and work items", detail: "Includes comments, sprints, milestones and goals you can see." },
  "items:write": { title: "Create and edit work items", detail: "Includes comments and links. It can't delete anything." },
  "planning:write": { title: "Change plans", detail: "Sprints, milestones, objectives and goals." },
  "time:read": { title: "See time entries", detail: "The time entries you can see in Cosmos." },
  "time:write": { title: "Log time", detail: "Adds time entries as you." },
  "members:read": { title: "See members' email addresses", detail: "Names are always visible." },
};

/** A space-separated scope string as the scopes Cosmos knows, in a fixed order. Unknown ones drop out. */
export function parseScope(raw: string | null | undefined): string[] {
  const asked = new Set((raw ?? "").split(/\s+/).filter(Boolean));
  return OAUTH_SCOPES.filter((s) => asked.has(s));
}

/** The requested scopes a person chooses among on the consent screen. */
export function grantable(scopes: readonly string[]): GrantableScope[] {
  return GRANTABLE_SCOPES.filter((s) => scopes.includes(s));
}
