"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOrgQueryKey } from "@/lib/query/keys";
import { FetchError } from "@/lib/query/json-fetcher";
import { cn } from "@/lib/utils";
import { unitNoun, type CapacityUnit } from "@/lib/intervals/sprint-planning";
import { getCapacity, type BatchCapacity } from "./api";

export interface CapacityTabProps {
  orgId: string;
  projectId: string;
  batchId: string;
  /** The unit the page was loaded with. */
  unit: CapacityUnit;
  /** The revision the page last saved (or loaded). */
  savedRevision: number;
  /** True when no save is pending, unsaved, running or failed. */
  saved: boolean;
  /**
   * Load the plan again, only if nothing was typed and nothing saved
   * meanwhile. True when the page took the new plan.
   */
  onReload: () => Promise<boolean>;
  /** True while the plan's items are being created: Reload does nothing. */
  frozen?: boolean;
}

type Numbers = BatchCapacity["sprints"][number]["total"];
type Sprint = BatchCapacity["sprints"][number];

const CHECKING = "Checking your latest changes…";

/**
 * The Review step's Capacity tab: per sprint the plan's rows name, the load
 * already there, what the plan adds, and the stored capacity. The server
 * computes everything; this only shows it, and only when the numbers are for
 * the plan as saved: from an answer received since the tab opened, for the
 * page's saved revision, with no save pending.
 */
