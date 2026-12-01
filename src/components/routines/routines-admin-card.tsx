"use client";

/**
 * Admin view of the org's Cosmo routines, on the Agent policy page: the org
 * switch, and every routine's owner, name, check, schedule and status, with
 * pause and delete. What a routine found stays with its owner: it isn't here.
 */
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { useBrand } from "@/components/providers/brand-provider";
import { apiErrorText } from "@/components/work-items/cql/use-saved-filters";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { describeSchedule } from "@/lib/query/schedule";
import { CHECK_LABELS, type RoutineCheck } from "@/lib/routines/types";

interface OrgRoutine {
  id: string;
  name: string;
  check: RoutineCheck;
  cron: string;
  timezone: string;
  nextRunAt: string;
  pausedAt: string | null;
  pausedReason: string | null;
  pausedBy: "OWNER" | "ADMIN" | "SYSTEM" | null;
  owner: { id: string; displayName: string };
  lastRun: { status: string; createdAt: string } | null;
}

export function RoutinesAdminCard({ orgId }: { orgId: string }) {
  const brand = useBrand();
  const base = `/api/v1/orgs/${orgId}/routines`;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: useOrgQueryKey("routines-org"),
    queryFn: () => jsonFetch<{ enabled: boolean; routines: OrgRoutine[] }>(`${base}/org`),
  });
  const invalidate = [["routines-org"], ["routines"]];
  const toggle = useOrgMutation({
    mutationFn: (enabled: boolean) => jsonFetch(`${base}/org`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    invalidate,
    onError: (e) => toast.error(apiErrorText(e, "Couldn't change the setting.")),
  });
  const pause = useOrgMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) => jsonFetch(`${base}/${id}`, { method: "PATCH", body: JSON.stringify({ paused }) }),
    invalidate,
    onError: (e) => toast.error(apiErrorText(e, "Couldn't change the routine.")),
  });
  const remove = useOrgMutation({
    mutationFn: (id: string) => jsonFetch(`${base}/${id}`, { method: "DELETE" }),
    invalidate,
    onError: (e) => toast.error(apiErrorText(e, "Couldn't delete the routine.")),
  });

  return (
    <SectionCard
      icon={CalendarClock}
      title={`${brand.agentName} routines`}
      description="Personal checks members schedule (possible duplicates, stale items). They use no AI model and change nothing. You can pause or delete one; what it finds is visible only to its owner."
    >
      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : isError || !data ? (
        <LoadError title="Couldn't load routines" onRetry={() => refetch()} />
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span id="routines-enabled-label" className="text-sm">
              Allow routines in this organization
            </span>
            <ToggleSwitch
              checked={data.enabled}
              onCheckedChange={(v) => toggle.mutate(v)}
              disabled={toggle.isPending}
              aria-label="Allow routines in this organization"
            />
          </div>
          {data.routines.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No one has a routine yet.</p>
          ) : (
            <ul aria-label="Routines in this organization" className="divide-y divide-[var(--border)] text-sm">
              {data.routines.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="font-medium">{r.name}</span>
                    <span className="text-[var(--text-muted)]"> · {r.owner.displayName} · {CHECK_LABELS[r.check]} · {describeSchedule(r.cron)} ({r.timezone})</span>
                    <span className="block text-xs text-[var(--text-muted)]">
                      {r.pausedAt ? `Paused: ${r.pausedReason ?? "paused"}` : `Next run: ${new Date(r.nextRunAt).toLocaleString()}`}
                      {r.lastRun ? ` · Last run: ${r.lastRun.status.toLowerCase().replace("_", " ")}` : ""}
                    </span>
                  </span>
                  <span className="flex gap-1">
                    {/* Paused by its owner or by the system: an admin's Pause still
                        takes over, so the owner can't lift it by resuming. */}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => pause.mutate({ id: r.id, paused: r.pausedBy !== "ADMIN" })}
                      disabled={pause.isPending}
                    >
                      {r.pausedBy === "ADMIN" ? "Resume" : "Pause"}
                    </Button>
                    <ConfirmButton size="sm" variant="ghost" confirmLabel="Delete routine" pending={remove.isPending} onConfirm={() => remove.mutate(r.id)}>
                      Delete
                    </ConfirmButton>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </SectionCard>
  );
}
