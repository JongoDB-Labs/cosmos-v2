"use client";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { formatDateStable } from "@/lib/format/stable-date";
import type { Row } from "@/lib/work-items/batch/editor";
import type { BatchRefs } from "./api";
import { DefaultTeam } from "./batch-grid";

const NO_PI = "__none__";

export interface PlanSetupProps {
  refs: BatchRefs;
  piIntervalId: string | null;
  onPiChange: (id: string | null) => void;
  onNext: () => void;
  /** The plan's rows, for the default team. */
  rows: Row[];
  onRowsChange: (rows: Row[]) => void;
  frozen?: boolean;
}

const isPi = (kind: string) => kind === "PROGRAM_INCREMENT";
const day = (iso: string) => formatDateStable(iso.slice(0, 10));

/** Step 1: pick the PI, see its sprints, and see which types the plan can use. */
export function PlanSetup({ refs, piIntervalId, onPiChange, onNext, rows, onRowsChange, frozen = false }: PlanSetupProps) {
  const pis = refs.intervals.filter((i) => isPi(i.kind));
  const pi = refs.intervals.find((i) => i.id === piIntervalId) ?? null;
  const sprints = pi ? refs.intervals.filter((i) => i.parentId === pi.id) : [];
  const hasFeature = refs.types.some((t) => t.name.toLowerCase() === "feature" || t.key.toLowerCase().endsWith(".feature"));

  return (
    <div className="max-w-2xl space-y-6">
      <section className="space-y-2">
        <Label htmlFor="plan-pi">Program increment</Label>
        {!refs.sprintAccess ? (
          <p className="text-sm text-muted-foreground">You need sprint access to plan with sprints.</p>
        ) : (
          <>
            <SearchableSelect
              id="plan-pi"
              aria-label="Program increment"
              value={piIntervalId ?? NO_PI}
              disabled={frozen}
              onValueChange={(v) => onPiChange(!v || v === NO_PI ? null : v)}
              options={[
                { value: NO_PI, label: "No PI" },
                ...pis.map((p) => ({ value: p.id, label: p.name, description: `${day(p.startDate)} – ${day(p.endDate)}` })),
              ]}
              className="w-full"
            />
            {pis.length === 0 ? (
              <p className="text-sm text-muted-foreground">This project has no PIs. Rows can still use any sprint.</p>
            ) : null}
          </>
        )}
        {pi ? (
          <div className="rounded-md border p-3 text-sm">
            <p className="font-medium">
              {pi.name}: {day(pi.startDate)} – {day(pi.endDate)}
            </p>
            {sprints.length === 0 ? (
              <p className="text-muted-foreground">No sprints in this PI yet.</p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-muted-foreground" aria-label="Sprints in this PI">
                {sprints.map((s) => (
                  <li key={s.id}>
                    {s.name}: {day(s.startDate)} – {day(s.endDate)}
                    {s.status === "COMPLETED" ? " (completed)" : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>

      {refs.projectAccess && refs.teams.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">Team</h2>
          <p className="text-sm text-muted-foreground">Give every row that has no team the same team. Rows added later start with none.</p>
          <DefaultTeam rows={rows} refs={refs} onChange={onRowsChange} disabled={frozen} />
        </section>
      ) : null}

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Types you can use</h2>
        <p className="text-sm text-muted-foreground">{refs.types.map((t) => t.name).join(", ") || "None"}</p>
        {!hasFeature ? (
          <p className="text-sm text-muted-foreground" role="note">
            This project has no Feature type. An org admin can add one. You can still plan Epics and Stories.
          </p>
        ) : null}
      </section>

      <Button onClick={onNext} disabled={frozen}>Next: items</Button>
    </div>
  );
}
