import { Suspense } from "react";
import { redirect, notFound } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { canReadProject } from "@/lib/rbac/project-access";
import { escapeLike } from "@/lib/query/like";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { PlanDraftsList } from "@/components/plan-items/plan-drafts-list";

type PageParams = { params: Promise<{ orgSlug: string; projectKey: string }> };

/**
 * Plan items: the caller's draft plans for this project. A plan is many work
 * items drafted and checked before any is created. Drafts are the creator's
 * own; the API refuses anyone else and every API key.
 */
export default function PlanItemsPage({ params }: PageParams) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PlanItemsContent params={params} />
    </Suspense>
  );
}

async function PlanItemsContent({ params }: PageParams) {
  const { orgSlug, projectKey } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: { orgId: ctx.orgId, key: { equals: escapeLike(projectKey), mode: "insensitive" }, archived: false },
    select: { id: true, key: true, name: true },
  });
  if (!project || !(await canReadProject(ctx, project.id))) notFound();

  return (
    <PlanDraftsList
      orgId={ctx.orgId}
      orgSlug={orgSlug}
      projectId={project.id}
      projectKey={project.key}
      projectName={project.name}
    />
  );
}
