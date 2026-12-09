import { effectiveScopes } from "@/lib/auth/api-key-scopes";
import { prismaUnfiltered } from "@/lib/db/client";
import { scopedRosterUserIds } from "@/lib/members/scoped-roster.server";
import type { AuthContext } from "@/lib/rbac/check";

import { avatarEndpointPath, avatarServable } from "./avatar-url.server";

type AvatarUser = { id: string; avatarUrl: string | null };

/**
 * `avatarSrc` for many users at once, for payloads that name the same few
 * people on many rows (a board's assignees).
 *
 * Returns userId → endpoint URL for each user whose avatar THIS CALLER can
 * fetch from the endpoint. A user missing from the map keeps their stored
 * value, so nobody loses a picture and nobody sees one they cannot see today:
 *
 * - An API key without `read` among its effective scopes gets no URLs: the
 *   endpoint requires `read`, so a URL would be a 403 where today there is a
 *   picture (a `time:read` key reads the activity feed, for one).
 * - A project-scoped key gets URLs only for people on its roster
 *   (`scopedRosterUserIds`), as the endpoint 404s anyone else. The
 *   URL-or-inline choice must not reveal who belongs to the org.
 * - Then the endpoint's own rules: the user has a membership row in this org
 *   (removed members included; a past assignee can have none), and the stored
 *   avatar is one the endpoint can decode.
 *
 * `roster` lets a route that has already computed `scopedRosterUserIds(ctx)`
 * pass it in; otherwise it is computed only when there is something to swap.
 *
 * Never throws: a failed lookup is logged and every user keeps their stored
 * value, so a write that already committed never turns into a 5xx over an
 * avatar. Never call it inside a transaction: it uses the global client, and
 * would hold a second pool connection. Convert after the transaction returns.
 */
export async function avatarSrcs(
  ctx: AuthContext,
  orgId: string,
  users: Iterable<AvatarUser>,
  opts: { roster?: readonly string[] | null } = {},
): Promise<Map<string, string>> {
  if (ctx.isApiKey && !effectiveScopes(ctx.scopes ?? []).has("read")) return new Map();
  const servable = servableAvatars(users);
  if (servable.size === 0) return new Map();
  try {
    const roster = opts.roster !== undefined ? opts.roster : await scopedRosterUserIds(ctx);
    if (roster) {
      const allowed = new Set(roster);
      for (const id of [...servable.keys()]) if (!allowed.has(id)) servable.delete(id);
    }
    return await memberAvatarPaths(orgId, servable);
  } catch (error) {
    console.warn("[avatars] lookup failed; keeping stored avatars", error);
    return new Map();
  }
}

/**
 * `avatarSrcs` for server-rendered pages and `"use cache"` data shown only to
 * signed-in browsers, where there is no API key to narrow by. Never throws.
 *
 * Restricted by `avatar-srcs-for-pages.arch.test.ts` to the files that render
 * pages, so an API path cannot skip the caller rule by mistake.
 */
export async function avatarSrcsForPages(orgId: string, users: Iterable<AvatarUser>): Promise<Map<string, string>> {
  const servable = servableAvatars(users);
  if (servable.size === 0) return new Map();
  try {
    return await memberAvatarPaths(orgId, servable);
  } catch (error) {
    console.warn("[avatars] lookup failed; keeping stored avatars", error);
    return new Map();
  }
}

/** The user with the mapped URL in place of the stored avatar, or unchanged. */
export function withAvatar<T extends AvatarUser>(user: T, avatars: ReadonlyMap<string, string>): T {
  const src = avatars.get(user.id);
  return src ? { ...user, avatarUrl: src } : user;
}

/** The item with each assignee's user passed through `withAvatar`. */
export function withAssigneeAvatars<T extends { assignees: { user: AvatarUser }[] }>(
  item: T,
  avatars: ReadonlyMap<string, string>,
): T {
  return { ...item, assignees: item.assignees.map((a) => ({ ...a, user: withAvatar(a.user, avatars) })) };
}

/** userId → stored value, for each distinct user whose avatar the endpoint can decode. Decodes each once. */
function servableAvatars(users: Iterable<AvatarUser>): Map<string, string> {
  const servable = new Map<string, string>();
  for (const u of users) {
    if (servable.has(u.id)) continue;
    if (avatarServable(u.avatarUrl)) servable.set(u.id, u.avatarUrl);
  }
  return servable;
}

async function memberAvatarPaths(orgId: string, servable: Map<string, string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (servable.size === 0) return out;
  // Unfiltered, like the endpoint itself: a removed member's avatar still
  // resolves there, so it may be pointed at here. Read for existence only.
  const members = await prismaUnfiltered.orgMember.findMany({
    where: { orgId, userId: { in: [...servable.keys()] } },
    select: { userId: true },
  });
  for (const { userId } of members) {
    const stored = servable.get(userId);
    if (stored) out.set(userId, avatarEndpointPath(orgId, userId, stored));
  }
  return out;
}
