import { Suspense } from "react";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { redirect, notFound } from "next/navigation";
import { PageShell } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";
import {
  hasPermission,
  isPermissionSubset,
  maskFromDb,
  Permission,
} from "@/lib/rbac/permissions";
import { requireSystemAdmin } from "@/lib/internal/require-system-admin";
import { currentWorkRoleRefusal, grantableOrgRoles } from "@/lib/rbac/grant-ceiling";
import { avatarSrcsForPages, withAvatar } from "@/lib/users/avatar-srcs.server";
import { TeamTable } from "./team-table";
import { InviteMemberButton } from "./invite-member-button";
import { AccountRequestQueue } from "./account-request-queue";

type PageParams = { params: Promise<{ orgSlug: string }> };

export default function TeamPage({ params }: PageParams) {
  return (
    <Suspense fallback={<TeamPageSkeleton />}>
      <TeamPageContent params={params} />
    </Suspense>
  );
}

async function TeamPageContent({ params }: PageParams) {
  const { orgSlug } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const org = await prisma.organization.findUnique({ where: { id: ctx.orgId } });
  if (!org) notFound();

  // Platform admins get an extra "Delete account" affordance in the row menu
  // (global account deletion is a system-tier control, not org self-service).
  const platformAdmin = await requireSystemAdmin();
  const isPlatformAdmin = Boolean(platformAdmin);

  const canInvite = hasPermission(ctx.permissions, Permission.ORG_MANAGE_MEMBERS);

  // The member list is everyone's to see, as it is through the members API. The
  // pending invitations, the work-role catalogue and who holds which work role
  // are not: their APIs answer only to ORG_MANAGE_MEMBERS. This page used to
  // load them for every member and hand them to the client table, so a viewer
  // or guest received every invitee's email and intended role. Not loaded at
  // all without the permission, rather than loaded and hidden, because whatever
  // a server page loads is in the page it sends.
  const [members, invitations, workRoles, memberWorkRoles] = await Promise.all([
    prisma.orgMember.findMany({
      where: { orgId: ctx.orgId },
      select: {
        id: true,
        role: true,
        joinedAt: true,
        user: { select: { id: true, displayName: true, email: true, avatarUrl: true } },
      },
      orderBy: { joinedAt: "asc" },
    }),
    canInvite
      ? prisma.invitation.findMany({
          where: { orgId: ctx.orgId, expiresAt: { gt: new Date() } },
        })
      : [],
    // Grants are used ONLY for the server-side grantableRoleIds computation
    // below — stripped before workRoleOptions goes to the client.
    canInvite
      ? prisma.workRole.findMany({
          where: { orgId: ctx.orgId },
          select: { id: true, name: true, isBuiltIn: true, grants: true },
        })
      : [],
    canInvite
      ? prisma.orgMemberWorkRole.findMany({
          where: { orgMember: { orgId: ctx.orgId } },
          select: { orgMemberId: true, workRole: { select: { id: true, name: true } } },
          orderBy: { createdAt: "asc" },
        })
      : [],
  ]);

  // Avatars are stored as `data:` URIs; send a URL the browser fetches once.
  // A server page, read only by a signed-in browser: no API key to narrow by.
  const avatars = await avatarSrcsForPages(ctx.orgId, members.map((m) => m.user));

  const workRolesByMember = new Map<string, { id: string; name: string }[]>();
  for (const assignment of memberWorkRoles) {
    const list = workRolesByMember.get(assignment.orgMemberId) ?? [];
    list.push(assignment.workRole);
    workRolesByMember.set(assignment.orgMemberId, list);
  }

  const rows = [
    ...members.map((m) => ({
      kind: "member" as const,
      id: m.id,
      // The User id (distinct from the OrgMember id) — the platform-admin
      // "Delete account" action targets the global user, not the membership.
      userId: m.user.id,
      name: m.user.displayName,
      email: m.user.email,
      role: m.role,
      joined: m.joinedAt.toISOString(),
      avatarUrl: withAvatar(m.user, avatars).avatarUrl,
      workRoles: workRolesByMember.get(m.id) ?? [],
    })),
    ...invitations.map((i) => ({
      kind: "invite" as const,
      id: i.id,
      userId: null,
      name: "Invited",
      email: i.email,
      role: i.role,
      joined: i.createdAt.toISOString(),
      avatarUrl: null,
      workRoles: [] as { id: string; name: string }[],
    })),
  ];

  // Grant ceiling: an actor may only hand out a work-role whose grants are a
  // subset of their OWN basePermissions (role base | explicit override,
  // EXCLUDING work-role grants) — never their widened `permissions` — so a
  // self-assigned grant can't be laundered into assigning new roles. Mirrors
  // the same guard used by the work-roles API routes.
  const grantableRoleIds = workRoles
    .filter((r) => isPermissionSubset(maskFromDb(r.grants), ctx.basePermissions))
    .map((r) => r.id);
  // Taking a role away is the ceiling on current role, counted without the
  // org's restrictions, as the work-roles API counts it.
  const removableRoleIds = workRoles
    .filter((r) => currentWorkRoleRefusal(ctx, maskFromDb(r.grants)) === null)
    .map((r) => r.id);
  // The org roles the viewer may give, by the rule the server's own grant
  // ceiling applies (grant-ceiling.ts): both role pickers offer only these, so
  // nobody picks Admin to be refused it.
  const grantableRoles = canInvite ? grantableOrgRoles(ctx) : [];
  const canInviteAny = grantableRoles.some((r) => r !== "OWNER");
  const workRoleOptions = workRoles.map(({ id, name, isBuiltIn }) => ({
    id,
    name,
    isBuiltIn,
  }));

  // Pending account requests, for the same permission that governs inviting.
  // Read only when the viewer can act on them — there is no point fetching a
  // queue nobody on this page is allowed to decide.
  const pendingRequests = canInvite
    ? await prisma.accountRequest.findMany({
        where: { orgId: ctx.orgId, status: "PENDING" },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, email: true, note: true, createdAt: true },
      })
    : [];

  return (
    <PageShell
      tourAnchor="team"
      title="Org"
      description={`${members.length} members across ${org.name}`}
      actions={canInviteAny ? <InviteMemberButton orgId={ctx.orgId} grantableRoles={grantableRoles} /> : null}
    >
      <AccountRequestQueue
        orgId={ctx.orgId}
        requests={pendingRequests.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))}
      />
      <TeamTable
        rows={rows}
        workRoleOptions={workRoleOptions}
        grantableRoleIds={grantableRoleIds}
        removableRoleIds={removableRoleIds}
        grantableTiers={grantableRoles}
        isPlatformAdmin={isPlatformAdmin}
        currentUserId={ctx.userId}
        viewerIsOwner={ctx.orgRole === "OWNER"}
      />
    </PageShell>
  );
}

function TeamPageSkeleton() {
  return (
    <div className="mx-auto max-w-7xl p-8">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <Skeleton className="h-8 w-32" />
          <Skeleton className="mt-2 h-4 w-56" />
        </div>
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-b border-[var(--border)] p-4 last:border-b-0"
          >
            <Skeleton className="h-8 w-8 rounded-full" />
            <div className="flex-1">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="mt-1 h-3 w-48" />
            </div>
            <Skeleton className="h-5 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
