import { NextRequest } from "next/server";

import { handleApiError } from "@/lib/api-helpers";
import { prisma, prismaUnfiltered } from "@/lib/db/client";
import { scopedRosterUserIds } from "@/lib/members/scoped-roster.server";
import { orgContext } from "@/lib/openapi/org-context";
import { avatarVersion, decodeAvatarDataUri } from "@/lib/users/avatar-url.server";

import { getUserAvatar } from "./route.contract";

type RouteParams = { params: Promise<{ orgId: string; userId: string }> };

/**
 * Every 404 is `no-store`: the avatar may be restored (a member re-added, a
 * picture uploaded), and a cached 404 would keep showing initials after that.
 */
const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

/**
 * Serve one user's avatar as image bytes.
 *
 * Avatars are stored as `data:` URIs. Inlined in every payload that names a
 * user, three of them were 93% of a 171KB members response, and base64 does
 * not compress. `avatarSrc()` points `avatarUrl` here instead, so the bytes
 * travel once and the browser reuses them wherever that user appears.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, userId } = await params;

    // The chokepoint: validates orgId, 404s an unknown org, 401s without a
    // session, and asserts the contract's scopes against an API key. Reached
    // through here rather than by hand so the `read` scope this operation
    // declares is actually enforced — a key that can list members can fetch
    // the avatars that list points at, and nothing else gets in.
    const { ctx } = await orgContext(orgId, getUserAvatar);

    // The same narrowing the members list applies. A project-scoped key sees
    // only the people tied to its projects -- in a gov tenant who works here is
    // itself information -- and this endpoint serves the URLs that list hands
    // out. Without this, the list would hide a colleague while this served
    // their face. Null means no narrowing: a session, or an org-wide key.
    const roster = await scopedRosterUserIds(ctx);
    if (roster && !roster.includes(userId)) return notFound();

    // The SUBJECT must belong to this org too. Without this, the orgId in the
    // path would gate only the caller, and a member of any org could read any
    // user's avatar anywhere by guessing a user id.
    //
    // Unfiltered deliberately: a removed member's face still sits on the
    // comments and history they left behind, which this caller can already
    // see, so their avatar has to keep resolving. The default client hides
    // `removedAt` rows and would 404 them into broken images.
    const member = await prismaUnfiltered.orgMember.findUnique({
      where: { orgId_userId: { orgId, userId } },
      select: { userId: true },
    });
    if (!member) return notFound();

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { avatarUrl: true } });
    // Only `data:` avatars are served from here. An absolute http(s) avatar is
    // handed to the browser unchanged by `avatarSrc()`, so it never asks us for
    // one — and redirecting to a stored value would make this an open redirect.
    const stored = user?.avatarUrl ?? null;
    const decoded = stored ? decodeAvatarDataUri(stored) : null;
    if (!stored || !decoded) return notFound();

    // Immutable only when the URL names THESE bytes. A stale payload can ask
    // for an old `?v` after the picture changed; caching the new bytes under
    // that old URL for a year would show the wrong picture if the user later
    // switched back. Missing or old `v`: same bytes, revalidated every time.
    // A repeated `v` counts by its first value (`searchParams.get`).
    const current = new URL(request.url).searchParams.get("v") === avatarVersion(stored);

    return new Response(decoded.bytes, {
      headers: {
        "content-type": decoded.contentType,
        "content-length": String(decoded.bytes.byteLength),
        // The content type comes from a stored, user-supplied string. The
        // decoder allowlists raster images, and this stops a browser from
        // sniffing its way to any other conclusion.
        "x-content-type-options": "nosniff",
        // Immutable only for the matching `?v`: `avatarSrc()` versions the URL
        // by a hash of the content, so the bytes behind it never change.
        // Private because an avatar is visible to this org, not to shared caches.
        "cache-control": current ? "private, max-age=31536000, immutable" : "private, no-cache",
      },
    });
  } catch (error) {
    // An unknown org 404s from `orgContext`. Never cached either, like every
    // other 404 here, so a restored org or member shows at once.
    const res = handleApiError(error);
    if (res.status === 404) res.headers.set("cache-control", "no-store");
    return res;
  }
}
