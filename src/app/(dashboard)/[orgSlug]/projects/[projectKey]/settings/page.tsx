import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { canReadProject } from "@/lib/rbac/project-access";
import { narrowBoards } from "@/lib/rbac/board-access";
import { redirect, notFound } from "next/navigation";
import { ProjectSettingsClient } from "./project-settings-client";
import { MentionedIn } from "@/components/mentions/mentioned-in";
import { ProjectFeeTerms } from "@/components/finance/project-fee-terms";
import { hasPermission, Permission } from "@/lib/rbac/permissions";
import { escapeLike } from "@/lib/query/like";
import { isTeamLayout } from "@/lib/projects/team-layout";
import { canAdministerProject } from "@/lib/rbac/require-project-manage";
import { canManageProject } from "@/lib/rbac/scope";

type PageParams = { params: Promise<{ orgSlug: string; projectKey: string }> };

export default async function ProjectSettingsPage({ params }: PageParams) {
  const { orgSlug, projectKey } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: {
      orgId: ctx.orgId,
      key: { equals: escapeLike(projectKey), mode: "insensitive" },
    },
    select: {
      id: true,
      name: true,
      key: true,
      description: true,
      enabledFeatures: true,
      krLinkTypeId: true,
      objectiveLinkTypeId: true,
      settings: true,
      // For the "Default boards" section. Ordered as the board strip orders
      // them so the settings list matches what people actually see.
      boards: {
        select: { id: true, name: true, type: true, teamId: true },
        orderBy: { sortOrder: "asc" },
      },
      teamScopedAccess: true,
    },
  });

  if (!project || !(await canReadProject(ctx, project.id))) notFound();

  // Team layout (USMCPO-58). The toggle shows exactly when the project PUT
  // would accept the change: its general gate (`canAdministerProject`, as
  // `requireProjectManage`) AND the `teamLayout` gate itself (a manager of this
  // project or an org admin, never an API key).
  const teamLayout = isTeamLayout(project);
  const canManageTeamLayout =
    !ctx.isApiKey &&
    (await canAdministerProject(ctx, project.id, Permission.PROJECT_UPDATE)) &&
    (await canManageProject(ctx, project.id, Permission.PROJECT_MANAGE));

  // Only the boards this person may see, as the board strip, the board page and
  // the boards API already narrow them. Listing every board here named a team's
  // boards to people outside that team.
  const boards = (await narrowBoards(ctx, project.id, project.boards)).map(({ id, name, type }) => ({
    id,
    name,
    type,
  }));

  const disabledBoardTypes =
    ((project.settings as { disabledBoardTypes?: string[] } | null)?.disabledBoardTypes) ?? [];
  // The PROJECT-WIDE baseline of boards hidden from the strip. layout.tsx has
  // always read this (`tp.hiddenBoardIds ?? projectSettings.hiddenBoardIds`)
  // but nothing ever wrote it — the mechanism existed with no way to set it.
  const hiddenBoardIds =
    ((project.settings as { hiddenBoardIds?: string[] } | null)?.hiddenBoardIds) ?? [];

  const own = (project.settings as { closingRule?: unknown } | null)?.closingRule;
  const closingRuleChoice = typeof own === "boolean" ? own : null;

  // No PageShell here: the project layout already renders the project name as
  // the page's single <h1>; this section uses an <h2> so we don't stack two H1s.
  return (
    <div className="mx-auto max-w-5xl p-8">
      <h2 className="mb-8 text-2xl font-semibold tracking-tight">
        Project Settings
      </h2>
      <ProjectSettingsClient
        orgId={ctx.orgId}
        orgSlug={orgSlug}
        projectId={project.id}
        projectName={project.name}
        projectKey={project.key}
        projectDescription={project.description ?? ""}
        enabledFeatures={project.enabledFeatures}
        disabledBoardTypes={disabledBoardTypes}
        krLinkTypeId={project.krLinkTypeId}
        objectiveLinkTypeId={project.objectiveLinkTypeId}
        boards={boards}
        hiddenBoardIds={hiddenBoardIds}
        teamScopedAccess={project.teamScopedAccess}
        closingRule={closingRuleChoice}
        teamLayout={teamLayout}
        canManageTeamLayout={canManageTeamLayout}
      />
      {/* Finance data: only for those who can read it (the route gates it too). */}
      {hasPermission(ctx.permissions, Permission.FINANCE_READ) && (
        <ProjectFeeTerms orgId={ctx.orgId} projectId={project.id} />
      )}
      <MentionedIn
        orgId={ctx.orgId}
        type="project"
        id={project.id}
        className="mt-8 border-t pt-6"
      />
    </div>
  );
}
