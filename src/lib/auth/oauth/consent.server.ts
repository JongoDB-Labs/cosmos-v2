/**
 * What the consent page shows and what its answer may say. One place, so the
 * page never offers what the answer route refuses.
 */
import { prisma } from "@/lib/db/client";
import { scopeRefusal } from "@/lib/auth/api-key-policy";
import { getAuthContext, type SessionUser } from "@/lib/auth/session";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { getVisibleProjectIds } from "@/lib/rbac/project-access";
import { clientAllowed, clientHost } from "./clients.server";
import { appForRedirect, isLoopbackRedirect, redirectHost } from "./redirect-uri";
import { GRANTABLE_SCOPES, grantable, isReadScope, OFFLINE_SCOPE, type GrantableScope } from "./scopes";
import { loadApiAccess } from "./settings.server";

export type ConsentRequest = NonNullable<Awaited<ReturnType<typeof loadRequest>>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request, while it is still waiting for an answer. */
export async function loadRequest(id: string) {
  if (!UUID.test(id)) return null;
  const row = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id }, include: { client: true } });
  return row && row.expiresAt > new Date() && !row.client.disabledAt ? row : null;
}

export interface ConsentOrg {
  id: string;
  name: string;
  slug: string;
  maxDays: number;
  writesOff: boolean;
  scopes: { scope: GrantableScope; refusal: string | null }[];
}

/**
 * May this person connect this app to this org, and with what? Null when not:
 * they aren't a member, connecting is off or the app isn't allowed, or this
 * session doesn't meet the org's sign-in rules (`getAuthContext`: MFA, single
 * sign-on, address, session age).
 */
export async function consentOrg(
  user: Pick<SessionUser, "id">, org: { id: string; name: string; slug: string }, request: ConsentRequest,
): Promise<ConsentOrg | null> {
  const access = await loadApiAccess(org.id);
  if (!access?.mcpServerEnabled || !clientAllowed(request.client, access)) return null;
  const ctx = await getAuthContext(org.slug);
  if (!ctx || ctx.userId !== user.id || ctx.isApiKey) return null;
  // Judged as the app will be: without the owner's break-glass.
  const eff = await loadEffectivePermissions(org.id, user.id, { forApiKey: true });
  if (!eff) return null;
  const isWrite = (s: GrantableScope) => !isReadScope(s);
  return {
    ...org, maxDays: access.oauthGrantMaxDays, writesOff: !access.mcpWritesEnabled,
    scopes: GRANTABLE_SCOPES.map((scope) => ({
      scope,
      refusal: isWrite(scope) && !access.mcpWritesEnabled
        ? "Your organization only lets connected apps read."
        : scopeRefusal(eff.permissions, scope),
    })),
  };
}

/** Can this session see every one of these projects? A hidden one and one that doesn't exist answer alike. */
export async function allProjectsVisible(org: { slug: string }, projectIds: string[]): Promise<boolean> {
  if (projectIds.length === 0) return true;
  const ctx = await getAuthContext(org.slug);
  if (!ctx) return false;
  const visible = await getVisibleProjectIds(ctx, projectIds);
  return projectIds.every((id) => visible.has(id));
}

export async function consentOrgs(user: Pick<SessionUser, "id">, request: ConsentRequest): Promise<ConsentOrg[]> {
  const memberships = await prisma.orgMember.findMany({
    where: { userId: user.id, org: { apiAccessSettings: { mcpServerEnabled: true } } },
    select: { org: { select: { id: true, name: true, slug: true } } },
    orderBy: { joinedAt: "asc" },
    take: 50,
  });
  const orgs: ConsentOrg[] = [];
  for (const m of memberships) {
    const o = await consentOrg(user, m.org, request);
    if (o) orgs.push(o);
  }
  return orgs;
}

/** What the page says about the app. Its name is its own claim; the hosts are facts. */
export function describeRequest(request: ConsentRequest) {
  return {
    id: request.id,
    clientName: request.client.name,
    clientHost: clientHost(request.client),
    /** The metadata document's full address: one host can serve many people's files. */
    clientAddress: clientHost(request.client) ? request.client.clientId : null,
    redirectHost: redirectHost(request.redirectUri),
    /** The desktop app the answer is handed to through a link of its own, if that is where it goes. */
    redirectsToApp: appForRedirect(request.redirectUri),
    redirectsToThisComputer: isLoopbackRedirect(request.redirectUri),
    requested: grantable(request.scopes),
    offline: request.scopes.includes(OFFLINE_SCOPE),
  };
}
export type ConsentDescription = ReturnType<typeof describeRequest>;
