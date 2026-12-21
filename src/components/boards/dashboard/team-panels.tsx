"use client";

/**
 * Dashboard "By team" panels (USMCPO-58 1c): one region per team plus "No
 * team", each with the four sprint health counts, the workload and the
 * burn-down, on one shared scale.
 *
 * Cost control, because a project can have many teams:
 * - the data per panel is built in `team-split.ts`, each panel's Overview rows
 *   once, and the shared scale in the same step;
 * - each panel is memoised and compares its inputs by value;
 * - the two charts of a panel mount only near the screen (`MountWhenVisible`),
 *   and a mounted panel builds its burn-down series only when its sprint items
 *   change (`sprintSig`).
 */
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Interval } from "@/types/models";
import { MetricCard } from "./widgets/metric-card";
import { WorkloadChart } from "./widgets/workload-chart";
import { BurndownChart } from "./widgets/burndown-chart";
import { activeBurndown, SLIPPAGE_LABEL, type OverviewRows } from "./dashboard-derive";
import type { TeamPanelData } from "./team-split";

const OVERLAP_NOTE = "An item can count in more than one team.";

/** The charts mount when a panel is this close to the visible box. */
const MOUNT_MARGIN_PX = 300;

/**
 * They unmount only once the panel is this far out: one screen of the
 * scrolling box, never less than the mount margin, so nothing flickers at an
 * edge. At most about three screens of charts are mounted at once.
 */
function keepMarginPx(root: Element | null): number {
  const screen = root ? root.clientHeight : typeof window === "undefined" ? 0 : window.innerHeight;
  return Math.max(MOUNT_MARGIN_PX, screen);
}

/** The nearest ancestor that scrolls vertically, or null for the viewport. */
function scrollParent(el: Element | null): Element | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

/**
 * Mounts its content only near the screen. Two observers on the same root, each
 * on its own element so a test can tell them apart by target
 * (`data-lazy="mount"` / `data-lazy="keep"`): the mount one at
 * `MOUNT_MARGIN_PX`, the keep one at `keepMarginPx(root)`.
 *
 * A recharts surface is a Tab stop, so this never unmounts while focus is
 * inside it; on `focusout` it decides with `relatedTarget` (where focus is
 * going), because `activeElement` is already `<body>` then. With no
 * `relatedTarget` it waits a tick and reads `activeElement`, so a window blur
 * (focus still inside) keeps the charts.
 */
export function MountWhenVisible({ children }: { children: (mounted: boolean) => ReactNode }) {
  const keepRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(() => typeof IntersectionObserver === "undefined");
  /** The keep observer's last report: true = outside the wide box. */
  const outside = useRef(false);

  useEffect(() => {
    const keepEl = keepRef.current;
    const mountEl = mountRef.current;
    if (!keepEl || !mountEl || typeof IntersectionObserver === "undefined") return;
    const root = scrollParent(keepEl);
    const near = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setMounted(true);
      },
      { root, rootMargin: `${MOUNT_MARGIN_PX}px` },
    );
    const keep = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        outside.current = !last.isIntersecting;
        if (outside.current && !keepEl.contains(document.activeElement)) setMounted(false);
      },
      { root, rootMargin: `${keepMarginPx(root)}px` },
    );
    near.observe(mountEl);
    keep.observe(keepEl);
    let later: ReturnType<typeof setTimeout> | undefined;
    const onFocusOut = (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to) {
        if (outside.current && !keepEl.contains(to)) setMounted(false);
        return;
      }
      // No target: either the window lost focus (alt-tab; `activeElement`
      // stays inside, and focus comes back here) or focus fell to <body> (a
      // click on blank page). Decide once the move is over.
      clearTimeout(later);
      later = setTimeout(() => {
        if (outside.current && !keepEl.contains(document.activeElement)) setMounted(false);
      }, 0);
    };
    keepEl.addEventListener("focusout", onFocusOut);
    return () => {
      clearTimeout(later);
      near.disconnect();
      keep.disconnect();
      keepEl.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  return (
    <div ref={keepRef} data-lazy="keep">
      <div ref={mountRef} data-lazy="mount">
        {children(mounted)}
      </div>
    </div>
  );
}

const dayOf = (d: Date) => d.toDateString();

/** The panel's burn-down. Rendered only while mounted, so only then computed. */
function PanelBurndown({
  panel,
  max,
  active,
  categories,
  now,
}: {
  panel: TeamPanelData;
  max: number;
  active: Interval | null;
  categories: Map<string, string>;
  now: Date;
}) {
  const day = dayOf(now);
  const data = useMemo(
    () => (active ? activeBurndown(panel.sprintItems, [active], categories, now) : []),
    // `sprintSig` captures every input that changes the series (each sprint
    // item's id, category and completedAt); `day` is the only part of `now`
    // that matters. Keying on the arrays themselves would rebuild on every pass.
    // `categories` changes nothing on its own: each sprint item's category is
    // in `sprintSig`, so a category change that moves the series changes
    // `sprintSig` too (no test can tell it apart; USMCPO-76).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panel.sprintSig, active, categories, day],
  );
  return <BurndownChart data={data} max={max} animate={false} />;
}

