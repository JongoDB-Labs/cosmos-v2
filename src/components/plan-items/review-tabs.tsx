"use client";

import { useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { AlertCircle, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { BatchFinding } from "@/lib/openapi/schemas/work-item-batch";
import type { CapacityUnit } from "@/lib/intervals/sprint-planning";
import { rowDepths, type Row } from "@/lib/work-items/batch/editor";
import type { BatchDetail, BatchRefs } from "./api";
import { BatchTimeline } from "./batch-timeline";
import type { RowRef } from "./batch-grid";

export const REVIEW_TABS = [
  { key: "list", label: "List" },
  { key: "timeline", label: "Timeline" },
  { key: "capacity", label: "Capacity" },
  { key: "problems", label: "Problems" },
] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number]["key"];

export interface ReviewTabsProps {
  /** The page's rows (Timeline). */
  rows: Row[];
  /**
   * The server's last answer for the plan's rows, in tree order: what Create
   * would write. The List and Problems show these, not the page's copy.
   */
  reviewedRows: Row[];
  refs: BatchRefs;
  /** Per type, the status its items start in. */
  startingStatus: BatchDetail["startingStatus"];
  projectKey: string;
  unit: CapacityUnit;
  /** True while the plan's items are being created: rows can't be opened for editing. */
  frozen?: boolean;
  /** The PI chosen on screen (the Timeline checks it against the refs). */
  piIntervalId: string | null;
  /** The open tab. Kept by the editor, so coming back to Review keeps it. */
  tab: ReviewTab;
  onTabChange: (tab: ReviewTab) => void;
  /** Open the Items step on this row (a Timeline bar). */
  onOpenRow: (row: RowRef) => void;
  /** The Capacity tab's content; it fetches its own numbers. */
  capacity: ReactNode;
  findings: BatchFinding[];
  byRow: Map<string, BatchFinding[]>;
  /** True while edits are unsaved: the findings shown are from the last save. */
  checking: boolean;
  errors: number;
  warnings: number;
  onEditRows: () => void;
}

/**
 * Step 3: the plan as a tree, on a timeline, against each sprint's capacity,
 * and every problem the server found. Errors must
 * be fixed before the plan's items can be created; warnings need a look.
 * The findings are the server's, from the last save.
 */
export function ReviewTabs({
  rows,
  reviewedRows,
  refs,
  startingStatus,
  projectKey,
  unit,
  frozen = false,
  piIntervalId,
  tab,
  onTabChange,
  onOpenRow,
  capacity,
  findings,
  byRow,
  checking,
  errors,
  warnings,
  onEditRows,
}: ReviewTabsProps) {
  const tabRefs = useRef(new Map<ReviewTab, HTMLButtonElement>());
  // Arrow keys, Home and End move between tabs; only the selected tab is in the Tab order.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = REVIEW_TABS.findIndex((t) => t.key === tab);
    const last = REVIEW_TABS.length - 1;
    const next =
      e.key === "ArrowRight" ? (at + 1) % REVIEW_TABS.length
      : e.key === "ArrowLeft" ? (at + last) % REVIEW_TABS.length
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    const key = REVIEW_TABS[next].key;
    onTabChange(key);
    tabRefs.current.get(key)?.focus();
  };
  return (
    <div className="space-y-4">
      <p className="text-sm" role="status" aria-live="polite">
        {checking
          ? "Checking your latest changes…"
          : errors === 0 && warnings === 0
            ? "No problems found."
            : `${errors} ${errors === 1 ? "problem" : "problems"} to fix, ${warnings} ${warnings === 1 ? "warning" : "warnings"} to check.`}
      </p>
      <div role="tablist" aria-label="Review" className="flex gap-1 border-b">
        {REVIEW_TABS.map((t) => (
          <button
            key={t.key}
            ref={(el) => {
              if (el) tabRefs.current.set(t.key, el);
              else tabRefs.current.delete(t.key);
            }}
            type="button"
            role="tab"
            tabIndex={tab === t.key ? 0 : -1}
            onKeyDown={onKeyDown}
            id={`review-tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`review-panel-${t.key}`}
            onClick={() => onTabChange(t.key)}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm",
              tab === t.key ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {t.key === "problems" && findings.length ? ` (${findings.length})` : ""}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`review-panel-${tab}`} aria-labelledby={`review-tab-${tab}`}>
        {tab === "list" ? (
          <ReviewList rows={reviewedRows} refs={refs} byRow={byRow} startingStatus={startingStatus} projectKey={projectKey} unit={unit} />
        ) : tab === "timeline" ? (
          <BatchTimeline rows={rows} refs={refs} piIntervalId={piIntervalId} onOpenRow={(r) => !frozen && onOpenRow(r)} />
        ) : tab === "capacity" ? (
          capacity
        ) : (
          <ProblemList rows={reviewedRows} findings={findings} />
        )}
      </div>
      <Button variant="outline" onClick={onEditRows} disabled={frozen}>Edit items</Button>
    </div>
  );
}

const PRIORITY_LABEL: Record<string, string> = { CRITICAL: "Critical", HIGH: "High", MEDIUM: "Medium", LOW: "Low" };

/** One labelled value of a planned row, e.g. "Team: Core". */
function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <span className="text-xs text-muted-foreground" title={title}>
      <span className="sr-only">{label}: </span>
      {children}
    </span>
  );
}

/**
 * The plan as Create would write it: every value a person chose, per row,
 * from the server's last answer.
 */
function ReviewList({
  rows,
  refs,
  byRow,
  startingStatus,
  projectKey,
  unit,
}: {
  rows: Row[];
  refs: BatchRefs;
  byRow: Map<string, BatchFinding[]>;
  startingStatus: BatchDetail["startingStatus"];
  projectKey: string;
  unit: CapacityUnit;
}) {
  const depths = useMemo(() => rowDepths(rows), [rows]);
  const typeName = useMemo(() => new Map(refs.types.map((t) => [t.id, t.name])), [refs.types]);
  const sprintName = useMemo(() => new Map(refs.intervals.map((i) => [i.id, i.name])), [refs.intervals]);
  const personName = useMemo(() => new Map(refs.people.map((p) => [p.userId, p.displayName])), [refs.people]);
  const teamName = useMemo(() => new Map(refs.teams.map((t) => [t.id, t.name])), [refs.teams]);
  const existing = useMemo(() => new Map(refs.parents.map((p) => [p.id, p])), [refs.parents]);
  const rowTitle = useMemo(() => new Map(rows.map((r) => [r.tempId, (r.title ?? "").trim() || "Untitled"])), [rows]);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No items yet.</p>;
  return (
    <ul className="divide-y rounded-md border" aria-label="Planned items">
      {rows.map((r) => {
        const own = byRow.get(r.tempId) ?? [];
        const type = r.workItemTypeId ? typeName.get(r.workItemTypeId) : r.typeName;
        const who = (r.assigneeIds ?? []).map((id) => personName.get(id) ?? "Someone").join(", ");
        const parent = !r.parent
          ? null
          : "itemId" in r.parent
            ? (() => {
                const p = existing.get(r.parent.itemId);
                return p ? `${projectKey}-${p.ticketNumber} ${p.title}` : "An existing item";
              })()
            : (rowTitle.get(r.parent.tempId) ?? "A row of this plan");
        const status = r.workItemTypeId ? startingStatus[r.workItemTypeId] : undefined;
        // Both units when both are set: Create writes each one.
        const points = r.storyPoints != null ? `${r.storyPoints} ${r.storyPoints === 1 ? "point" : "points"}` : null;
        const hours = r.estimateHours != null ? `${r.estimateHours} ${r.estimateHours === 1 ? "hour" : "hours"}` : null;
        const estimate = (unit === "points" ? [points, hours] : [hours, points]).filter(Boolean).join(" · ") || null;
        const dates = r.startDate || r.dueDate ? `${r.startDate ?? "…"} – ${r.dueDate ?? "…"}` : null;
        const description = (r.description ?? "").trim();
        return (
          <li key={r.tempId} className="px-3 py-2" style={{ paddingLeft: `${0.75 + (depths.get(r.tempId) ?? 0) * 1.5}rem` }}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-xs uppercase tracking-wide text-muted-foreground">{type ?? "No type"}</span>
              <span className="font-medium">{(r.title ?? "").trim() || "Untitled"}</span>
              {parent ? <Fact label="Parent">Under {parent}</Fact> : null}
              {r.intervalId ? <Fact label="Sprint">{sprintName.get(r.intervalId) ?? "Sprint"}</Fact> : null}
              {dates ? <Fact label="Dates">{dates}</Fact> : null}
              {r.teamId ? <Fact label="Team">{teamName.get(r.teamId) ?? "A team"}</Fact> : null}
              {who ? <Fact label="Assignees">{who}</Fact> : null}
              {estimate ? <Fact label="Estimate">{estimate}</Fact> : null}
              <Fact label="Priority">{PRIORITY_LABEL[r.priority ?? "MEDIUM"]}</Fact>
              {r.tags?.length ? <Fact label="Tags">{r.tags.join(", ")}</Fact> : null}
              {status ? <Fact label="Starts in">Starts in {status.name}</Fact> : null}
              {description ? (
                <Fact label="Description" title={description.split("\n")[0]}>
                  has description
                </Fact>
              ) : null}
            </div>
            {own.length ? (
              <ul className="mt-1 space-y-0.5">
                {own.map((f, i) => (
                  <FindingLine key={i} f={f} />
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function ProblemList({ rows, findings }: { rows: Row[]; findings: BatchFinding[] }) {
  const title = useMemo(() => new Map(rows.map((r, i) => [r.tempId, (r.title ?? "").trim() || `Row ${i + 1}`])), [rows]);
  if (findings.length === 0) return <p className="text-sm text-muted-foreground">No problems found.</p>;
  const sorted = [...findings].sort((a, b) => (a.level === b.level ? 0 : a.level === "error" ? -1 : 1));
  return (
    <ul className="space-y-1" aria-label="Problems">
      {sorted.map((f, i) => (
        <FindingLine key={i} f={f} about={f.tempId ? title.get(f.tempId) ?? "A row" : "The plan"} />
      ))}
    </ul>
  );
}

function FindingLine({ f, about }: { f: BatchFinding; about?: string }) {
  const Icon = f.level === "error" ? AlertCircle : AlertTriangle;
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon
        className={cn(
          "mt-0.5 h-4 w-4 shrink-0",
          f.level === "error" ? "text-[var(--status-critical-text)]" : "text-[var(--status-review-text)]",
        )}
        aria-hidden
      />
      <span>
        <span className="sr-only">{f.level === "error" ? "Problem: " : "Warning: "}</span>
        {about ? <span className="font-medium">{about}: </span> : null}
        {f.message}
      </span>
    </li>
  );
}
