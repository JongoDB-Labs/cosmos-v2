"use client";

import { useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Row } from "@/lib/work-items/batch/editor";
import { dayString, timelineModel, type TimelineLane } from "@/lib/work-items/batch/timeline";
import type { BatchRefs } from "./api";
import type { RowRef } from "./batch-grid";

export interface BatchTimelineProps {
  rows: Row[];
  refs: BatchRefs;
  /** The PI chosen on screen. Used only when it is a PI of this project. */
  piIntervalId: string | null;
  /** Open the Items step on this row (its index in the plan, and its tempId). */
  onOpenRow: (row: RowRef) => void;
}

const LABEL_WIDTH = "w-64";

/** A readable day, in UTC, as the plan's dates are. */
const fmt = (day: number) =>
  new Date(`${dayString(day)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function marks(lane: TimelineLane): string[] {
  const out: string[] = [];
  if (lane.outsideSprint) out.push("Outside its sprint");
  if (lane.dueAfterParent) out.push("Due after its parent");
  return out;
}

/**
 * The Review step's Timeline: one lane per planned row, nested by parent,
 * over the PI's sprints. Read-only and drawn from the rows on screen; it
 * makes no request. Bars and diamonds are buttons that open the row in Items.
 */
export function BatchTimeline({ rows, refs, piIntervalId, onOpenRow }: BatchTimelineProps) {
  const model = useMemo(() => timelineModel(rows, refs.intervals, piIntervalId), [rows, refs.intervals, piIntervalId]);
  const { axis } = model;

  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No items yet.</p>;

  const width = axis ? axis.end - axis.start + 1 : 1;
  const pct = (n: number) => `${(n / width) * 100}%`;

  return (
    <div className="space-y-4">
      {axis ? (
        <div className="overflow-x-auto rounded-md border">
          <div className="min-w-[760px] text-sm" role="group" aria-label="Timeline of planned items" data-timeline>
            <div className="flex border-b bg-muted/30 text-xs">
              <div className={cn(LABEL_WIDTH, "shrink-0 px-2 py-1.5 font-medium")}>Item</div>
              <div className="relative h-7 flex-1" aria-hidden>
                {model.bands.map((b) => (
                  <span
                    key={b.id}
                    className="absolute top-0 truncate px-1 py-1.5 text-foreground"
                    style={{ left: pct(b.start - axis.start), width: pct(b.end - b.start + 1) }}
                    title={b.name}
                  >
                    {b.kind === "pi" ? "" : b.name}
                  </span>
                ))}
              </div>
            </div>
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0 right-0 left-64" aria-hidden data-track>
                {model.bands.map((b) => (
                  <div
                    key={b.id}
                    data-band={b.name}
                    className={cn(
                      "absolute inset-y-0",
                      b.kind === "pi" ? "bg-muted/40" : "border-x border-dashed border-border bg-primary/5",
                    )}
                    style={{ left: pct(b.start - axis.start), width: pct(b.end - b.start + 1) }}
                  />
                ))}
              </div>
              <ul aria-label="Timeline rows">
                {model.lanes.map((lane) => {
                  const m = marks(lane);
                  const warn = m.length > 0;
                  const s = lane.shape;
                  const dates =
                    s.kind === "bar" ? `${fmt(s.start)} to ${fmt(s.end)}` : s.kind === "diamond" ? `on ${fmt(s.day)}` : "";
                  const name = [lane.label, dates, ...m].filter(Boolean).join(", ");
                  return (
                    <li key={lane.index} className="flex min-h-9 items-center border-b last:border-b-0" data-lane={lane.tempId}>
                      <div className={cn(LABEL_WIDTH, "shrink-0 px-2 py-1")} style={{ paddingLeft: `${0.5 + lane.depth * 1.25}rem` }}>
                        <span className="block truncate">{lane.label}</span>
                        {warn ? (
                          <span className="flex items-center gap-1 text-xs text-[var(--status-review-text)]">
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                            {m.join("; ")}
                          </span>
                        ) : s.kind === "none" ? (
                          <span className="text-xs text-muted-foreground">{s.reason === "reversed" ? "Dates to fix" : "No dates"}</span>
                        ) : null}
                      </div>
                      <div className="relative h-9 flex-1">
                        {s.kind === "bar" ? (
                          <button
                            type="button"
                            aria-label={name}
                            title={name}
                            data-bar={lane.tempId}
                            onClick={() => onOpenRow({ index: lane.index, tempId: lane.tempId })}
                            className={cn(
                              "absolute top-2 h-5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                              warn ? "bg-[var(--status-review-text)]" : "bg-primary",
                            )}
                            style={{ left: pct(s.start - axis.start), width: pct(s.end - s.start + 1) }}
                          />
                        ) : s.kind === "diamond" ? (
                          <button
                            type="button"
                            aria-label={name}
                            title={name}
                            data-bar={lane.tempId}
                            onClick={() => onOpenRow({ index: lane.index, tempId: lane.tempId })}
                            className={cn(
                              "absolute top-2.5 h-4 w-4 -translate-x-1/2 rotate-45 rounded-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                              warn ? "bg-[var(--status-review-text)]" : "bg-primary",
                            )}
                            style={{ left: pct(s.day - axis.start + 0.5) }}
                          />
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
            <div className="flex border-t text-xs text-muted-foreground">
              <div className={cn(LABEL_WIDTH, "shrink-0")} />
              <div className="flex flex-1 justify-between px-1 py-1">
                <span>{fmt(axis.start)}</span>
                <span>{fmt(axis.end)}</span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No dated items yet.</p>
      )}
      <RowList title="Dates to fix" hint="The start date is after the due date." lanes={model.datesToFix} onOpenRow={onOpenRow} />
      <RowList title="No dates" hint="Give these a start or due date to place them." lanes={model.noDates} onOpenRow={onOpenRow} />
    </div>
  );
}

function RowList({ title, hint, lanes, onOpenRow }: { title: string; hint: string; lanes: TimelineLane[]; onOpenRow: (row: RowRef) => void }) {
  if (lanes.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-1">
      <h3 className="text-sm font-medium">
        {title} ({lanes.length})
      </h3>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <ul className="flex flex-wrap gap-1">
        {lanes.map((l) => (
          <li key={l.index}>
            <Button size="xs" variant="outline" onClick={() => onOpenRow({ index: l.index, tempId: l.tempId })}>
              {l.label}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