interface TeamPanelProps {
  panel: TeamPanelData;
  max: { workload: number; burndown: number };
  onDrill: (key: string, list: keyof OverviewRows) => void;
  active: Interval | null;
  categories: Map<string, string>;
  now: Date;
}

function TeamPanelInner({ panel, max, onDrill, active, categories, now }: TeamPanelProps) {
  const headingId = `${useId()}-${panel.key}`;
  const { name, metrics } = panel;
  const slipped = metrics.overdue;
  const trendValue = slipped > 0 ? "Action needed" : "On track";
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`team-panel-${panel.key}`}
      // `min-w-0` and `anywhere` (not `break-word`, which leaves the min-content
      // width alone): a long name with no spaces wraps instead of widening the
      // grid track past the screen (USMCPO-77).
      className="min-w-0 rounded-lg border bg-background p-4"
    >
      <h3 id={headingId} className="mb-3 text-sm font-medium [overflow-wrap:anywhere]">
        {name}
      </h3>
      <div className="grid grid-cols-2 gap-3">
        <MetricCard
          label="Total Items"
          value={metrics.total}
          namePrefix={name}
          onClick={() => onDrill(panel.key, "all")}
        />
        <MetricCard
          label="Completed"
          value={metrics.completed}
          color="text-[var(--status-done-text)]"
          namePrefix={name}
          onClick={() => onDrill(panel.key, "completed")}
        />
        <MetricCard
          label="In Progress"
          value={metrics.inProgress}
          color="text-blue-500"
          namePrefix={name}
          onClick={() => onDrill(panel.key, "inProgress")}
        />
        <MetricCard
          label={SLIPPAGE_LABEL}
          value={slipped}
          color="text-red-500"
          trend={slipped > 0 ? "down" : "flat"}
          trendValue={trendValue}
          namePrefix={name}
          onClick={() => onDrill(panel.key, "overdue")}
        />
      </div>
      <MountWhenVisible>
        {(mounted) => (
          <>
            <h4 className="mt-4 mb-2 text-xs font-medium text-muted-foreground">Assignee Workload</h4>
            <div className="h-56">
              {mounted ? <WorkloadChart data={panel.workload} max={max.workload} animate={false} /> : null}
            </div>
            <h4 className="mt-4 mb-2 text-xs font-medium text-muted-foreground">Interval Burndown</h4>
            <div className="h-56">
              {mounted ? (
                <PanelBurndown
                  panel={panel}
                  max={max.burndown}
                  active={active}
                  categories={categories}
                  now={now}
                />
              ) : null}
            </div>
          </>
        )}
      </MountWhenVisible>
    </section>
  );
}

const sameActive = (a: Interval | null, b: Interval | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.startDate === b.startDate &&
    a.endDate === b.endDate &&
    a.status === b.status);

/**
 * Every prop the panel renders, by value. Rows are read at drill time, not
 * rendered, so they are not compared. `onDrill` is stable.
 */
export function samePanelProps(a: TeamPanelProps, b: TeamPanelProps): boolean {
  const p = a.panel;
  const q = b.panel;
  return (
    p.key === q.key &&
    p.name === q.name &&
    p.metrics.total === q.metrics.total &&
    p.metrics.completed === q.metrics.completed &&
    p.metrics.inProgress === q.metrics.inProgress &&
    p.metrics.overdue === q.metrics.overdue &&
    a.max.workload === b.max.workload &&
    a.max.burndown === b.max.burndown &&
    p.sprintSig === q.sprintSig &&
    sameActive(a.active, b.active) &&
    a.categories === b.categories &&
    dayOf(a.now) === dayOf(b.now) &&
    a.onDrill === b.onDrill &&
    p.workload.length === q.workload.length &&
    p.workload.every((w, i) => w.name === q.workload[i].name && w.items === q.workload[i].items)
  );
}

const TeamPanel = memo(TeamPanelInner, samePanelProps);

export function TeamPanels({
  panels,
  max,
  onDrill,
  active,
  categories,
  now,
  skipTo,
}: {
  panels: TeamPanelData[];
  max: { workload: number; burndown: number };
  onDrill: (key: string, list: keyof OverviewRows) => void;
  active: Interval | null;
  categories: Map<string, string>;
  now: Date;
  /** Id of the caption below the panels, for the skip link. */
  skipTo: string;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <p>{OVERLAP_NOTE}</p>
        <a
          href={`#${skipTo}`}
          className="underline underline-offset-2 hover:text-[var(--text)]"
          onClick={(e) => {
            const target = document.getElementById(skipTo);
            if (!target) return;
            e.preventDefault();
            target.focus();
          }}
        >
          Skip to other charts
        </a>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {panels.map((p) => (
          <TeamPanel
            key={p.key}
            panel={p}
            max={max}
            onDrill={onDrill}
            active={active}
            categories={categories}
            now={now}
          />
        ))}
      </div>
    </div>
  );
}
