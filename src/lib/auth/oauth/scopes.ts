/**
 * What a connected app may be granted. PURE and client-safe: the consent
 * screen, the metadata documents and the token endpoint all read it.
 *
 * The same scope names as API keys, so one mask (`scopeMask`) decides what
 * each can do, plus two that carry no permission: `mcp` says the token is for
 * the MCP endpoint, and `offline_access` says it may be renewed.
 *
 * Left out on purpose: `items:delete`, which deletes outright. An app gets
 * `destructive:ask` instead, and each deletion waits for the person's approval
 * in Cosmos.
 */
import type { ApiKeyScope, ApprovalScope } from "@/lib/auth/api-key-scopes";

export const GRANTABLE_SCOPES = [
  "read",
  "notes:read",
  "program:read",
  "time:read",
  "members:read",
  "items:write",
  "projects:create",
  "planning:write",
  "notes:write",
  "program:write",
  "time:write",
  "destructive:ask",
  "access:ask",
] as const satisfies readonly (ApiKeyScope | ApprovalScope)[];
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
  "items:write": { title: "Create and edit work items", detail: "Includes comments, links and feedback." },
  "projects:create": { title: "Create projects", detail: "New projects are visible to your whole organization." },
  "planning:write": { title: "Change plans", detail: "Project details, sprints, milestones, objectives, goals and KPIs." },
  "notes:read": { title: "Read meetings, notes and documents", detail: "Includes your private notes, transcripts of meetings you can see, and searching them all by meaning." },
  "notes:write": { title: "Write meetings and notes", detail: "New notes are private to you. It can't invite people to meetings." },
  "program:read": { title: "See people, boards, risks and compliance", detail: "Also what each person is working on, ceremonies, blockers, deliverables and change requests." },
  "program:write": { title: "Change boards, risks and compliance", detail: "Also saved filters, ceremonies, blockers, deliverables and change requests." },
  "time:read": { title: "See time entries", detail: "The time entries you can see in Cosmos." },
  "time:write": { title: "Log time", detail: "Adds time entries as you." },
  "destructive:ask": { title: "Ask to delete things or change many at once", detail: "You approve each request in Cosmos before anything happens." },
  "access:ask": { title: "Ask to share things or change who's on a project", detail: "You approve each request in Cosmos before anything happens." },
  "members:read": { title: "See members' email addresses", detail: "Names are always visible." },
};

const READ_ONLY: ReadonlySet<string> = new Set([MCP_SCOPE, OFFLINE_SCOPE, "read", "notes:read", "program:read", "time:read", "members:read"]);
/** Does this scope only read? Anything not known to is a write, so a new scope is held back where writes are off. */
export const isReadScope = (scope: string) => READ_ONLY.has(scope);

/** A space-separated scope string as the scopes Cosmos knows, in a fixed order. Unknown ones drop out. */
export function parseScope(raw: string | null | undefined): string[] {
  const asked = new Set((raw ?? "").split(/\s+/).filter(Boolean));
  return OAUTH_SCOPES.filter((s) => asked.has(s));
}

/** The requested scopes a person chooses among on the consent screen. */
export function grantable(scopes: readonly string[]): GrantableScope[] {
  return GRANTABLE_SCOPES.filter((s) => scopes.includes(s));
}
