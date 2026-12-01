import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth/session";
import { getBrand } from "@/lib/brand";
import { PageShell } from "@/components/ui/page-shell";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { NoPageAccess } from "@/components/ui/no-page-access";
import { canViewPage } from "@/lib/nav/page-access";
import { Permission, hasPermission } from "@/lib/rbac/permissions";
import { RoutinesPanel } from "@/components/routines/routines-panel";

type PageParams = { params: Promise<{ orgSlug: string }> };

/**
 * Cosmo routines: your scheduled duplicate and stale-item checks, and what
 * they found. Cache Components: `await params` and the cookie read live inside
 * the <Suspense> child, as on the other dashboard pages. The page holds no
 * data; the panel reads the routines API, which enforces the same rule.
 */
export default function RoutinesPage({ params }: PageParams) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Gate params={params} />
    </Suspense>
  );
}

async function Gate({ params }: PageParams) {
  const { orgSlug } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");
  const agent = getBrand().agentName;
  const allowed = canViewPage(ctx.permissions, "/assistant/routines") && hasPermission(ctx.permissions, Permission.ITEM_READ);
  return (
    <PageShell
      title={`${agent} routines`}
      description={`Checks ${agent} runs for you on a schedule: possible duplicates and items stuck in one status. Only you see what they find.`}
      maxWidth="5xl"
    >
      {allowed ? <RoutinesPanel orgId={ctx.orgId} /> : <NoPageAccess what="routines" />}
    </PageShell>
  );
}
