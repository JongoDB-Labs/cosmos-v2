import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ConnectedAppsList } from "@/components/settings/connected-apps-list";
import { ConnectedAppsPolicy } from "@/components/settings/connected-apps-policy";
import { McpClientSetup } from "@/components/mcp/client-setup";
import { PageShell } from "@/components/ui/page-shell";
import { SectionCard } from "@/components/ui/section-card";
import { Plug } from "lucide-react";
import { publicOriginFromHeaders } from "@/lib/auth/public-url";
import { listGrantsFor } from "@/lib/auth/oauth/manage.server";
import { mcpResource } from "@/lib/auth/oauth/http";
import { loadApiAccess } from "@/lib/auth/oauth/settings.server";
import { getAuthContext } from "@/lib/auth/session";
import { dehydrate, HydrationBoundary, makeServerQueryClient } from "@/lib/query/server";
import { Permission, hasPermission } from "@/lib/rbac/permissions";

export default async function ConnectedAppsPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");
  const access = (await loadApiAccess(ctx.orgId))!;
  const manages = hasPermission(ctx.permissions, Permission.SECURITY_MANAGE);
  const url = mcpResource(publicOriginFromHeaders(await headers()) ?? "");

  const qc = makeServerQueryClient();
  await qc.prefetchQuery({ queryKey: ["org", orgSlug, "connected-apps"], queryFn: () => listGrantsFor(ctx) });
  const { tenantClass, ...settings } = access;

  return (
    <PageShell title="Connected apps" description="AI apps, such as Claude Code, Codex and Cursor, that work in Cosmos as you">
      <div className="flex flex-col gap-8">
        {manages && <ConnectedAppsPolicy orgId={ctx.orgId} initial={settings} gov={tenantClass === "GOV"} />}
        {access.mcpServerEnabled ? (
          <SectionCard icon={Plug} title="Connect an app" description="Choose your AI app and follow its steps">
            <McpClientSetup url={url} />
          </SectionCard>
        ) : !manages && (
          <p className="text-sm text-muted-foreground">
            Your organization doesn&apos;t allow connected apps. A security admin can turn them on here.
          </p>
        )}
        <HydrationBoundary state={dehydrate(qc)}>
          <ConnectedAppsList orgId={ctx.orgId} currentUserId={ctx.userId} seesEveryone={manages} />
        </HydrationBoundary>
      </div>
    </PageShell>
  );
}