export function CapacityTab({ orgId, projectId, batchId, unit, savedRevision, saved, onReload, frozen = false }: CapacityTabProps) {
  const queryKey = useOrgQueryKey("work-item-batch-capacity", batchId, savedRevision);
  // Answers from before this opening of the tab are never shown.
  const [openedAt] = useState(() => Date.now());
  const q = useQuery({
    queryKey,
    // The signal lets leaving the tab cancel the request, so reopening it
    // starts a new one rather than waiting on the old answer.
    queryFn: ({ signal }) => getCapacity(orgId, projectId, batchId, signal),
    enabled: saved,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const fresh = q.data && q.dataUpdatedAt >= openedAt && !q.isFetching ? q.data : null;

  // An answer for an older revision: ask again (once per answer).
  const askedFor = useRef<number>(0);
  const refetch = q.refetch;
  useEffect(() => {
    if (saved && fresh && fresh.revision < savedRevision && askedFor.current !== q.dataUpdatedAt) {
      askedFor.current = q.dataUpdatedAt;
      void refetch();
    }
  }, [saved, fresh, savedRevision, q.dataUpdatedAt, refetch]);

  const [reloading, setReloading] = useState(false);
  const reload = async () => {
    setReloading(true);
    try {
      // Not taken (something changed during the fetch): ask for numbers again.
      if (!(await onReload())) void refetch();
    } finally {
      setReloading(false);
    }
  };
  // After a 409: adopt the plan's real status; never ask for numbers again.
  const reloadPlan = async () => {
    setReloading(true);
    try {
      await onReload();
    } finally {
      setReloading(false);
    }
  };

  if (!saved) return <Status>{CHECKING}</Status>;
  if (q.isError) {
    const status = q.error instanceof FetchError ? q.error.status : null;
    if (status === 403) return <Status>You can&apos;t see capacity for this project.</Status>;
    if (status === 404) return <Status>This plan wasn&apos;t found. It may have been discarded.</Status>;
    if (status === 409) {
      // Asking again would get the same answer: load the plan instead, so the
      // page shows its real status (only if nothing here is unsaved).
      return (
        <Status>
          This plan is no longer a draft.{" "}
          <Button size="xs" variant="outline" disabled={reloading || frozen} onClick={() => void reloadPlan()}>
            Reload plan
          </Button>
        </Status>
      );
    }
    return (
      <Status>
        Couldn&apos;t load capacity.{" "}
        <Button size="xs" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </Status>
    );
  }
  if (!fresh || fresh.revision < savedRevision) return <Status>Loading capacity…</Status>;
  if (fresh.revision > savedRevision) {
    return (
      <Status>
        This plan changed in another tab or window.{" "}
        <Button size="xs" variant="outline" disabled={reloading || frozen} onClick={() => void reload()}>
          Reload
        </Button>
      </Status>
    );
  }
  if (fresh.unit !== unit) return <Status>This project&apos;s settings changed. Refresh the page.</Status>;

  return <CapacityView data={fresh} />;
}

function Status({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm" role="status" aria-live="polite">
      {children}
    </p>
  );
}

function CapacityView({ data }: { data: BatchCapacity }) {
  const unitLabel = unitNoun(data.unit);
  const notes: string[] = [];
  if (!data.hasTemplate) {
    notes.push(
      `This project has no template: load is in ${unitLabel}, and capacity is shown as set in sprint planning (hours). Over and under are not shown.`,
    );
  }
  if (data.loadUnavailable) notes.push("Existing load unavailable: you can see capacity and what this plan adds.");
  if (data.peopleUnavailable) notes.push("People and teams unavailable: only each sprint's totals are shown.");
  const counts: string[] = [];
  if (data.notCountedOnPi) {
    counts.push(`${data.notCountedOnPi} ${data.notCountedOnPi === 1 ? "row" : "rows"} on the PI itself ${data.notCountedOnPi === 1 ? "is" : "are"} not counted.`);
  }
  if (data.notCounted) {
    counts.push(`${data.notCounted} ${data.notCounted === 1 ? "row" : "rows"} not counted: fix ${data.notCounted === 1 ? "its" : "their"} estimate or sprint.`);
  }

  return (
    <div className="space-y-4" data-capacity>
      <p className="text-sm text-muted-foreground">
        Load is in {unitLabel}: every item in the sprint you can see, done or not; archived items are not counted. People are counted by primary assignee.
      </p>
      {[...notes, ...counts].map((n) => (
        <p key={n} className="text-sm">
          {n}
        </p>
      ))}
      {data.sprints.length === 0 ? (
        <p className="text-sm text-muted-foreground">No rows are in a sprint yet.</p>
      ) : (
        data.sprints.map((s) => <SprintCapacity key={s.intervalId} sprint={s} data={data} />)
      )}
    </div>
  );
}

function SprintCapacity({ sprint, data }: { sprint: Sprint; data: BatchCapacity }) {
  return (
    <section aria-label={sprint.name} className="space-y-2">
      <h3 className="text-sm font-semibold">{sprint.name}</h3>
      <CapacityTable caption={`Total, ${sprint.name}`} head="Sprint" data={data} rows={[{ key: "total", name: "Total", n: sprint.total }]} />
      {sprint.people ? (
        <CapacityTable
          caption={`People, ${sprint.name}`}
          head="Person"
          data={data}
          rows={sprint.people.map((p) => ({ key: p.userId, name: p.name, n: p, noCapacity: p.userId === "unassigned" }))}
        />
      ) : null}
      {sprint.teams ? (
        <CapacityTable
          caption={`Teams, ${sprint.name}`}
          head="Team"
          data={data}
          rows={sprint.teams.map((t) => ({
            key: t.teamId,
            name: t.shared ? `${t.name} (shared)` : t.name,
            n: t,
            noCapacity: t.teamId === "no_team",
            capacityNote: t.capacitySet === "some" ? `${t.setCount} of ${t.memberCount} set` : undefined,
          }))}
        />
      ) : null}
    </section>
  );
}

const show = (n: number | null) => (n === null ? "—" : String(n));

function CapacityTable({
  caption,
  head,
  data,
  rows,
}: {
  caption: string;
  head: string;
  data: BatchCapacity;
  /** noCapacity: a row that can never have capacity (Unassigned, No team): "—" and no status. */
  rows: { key: string; name: string; n: Numbers; capacityNote?: string; noCapacity?: boolean }[];
}) {
  if (rows.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm" aria-label={caption}>
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5">{head}</th>
            <th scope="col" className="px-2 py-1.5 text-right">Before</th>
            <th scope="col" className="px-2 py-1.5 text-right">Added</th>
            <th scope="col" className="px-2 py-1.5 text-right">After</th>
            <th scope="col" className="px-2 py-1.5 text-right">Capacity</th>
            <th scope="col" className="px-2 py-1.5">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t">
              <th scope="row" className="px-2 py-1.5 text-left font-normal">{r.name}</th>
              <td className="px-2 py-1.5 text-right tabular-nums">{show(r.n.before)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{show(r.n.added)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{show(r.n.after)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">
                {r.noCapacity ? "—" : r.n.capacity === null ? "Not set" : data.hasTemplate ? String(r.n.capacity) : `${r.n.capacity} hours`}
                {r.capacityNote ? <span className="block text-xs text-muted-foreground">{r.capacityNote}</span> : null}
              </td>
              <td className={cn("px-2 py-1.5", r.n.over && "text-[var(--status-review-text)]")}>
                {r.noCapacity ? (
                  ""
                ) : r.n.over === true ? (
                  <span className="inline-flex items-center gap-1">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                    Over capacity
                  </span>
                ) : r.n.over === false ? (
                  "Within capacity"
                ) : (
                  ""
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
