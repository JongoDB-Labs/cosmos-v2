"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ListPlus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/components/ui/page-shell";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { LocalTimestamp } from "@/components/ui/local-timestamp";
import { useBrand } from "@/components/providers/brand-provider";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { FetchError } from "@/lib/query/json-fetcher";
import { createPlan, listPlans } from "./api";

export interface PlanDraftsListProps {
  orgId: string;
  orgSlug: string;
  projectId: string;
  projectKey: string;
  projectName: string;
}

export function PlanDraftsList({ orgId, orgSlug, projectId, projectKey, projectName }: PlanDraftsListProps) {
  const router = useRouter();
  const { agentName } = useBrand();
  const queryKey = useOrgQueryKey("work-item-batches", projectId);
  const plans = useQuery({ queryKey, queryFn: () => listPlans(orgId, projectId) });
  const planHref = (id: string) => `/${orgSlug}/projects/${projectKey}/plan-items/${id}`;

  const create = useOrgMutation({
    mutationFn: () => createPlan(orgId, projectId),
    invalidate: [["work-item-batches", projectId]],
    onSuccess: (plan) => router.push(planHref(plan.id)),
  });

  const forbidden = plans.error instanceof FetchError && plans.error.status === 403;

  return (
    <PageShell
      title="Plan items"
      description={`Draft many work items for ${projectName} and check them before anything is created.`}
      actions={
        forbidden ? null : (
          <Button onClick={() => create.mutate()} disabled={create.isPending} className="gap-2">
            <Plus className="h-4 w-4" /> New plan
          </Button>
        )
      }
    >
      {plans.isPending ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : forbidden ? (
        <EmptyState
          icon={ListPlus}
          title="You can't plan items here"
          description="Planning items needs permission to create work items in this project."
        />
      ) : plans.isError ? (
        <LoadError onRetry={() => plans.refetch()} />
      ) : plans.data.length === 0 ? (
        <EmptyState
          icon={ListPlus}
          title="No plans yet"
          description="Start a plan to draft Epics, Features and Stories in one grid. Nothing is created until you choose to."
        />
      ) : (
        <ul className="divide-y rounded-md border" aria-label="Your plans">
          {plans.data.map((p) => (
            <li key={p.id}>
              <Link href={planHref(p.id)} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-muted/50">
                <span className="font-medium">
                  Plan of {p.rowCount} {p.rowCount === 1 ? "item" : "items"}
                  {p.source === "ASSISTANT" ? <span className="ml-2 text-xs text-muted-foreground">drafted by {agentName}</span> : null}
                </span>
                <span className="text-sm text-muted-foreground">
                  Saved <LocalTimestamp value={p.updatedAt} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </PageShell>
  );
}
