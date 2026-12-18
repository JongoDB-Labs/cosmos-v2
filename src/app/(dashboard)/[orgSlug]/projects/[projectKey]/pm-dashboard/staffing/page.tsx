import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { canReadProject } from "@/lib/rbac/project-access";
import { redirect, notFound } from "next/navigation";
import { StaffingTracker } from "@/components/pm-dashboard/staffing-tracker";
import { escapeLike } from "@/lib/query/like";
import { canAdministerProject } from "@/lib/rbac/require-project-manage";
import { canManageProject } from "@/lib/rbac/scope";
import { Permission } from "@/lib/rbac/permissions";

type PageParams = { params: Promise<{ orgSlug: string; projectKey: string }> };

export default async function StaffingPage({ params }: PageParams) {
  const { orgSlug, projectKey } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: { orgId: ctx.orgId, key: { equals: escapeLike(projectKey), mode: "insensitive" }, archived: false },
    select: { id: true },
  });
  if (!project || !(await canReadProject(ctx, project.id))) notFound();

  // The staffing PATCH admits the org-wide PROJECT_UPDATE bit OR a manager of
  // this project; a role change also needs PROJECT_MANAGE on this project. The
  // page asks the same questions so it never offers a field that would 403.
  const [canEdit, canSetRole] = await Promise.all([
    canAdministerProject(ctx, project.id, Permission.PROJECT_UPDATE),
    canManageProject(ctx, project.id, Permission.PROJECT_MANAGE),
  ]);

  return (
    <StaffingTracker
      orgId={ctx.orgId}
      projectId={project.id}
      canEdit={canEdit}
      canSetRole={canEdit && canSetRole && !ctx.isApiKey}
    />
  );
}
