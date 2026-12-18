import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { canReadProject } from "@/lib/rbac/project-access";
import { redirect, notFound } from "next/navigation";
import { canManageProject } from "@/lib/rbac/scope";
import { ProjectMembersManager } from "@/components/projects/project-members-manager";
import { ProjectTeamsSection } from "@/components/projects/project-teams-section";
import { escapeLike } from "@/lib/query/like";
import { Permission } from "@/lib/rbac/permissions";

type PageParams = {
  params: Promise<{ orgSlug: string; projectKey: string }>;
};

export default async function ProjectMembersPage({ params }: PageParams) {
  const { orgSlug, projectKey } = await params;

  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: {
      orgId: ctx.orgId,
      key: { equals: escapeLike(projectKey), mode: "insensitive" },
      archived: false,
    },
    select: { id: true, name: true },
  });
  if (!project || !(await canReadProject(ctx, project.id))) notFound();

  // Inheriting check: org admins (PROJECT_MANAGE) or a MANAGER of this project
  // can edit; everyone else sees it read-only.
  const canManage = await canManageProject(ctx, project.id);
  // Adding people is the roster gate exactly (`requireRosterManage`): PROJECT_MANAGE
  // on this project, which the default PROJECT_UPDATE check above can differ from.
  const canManageRoster = await canManageProject(ctx, project.id, Permission.PROJECT_MANAGE);

  return (
    <div className="mx-auto max-w-3xl pb-6">
      <ProjectMembersManager
        orgId={ctx.orgId}
        projectId={project.id}
        projectName={project.name}
        canManage={canManage}
        canManageRoster={canManageRoster}
      />
      <ProjectTeamsSection
        orgId={ctx.orgId}
        projectId={project.id}
        canManage={canManage}
      />
    </div>
  );
}
