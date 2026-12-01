"use client";

/**
 * The Routines page: your Cosmo routines, what each last found, and the
 * actions on a finding. Everything shown is re-read as you by the server, so
 * an item you can no longer open is simply not here.
 */
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, Copy, Hourglass, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { MergeWorkItemDialog } from "@/components/work-items/merge-work-item-dialog";
import { apiErrorText } from "@/components/work-items/cql/use-saved-filters";
import { useDrawers } from "@/components/drawers/drawer-provider";
import { useBrand } from "@/components/providers/brand-provider";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey, useOrgSlug } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { describeSchedule } from "@/lib/query/schedule";
import { CHECK_LABELS } from "@/lib/routines/types";
import { RoutineDialog, type RoutineRow } from "./routine-dialog";

interface ListResponse {
  enabled: boolean;
  routines: RoutineRow[];
  projects: { id: string; key: string; name: string }[];
  limits: { perUser: number };
}

interface FindingItem {
  id: string;
  key: string;
  ticketNumber: number;
  title: string;
  projectId: string;
  statusSince: string | null;
  createdAt: string;
}

interface FindingsResponse {
  run: { id: string; status: string; truncated: boolean; totalCount: number | null; createdAt: string; trigger: string } | null;
  duplicates: { a: FindingItem; b: FindingItem; score: number }[];
  stale: FindingItem[];
}

const STATUS_TEXT: Record<string, string> = {
  PENDING: "Running",
  SUCCESS: "Found something",
  NO_FINDINGS: "Nothing found",
  FAILED: "Failed",
  MISSED: "Missed (background jobs were down)",
  SKIPPED: "Skipped",
};

export function RoutinesPanel({ orgId }: { orgId: string }) {
  const queryKey = useOrgQueryKey("routines");
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey,
    queryFn: () => jsonFetch<ListResponse>(`/api/v1/orgs/${orgId}/routines`),
  });
  const brand = useBrand();
  const [dialog, setDialog] = useState<{ open: boolean; editing: RoutineRow | null }>({ open: false, editing: null });

  if (isLoading) return <Skeleton className="h-48 w-full" />;
  if (isError || !data) return <LoadError title="Couldn't load your routines" onRetry={() => refetch()} />;

  const atLimit = data.routines.length >= data.limits.perUser;
  return (
    <div className="space-y-4">
      {!data.enabled && (
        <p role="status" className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-3 text-sm">
          An admin has turned routines off for this organization. Existing routines don&apos;t run until they&apos;re turned back on.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-[var(--text-muted)]">
          {data.routines.length} of {data.limits.perUser} routines. {brand.agentName} tells you in the bell when a routine finds something new.
        </p>
        <Button onClick={() => setDialog({ open: true, editing: null })} disabled={!data.enabled || atLimit}>
          <Plus className="mr-1 h-4 w-4" aria-hidden />
          New routine
        </Button>
      </div>

      {data.routines.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No routines yet"
          description={`Ask ${brand.agentName} to look for possible duplicates or items stuck in one status, every day or every week.`}
        />
      ) : (
        <ul aria-label="Routines" className="space-y-3">
          {data.routines.map((r) => (
            <RoutineCard key={r.id} orgId={orgId} routine={r} onEdit={() => setDialog({ open: true, editing: r })} />
          ))}
        </ul>
      )}

      <RoutineDialog
        orgId={orgId}
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        projects={data.projects}
        editing={dialog.editing}
      />
    </div>
  );
}

