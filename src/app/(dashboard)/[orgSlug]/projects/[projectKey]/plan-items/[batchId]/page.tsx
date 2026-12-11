import { Suspense } from "react";
import { redirect, notFound } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { canReadProject } from "@/lib/rbac/project-access";
import { escapeLike } from "@/lib/query/like";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { PlanEditor } from "@/components/plan-items/plan-editor";
import { capacityUnitForSector } from "@/lib/intervals/sprint-planning";

type PageParams = { params: Promise<{ orgSlug: string; projectKey: string; batchId: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One draft plan: setup, the grid of rows, and the checks. */
export default function PlanEditorPage({ params }: PageParams) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PlanEditorContent params={params} />
    </Suspense>
  );
}

async function PlanEditorContent({ params }: PageParams) {
  const { orgSlug, projectKey, batchId } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: { orgId: ctx.orgId, key: { equals: escapeLike(projectKey), mode: "insensitive" }, archived: false },
    select: { id: true, key: true, name: true, projectTemplate: { select: { sector: true } } },
  });
  if (!project || !(await canReadProject(ctx, project.id))) notFound();
  if (!UUID.test(batchId)) notFound();

  // The plan itself is loaded by the page in the browser, through the API,
  // which serves only the caller's own plans in this project.
  return (
    <PlanEditor
      orgId={ctx.orgId}
      orgSlug={orgSlug}
      projectId={project.id}
      projectKey={project.key}
      projectName={project.name}
      batchId={batchId.toLowerCase()}
      unit={capacityUnitForSector(project.projectTemplate?.sector || "software")}
    />
  );
}