function RoutineCard({ orgId, routine, onEdit }: { orgId: string; routine: RoutineRow; onEdit: () => void }) {
  const base = `/api/v1/orgs/${orgId}/routines/${routine.id}`;
  const invalidate = [["routines"], ["routine-findings", routine.id]];
  const [showFindings, setShowFindings] = useState(false);
  const runNow = useOrgMutation({
    mutationFn: () => jsonFetch(`${base}/run`, { method: "POST" }),
    invalidate,
    onSuccess: () => {
      setShowFindings(true);
      toast.success("Routine ran");
    },
    onError: (e) => toast.error(apiErrorText(e, "Couldn't run the routine.")),
  });
  const pause = useOrgMutation({
    mutationFn: (paused: boolean) => jsonFetch(base, { method: "PATCH", body: JSON.stringify({ paused }) }),
    invalidate,
    onError: (e) => toast.error(apiErrorText(e, "Couldn't change the routine.")),
  });
  const remove = useOrgMutation({
    mutationFn: () => jsonFetch(base, { method: "DELETE" }),
    invalidate: [["routines"]],
    onError: (e) => toast.error(apiErrorText(e, "Couldn't delete the routine.")),
  });
  const Icon = routine.check === "DUPLICATES" ? Copy : Hourglass;
  const last = routine.lastRun;
  const detail = routine.check === "STALE" ? ` · no status change in ${routine.params.days ?? "?"} days${routine.params.onlyMine ? " · only mine" : ""}` : "";

  return (
    <li className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4" aria-label={routine.name}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Icon className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
            {routine.name}
            {routine.pausedAt && <Badge>Paused</Badge>}
          </h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {CHECK_LABELS[routine.check]}
            {detail} · {routine.projectIds.length ? `${routine.projectIds.length} project${routine.projectIds.length === 1 ? "" : "s"}` : "all my projects"} ·{" "}
            {describeSchedule(routine.cron)} ({routine.timezone})
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {routine.pausedAt ? `Paused: ${routine.pausedReason ?? "paused"}` : `Next run: ${new Date(routine.nextRunAt).toLocaleString()}`}
            {last ? ` · Last run: ${STATUS_TEXT[last.status] ?? last.status}${last.error && last.status !== "SUCCESS" ? ` (${last.error})` : ""}` : " · Not run yet"}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => runNow.mutate()} disabled={runNow.isPending || !!routine.pausedAt}>
            {runNow.isPending ? "Running…" : "Run now"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setShowFindings((v) => !v)} aria-expanded={showFindings}>
            {showFindings ? "Hide findings" : "Show findings"}
          </Button>
          <Button size="sm" variant="ghost" onClick={onEdit}>
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => pause.mutate(!routine.pausedAt)}
            disabled={pause.isPending || (routine.pausedBy === "ADMIN" && !!routine.pausedAt)}
          >
            {routine.pausedAt ? "Resume" : "Pause"}
          </Button>
          <ConfirmButton size="sm" variant="ghost" confirmLabel="Delete routine" pending={remove.isPending} onConfirm={() => remove.mutate()}>
            Delete
          </ConfirmButton>
        </div>
      </div>
      {showFindings && <Findings orgId={orgId} routine={routine} />}
    </li>
  );
}

function Findings({ orgId, routine }: { orgId: string; routine: RoutineRow }) {
  const orgSlug = useOrgSlug();
  const brand = useBrand();
  const { open } = useDrawers();
  const base = `/api/v1/orgs/${orgId}/routines/${routine.id}`;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: useOrgQueryKey("routine-findings", routine.id),
    queryFn: () => jsonFetch<FindingsResponse>(`${base}/findings`),
  });
  const dismiss = useOrgMutation({
    mutationFn: (pair: { a: string; b: string }) => jsonFetch(`${base}/dismissals`, { method: "POST", body: JSON.stringify(pair) }),
    invalidate: [["routine-findings", routine.id]],
    onError: (e) => toast.error(apiErrorText(e, "Couldn't mark the pair.")),
  });
  const [merging, setMerging] = useState<{ a: FindingItem; b: FindingItem } | null>(null);
  const [mergePending, setMergePending] = useState(false);

  if (isLoading) return <Skeleton className="mt-3 h-20 w-full" />;
  if (isError || !data) return <LoadError title="Couldn't load the findings" onRetry={() => refetch()} />;
  if (!data.run) return <p className="mt-3 text-sm text-[var(--text-muted)]">No results yet. Press Run now, or wait for the next run.</p>;

  const href = (id: string) => `/${orgSlug}/work-items?item=${id}`;
  const keys = routine.check === "DUPLICATES" ? data.duplicates.flatMap((d) => [d.a.key, d.b.key]) : data.stale.map((s) => s.key);
  const empty = routine.check === "DUPLICATES" ? data.duplicates.length === 0 : data.stale.length === 0;

  async function merge(intoId: string) {
    if (!merging) return;
    setMergePending(true);
    try {
      await jsonFetch(`/api/v1/orgs/${orgId}/projects/${merging.a.projectId}/work-items/${merging.a.id}/merge`, { method: "POST", body: JSON.stringify({ intoId }) });
      toast.success(`Merged ${merging.a.key} into ${merging.b.key}`);
      // Merged: the pair is settled for this routine too.
      await dismiss.mutateAsync({ a: merging.a.id, b: merging.b.id });
      setMerging(null);
    } catch (e) {
      toast.error(apiErrorText(e, "Couldn't merge."));
    } finally {
      setMergePending(false);
    }
  }

  return (
    <section aria-label={`Findings for ${routine.name}`} className="mt-3 space-y-2 border-t border-[var(--border)] pt-3">
      <p className="text-xs text-[var(--text-muted)]">
        From the run at {new Date(data.run.createdAt).toLocaleString()}
        {data.run.truncated ? " · Some items weren't checked because a limit was reached; choose fewer projects to check them all." : ""}
      </p>
      {empty ? (
        <p className="text-sm">Nothing to show.</p>
      ) : routine.check === "DUPLICATES" ? (
        <ul aria-label="Possible duplicates" className="space-y-2">
          {data.duplicates.map((d) => (
            <li key={`${d.a.id}:${d.b.id}`} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0">
                <Link className="font-medium underline-offset-2 hover:underline" href={href(d.a.id)}>
                  {d.a.key}
                </Link>{" "}
                {d.a.title}
                <span className="mx-1 text-[var(--text-muted)]">and</span>
                <Link className="font-medium underline-offset-2 hover:underline" href={href(d.b.id)}>
                  {d.b.key}
                </Link>{" "}
                {d.b.title}
                <span className="ml-1 text-xs text-[var(--text-muted)]">({Math.round(d.score * 100)}% of words match)</span>
              </span>
              <span className="flex gap-1">
                <Button size="sm" variant="outline" onClick={() => setMerging(d)}>
                  Merge…
                </Button>
                <Button size="sm" variant="ghost" onClick={() => dismiss.mutate({ a: d.a.id, b: d.b.id })} aria-label={`Not a duplicate: ${d.a.key} and ${d.b.key}`}>
                  Not a duplicate
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ul aria-label="Stale items" className="space-y-1">
          {data.stale.map((s) => (
            <li key={s.id} className="text-sm">
              <Link className="font-medium underline-offset-2 hover:underline" href={href(s.id)}>
                {s.key}
              </Link>{" "}
              {s.title}
              <span className="ml-1 text-xs text-[var(--text-muted)]">{s.statusSince ? `in this status since ${new Date(s.statusSince).toLocaleDateString()}` : ""}</span>
            </li>
          ))}
          {data.run.totalCount !== null && data.run.totalCount > data.stale.length && (
            <li className="text-xs text-[var(--text-muted)]">Showing the {data.stale.length} stalest you can see.</li>
          )}
        </ul>
      )}
      {!empty && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            open("assistant", {
              body: `My ${brand.agentName} routine "${routine.name}" (${CHECK_LABELS[routine.check].toLowerCase()}) found these items: ${[...new Set(keys)].join(", ")}. Help me decide what to do with them.`,
              source: `routine:${routine.id}:${data.run!.id}`,
            })
          }
        >
          <Sparkles className="mr-1 h-4 w-4" aria-hidden />
          Ask {brand.agentName} about these
        </Button>
      )}
      <MergeWorkItemDialog
        // A fresh dialog per pair: nothing chosen for one pair carries to the next.
        key={merging ? `${merging.a.id}:${merging.b.id}` : "none"}
        open={!!merging}
        onClose={() => setMerging(null)}
        onConfirm={(intoId) => void merge(intoId)}
        pending={mergePending}
        sourceLabel={merging?.a.key ?? ""}
        candidates={merging ? [{ id: merging.b.id, ticketNumber: merging.b.ticketNumber, title: merging.b.title }] : []}
      />
    </section>
  );
}
