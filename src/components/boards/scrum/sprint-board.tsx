"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { KanbanBoard, type PointsReport, type StandupStatus } from "@/components/boards/kanban/kanban-board";
import { Popover } from "@base-ui/react/popover";
import { useEffectiveTeam, useTeamLayout } from "@/components/projects/team-layout-context";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Target, CalendarDays, Plus, ListChecks, ChevronRight, ChevronLeft, ChevronDown, History, UserRound } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { IntervalsWorkspace } from "@/components/intervals/intervals-workspace";
import { cn } from "@/lib/utils";
import type { Interval } from "@/types/models";
import { formatDateShortStable } from "@/lib/format/stable-date";
import { buildIntervalTree, isPastProgramIncrement } from "@/lib/intervals/interval-tree";
import { useOrgQueryKey } from "@/lib/query/keys";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useLoadState } from "@/hooks/use-load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import { sprintHealth } from "@/lib/pm/portfolio-health";

interface SprintBoardProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
}

type IntervalWithCount = Interval & { _count?: { workItems: number } };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Stable empty list (a failed first read on a cold cache: no sprints, as before). */
const NO_INTERVALS: IntervalWithCount[] = [];

/**
 * A SCRUM board = the proven Kanban scoped to the active sprint, with a sprint
 * context header (name, goal, dates, and progress: days remaining in classic,
 * "Day X of Y" and points in Team layout). The Kanban is
 * seeded with the active sprint via `initialIntervalId`; the user can still widen
 * the scope from the board's filter bar.
 */
export function SprintBoard({
  orgId,
  projectId,
  projectKey,
  boardId,
}: SprintBoardProps) {
  const [manageOpen, setManageOpen] = useState(false);
  // The sprint the board is scoped to. Three distinct states, and they must stay
  // distinct: `undefined` = nothing picked yet, so fall back to the auto-picked
  // active sprint; `null` = the user explicitly chose "All items"; a string = that
  // sprint. Collapsing undefined and null would make "All items" snap straight
  // back to the active sprint.
  const [selectedId, setSelectedId] = useState<string | null | undefined>(undefined);
  // Team layout (USMCPO-58 1b-ii): the sprint picker lists one Program
  // Increment at a time (§14). Since USMCPO-109 B3 the strip shows no item
  // count; its points ("N of M pts") follow the picked team.
  const { teamLayout, standup, setStandup, writeTabPrefs } = useTeamLayout();
  const eff = useEffectiveTeam();
  // Stand-up (USMCPO-58 1d): only where the team step is active, which inside
  // a SprintBoard means Team layout on (useEffectiveTeam). Its status line.
  const standupToggleRef = useRef<HTMLButtonElement>(null);
  const [standupLine, setStandupLine] = useState<StandupLine>(IDLE_LINE);
  // A row that comes back never shows an old error, Retry or message.
  const [lineActive, setLineActive] = useState(eff.active);
  if (lineActive !== eff.active) {
    setLineActive(eff.active);
    if (!eff.active) setStandupLine(IDLE_LINE);
  }
  const handleStandupStatus = useCallback((s: StandupStatus) => {
    setStandupLine((prev) => nextStandupLine(prev, s));
  }, []);
  const toggleStandup = () => {
    const next = !standup;
    setStandup(next);
    void writeTabPrefs({ standup: next });
    setStandupLine((prev) => ({
      ...prev,
      text: next ? "Stand-up on: grouped by person" : "Stand-up off",
      source: "toggle",
    }));
  };
  const standupToggle = eff.active ? (
    <button
      ref={standupToggleRef}
      type="button"
      aria-pressed={standup}
      onClick={toggleStandup}
      className={cn(pillClass(standup), "inline-flex items-center gap-1")}
    >
      <UserRound className="h-3 w-3" aria-hidden />
      Stand-up
    </button>
  ) : null;
  // `?interval=` as the page opened, read once before the Kanban mounts (it
  // waits for intervals) and so before it writes its auto-picked sprint to the
  // URL. From `useSearchParams`, not `window.location`: on an in-app move the
  // browser URL still holds the previous page while this renders.
  const searchParams = useSearchParams();
  const [urlIntervalId] = useState<string | null>(() => searchParams?.get("interval") ?? null);
  // Team layout's points (USMCPO-109 B3): the latest report from the board.
  // It always describes the board's current scope, so a scope change always
  // brings a new one; it is shown only when it matches what is on screen.
  const [pointsReport, setPointsReport] = useState<PointsReport | null>(null);
  const handlePoints = useCallback((r: PointsReport) => {
    setPointsReport((prev) => (prev && samePoints(prev, r) ? prev : r));
  }, []);
  // The switch going off drops the stored report.
  const [pointsOn, setPointsOn] = useState(teamLayout);
  if (pointsOn !== teamLayout) {
    setPointsOn(teamLayout);
    if (!teamLayout) setPointsReport(null);
  }
  // Team layout's sprint button: where focus goes when the Manage sheet closes
  // (its own Manage button is gone with the popover).
  const sprintButtonRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const orgSlug = pathname.split("/")[1];
  const intervalsHref = `/${orgSlug}/projects/${projectKey}/intervals`;

  // The sprint list: the shared cache entry the Kanban reads too (USMCPO-116),
  // so the strip and the board can never show two different lists. Fresh on
  // every mount (staleTime 0), no retry, as the one-shot read here was.
  const intervalsKey = useOrgQueryKey("intervals", projectId);
  const intervalsQ = useQuery({
    queryKey: intervalsKey,
    queryFn: () => jsonFetch<IntervalWithCount[]>(`/api/v1/orgs/${orgId}/projects/${projectId}/intervals`),
    staleTime: 0,
    retry: false,
  });
  // Ready once this mount's own read has ended, success or error, and never
  // closed again for this project: a later read of the key with no data would
  // put the query back to pending, and must not unmount the board.
  const [readyFor, setReadyFor] = useState<string | null>(null);
  if (readyFor !== projectId && intervalsQ.isFetchedAfterMount) {
    setReadyFor(projectId);
  }
  // A failed re-read (the Kanban's, after a Manage write) keeps the last list
  // and raises the shared "Couldn't refresh" toast.
  const intervalsLoad = useLoadState([{ queryKey: intervalsKey, query: intervalsQ }]);
  useRefreshFailedNotice(intervalsLoad.refreshFailed, intervalsLoad.noticeKey);
  // Refused (401/403): no sprints, even with a list still in the cache from an
  // earlier read. It stays so until a read of the list succeeds again.
  const intervals: IntervalWithCount[] | null =
    readyFor !== projectId
      ? null
      : intervalsLoad.accessDenied
        ? NO_INTERVALS
        : (intervalsQ.data ?? NO_INTERVALS);
  // Bumped after each Manage write; the Kanban re-reads on each new value.
  const [refreshSignal, setRefreshSignal] = useState(0);
  const handleManageChanged = useCallback(() => setRefreshSignal((n) => n + 1), []);

  const active = useMemo(() => pickActiveSprint(intervals ?? []), [intervals]);

  // What the board is actually showing: the user's pick, else the auto-picked
  // active sprint. Resolved against the loaded list so a stale id (a sprint that
  // was deleted, or a filter-bar interval from another project) falls back
  // rather than blanking the header.
  const shown = useMemo(() => {
    if (selectedId === null) return null; // "All items"
    // A stale id (sprint deleted since) falls back to the active sprint rather
    // than leaving the header blank over a board that is still showing rows.
    if (selectedId) return intervals?.find((c) => c.id === selectedId) ?? active;
    return active;
  }, [selectedId, intervals, active]);

  // What the strip shows, for the echo below. Written after render (not
  // during it); the Kanban echoes from its own effect, which runs later.
  const shownIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    shownIdRef.current = shown?.id ?? null;
  });

  // Stable identity — KanbanBoard has this in an effect dependency list, so a
  // fresh function each render would re-fire it every time.
  // A `null` echo while nothing is shown (no sprint yet, or the shown one was
  // deleted) stays "auto", so the board follows the first sprint that
  // appears. An explicit "All items" (prev === null) still sticks.
  const handleIntervalChange = useCallback((id: string | null) => {
    setSelectedId((prev) =>
      id === null && prev !== null && shownIdRef.current === null ? undefined : id,
    );
  }, []);

  // Points for the strip: an active sprint, and a ready report for this board,
  // this sprint and this team (All teams = null) with at least one estimate.
  const pointsTeamId = eff.active ? eff.teamId : null;
  const shownPoints =
    teamLayout &&
    shown &&
    shown.intervalKind === "SPRINT" &&
    shown.status === "ACTIVE" &&
    pointsReport &&
    !pointsReport.notReady &&
    pointsReport.boardId === boardId &&
    pointsReport.intervalId === shown.id &&
    pointsReport.teamId === pointsTeamId &&
    pointsReport.estimated
      ? { done: pointsReport.done, total: pointsReport.total }
      : null;
  // What the board is scoped to, said in words. It continues the pill row
  // rather than taking a row under it -- see SprintPicker's `trailing`.
  const summary = shown ? (
    teamLayout ? (
      <TeamSprintSummary sprint={shown} points={shownPoints} />
    ) : (
      <SprintSummaryLine sprint={shown} />
    )
  ) : teamLayout && (intervals?.length ?? 0) > 0 ? null : (
    <>
      <p className="text-xs text-[var(--text-muted)]">No active sprint — showing the full board.</p>
      <Link href={intervalsHref} className={cn(buttonVariants({ size: "sm" }), "ml-auto gap-1.5")}>
        <Plus className="h-3.5 w-3.5" /> New sprint
      </Link>
    </>
  );

  return (
    <div className="flex h-full flex-col">
      {/* ONE bar, where there used to be two.
          The sprint context was a `py-4` block — heading, a wrapping goal
          PARAGRAPH, a full-width progress bar with a caption beneath it, and a
          boxed close-out report — stacked ON TOP of a second bordered row for
          the pills. Measured together that is ~158px of chrome, above a board
          that then adds its own filter bar, scope notice and toolbar: five
          horizontal bands before the first card. Reported as the sprint board
          being "clunky and spread out ... taking up so much board real estate
          with dropdowns and such" (ffe324aa).
          Nothing was dropped to fix it. Every value that block showed is still
          here, on a single line that wraps only when it must — see
          SprintSummaryLine.
          And that line is now the END of the pill row, not a second row: on a
          wide screen the whole band is one line. That is the classic strip;
          Team layout (USMCPO-109 B3) puts the pills in a popover behind one
          sprint button instead (SprintPicker's strip mode, TeamSprintSummary). */}
      {intervals === null ? (
        <div className="border-b border-[var(--border)] px-6 py-2">
          <Skeleton className="h-4 w-64" />
        </div>
      ) : (
        <div className="border-b border-[var(--border)] px-6 py-2">
          {/* All sprints — click any to SCOPE THE BOARD to it. These used to
              open a read-only modal, which meant the one obvious way to move
              between sprints didn't move the board at all; the details they
              showed now follow the pills on the same row, and follow the
              selection. */}
          {intervals.length > 0 ? (
            <SprintPicker
              intervals={intervals}
              shownId={shown?.id ?? null}
              onSelect={setSelectedId}
              onManage={() => setManageOpen(true)}
              trailing={
                <>
                  {summary}
                  {standupToggle}
                </>
              }
              perPi={teamLayout}
              strip={teamLayout}
              buttonRef={sprintButtonRef}
              urlIntervalId={urlIntervalId}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {summary}
              {standupToggle}
            </div>
          )}
        </div>
      )}

      {eff.active && (
        <StandupStatusRow line={standupLine} toggleRef={standupToggleRef} />
      )}

      <div className="min-h-0 flex-1">
        {/* Gate the Kanban mount until intervals resolve. The board seeds its
            sprint scope from initialIntervalId at mount (a useState initializer
            in kanban-board.tsx), and re-scopes later when that prop changes.
            Mounting before the active sprint is known would pass
            initialIntervalId=undefined: the board would open on every item and
            then jump to the sprint a moment later. Waiting for the fetch means
            a SCRUM board opens already focused on its active sprint.
            (intervals===null only until this mount's first read ends, success
            or error, so this can't hang.) */}
        {intervals === null ? (
          <KanbanBoardMountSkeleton />
        ) : (
          <KanbanBoard
            orgId={orgId}
            projectId={projectId}
            projectKey={projectKey}
            boardId={boardId}
            initialIntervalId={shown?.id}
            onIntervalChange={handleIntervalChange}
            onPointsChange={teamLayout ? handlePoints : undefined}
            // This board is already scoped to one sprint; a milestone spans
            // months and cuts across sprints, so the control filters an
            // all-or-nothing set here.
            showMilestoneFilter={false}
            standupMode={eff.active ? standup : undefined}
            onStandupStatus={handleStandupStatus}
            refreshSignal={refreshSignal}
          />
        )}
      </div>

      {/* Manage-sprints drawer — the full sprint lifecycle (create/start/complete)
          without leaving the board. Embeds the same IntervalsWorkspace as the
          top-level Sprints page. */}
      <Sheet open={manageOpen} onOpenChange={setManageOpen}>
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto p-0 data-[side=right]:sm:max-w-4xl"
          finalFocus={teamLayout ? sprintButtonRef : undefined}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Manage sprints</SheetTitle>
          </SheetHeader>
          <IntervalsWorkspace
            orgId={orgId}
            projectId={projectId}
            projectKey={projectKey}
            onChanged={handleManageChanged}
          />
        </SheetContent>
      </Sheet>

    </div>
  );
}

/** S's stand-up status line (plan §3 "Status line"). */
interface StandupLine {
  /** What the status element says; "" while empty. */
  text: string;
  /** Who set the text: a toggle message is never cleared by "idle". */
  source: "toggle" | "cap" | "error" | "loaded" | null;
  /** K's last kind. */
  kind: StandupStatus["kind"];
  /** A cap or error since the last loaded: the next "loaded" is announced. */
  announceLoaded: boolean;
  retry?: () => void;
}

const IDLE_LINE: StandupLine = { text: "", source: null, kind: "idle", announceLoaded: false };

const CAP_TEXT = "Too many items for stand-up. Pick a sprint or a filter.";
const ERROR_TEXT = "Couldn't load stand-up changes";

/** The line after K reports `s`. */
function nextStandupLine(prev: StandupLine, s: StandupStatus): StandupLine {
  const base = { ...prev, kind: s.kind, retry: s.retry ?? prev.retry };
  switch (s.kind) {
    case "cap":
      return { ...base, text: CAP_TEXT, source: "cap", announceLoaded: true };
    case "error":
      return { ...base, text: ERROR_TEXT, source: "error", announceLoaded: true };
    case "retrying":
      // After an error the error text stays; from a cap the cap text goes.
      return prev.source === "cap" ? { ...base, text: "", source: null } : base;
    case "loaded":
      if (prev.announceLoaded) return { ...base, text: "Stand-up changes loaded", source: "loaded", announceLoaded: false };
      return prev.source === "cap" || prev.source === "error" ? { ...base, text: "", source: null } : base;
    case "idle":
      return prev.source === "cap" || prev.source === "error" ? { ...base, text: "", source: null } : base;
  }
}

/**
 * The row under the sprint bar: one polite status element (text only) and,
 * after an error, Retry. Mounted whenever stand-up is available, also while
 * the board loads, so its first message is announced. Empty, it takes no
 * height.
 */
function StandupStatusRow({ line, toggleRef }: { line: StandupLine; toggleRef: RefObject<HTMLButtonElement | null> }) {
  const showRetry = (line.kind === "error" || line.kind === "retrying") && !!line.retry;
  return (
    <div className={cn("flex min-h-0 items-center gap-2 px-6 text-xs", (line.text || showRetry) && "py-1")}>
      <p role="status" data-testid="standup-status" className="text-[var(--text-muted)]">
        {line.text}
      </p>
      {showRetry && (
        <StandupRetryButton
          retrying={line.kind === "retrying"}
          onRetry={line.retry!}
          toggleRef={toggleRef}
        />
      )}
    </div>
  );
}

/**
 * "Retry stand-up". Stays in place while the retry runs (aria-disabled,
 * "Retrying…"), so keyboard focus is not lost. When it leaves the DOM while
 * focused (the retry, or a refresh, succeeded), focus moves to the Stand-up
 * toggle in the same bar.
 */
function StandupRetryButton({
  retrying,
  onRetry,
  toggleRef,
}: {
  retrying: boolean;
  onRetry: () => void;
  toggleRef: RefObject<HTMLButtonElement | null>;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      // Runs before the node leaves the DOM. The toggle as it is THEN is the
      // one to focus, so the ref is read here on purpose.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (button && document.activeElement === button) toggleRef.current?.focus();
    };
  }, [toggleRef]);
  return (
    <button
      ref={ref}
      type="button"
      aria-label="Retry stand-up"
      aria-disabled={retrying || undefined}
      onClick={() => {
        if (!retrying) onRetry();
      }}
      className="rounded border border-[var(--border)] px-2 py-0.5 text-xs hover:bg-[var(--primary-tint)]"
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

function pillClass(selected: boolean) {
  return cn(
    "rounded-full border px-2.5 py-0.5 text-xs transition-colors hover:bg-[var(--primary-tint)]",
    selected
      ? "border-[var(--primary)] bg-[var(--primary-tint)] font-medium text-[var(--primary)]"
      : "border-[var(--border)] text-[var(--text-muted)]",
  );
}

/**
 * The sprint row at the top of the board, grouped under each Program Increment
 * (COSMOS-203). Past PIs start collapsed so the row stays about the work in
 * front of you, but each is one click from expanding, so nothing is out of
 * reach. The PI holding the sprint on screen always opens, and a sprint picked
 * from a past PI says so, so nobody edits old work by mistake. A project with
 * no PIs keeps the plain list.
 */
export function SprintPicker({
  intervals,
  shownId,
  onSelect,
  onManage,
  now: nowProp,
  trailing,
  perPi = false,
  strip = false,
  buttonRef,
  urlIntervalId = null,
}: {
  intervals: Interval[];
  shownId: string | null;
  onSelect: (id: string | null) => void;
  onManage: () => void;
  now?: number;
  /**
   * Team layout (USMCPO-58 1b-ii, plan §14): list one Program Increment's
   * sprints at a time, with ‹ › to the others and a "No PI" group for sprints
   * outside any PI. Absent → today's row.
   */
  perPi?: boolean;
  /**
   * Team layout (USMCPO-109 B3): the row becomes ONE button naming the shown
   * interval, inside an <h2>, that opens a popover holding the pills, "All
   * items" and "Manage". The group state above stays here, outside the
   * popover, so it survives closing it and the switch turning on.
   */
  strip?: boolean;
  /** The strip's sprint button, for the host to return focus to. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** `?interval=` as the page opened; picks the first group in `perPi` mode. */
  urlIntervalId?: string | null;
  /**
   * What follows the pills on their row: the shown sprint's name, dates and
   * summary. Placed as items of the row, so they wrap one unit at a time when
   * the row is full instead of taking a row of their own every time.
   */
  trailing?: ReactNode;
}) {
  // "Past" is judged once, when the board opens; a test can pin it.
  const [openedAt] = useState(() => Date.now());
  const now = nowProp ?? openedAt;
  const tree = useMemo(() => buildIntervalTree(intervals), [intervals]);
  // Explicit toggles only; everything else follows the default below.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  // ── Per-PI mode (Team layout) ────────────────────────────────────────────
  const groups = useMemo(() => piGroups(tree), [tree]);
  // Was `perPi` on when this picker mounted? If it turned on later (the
  // switch flipped in this session), the first group is the one on screen.
  const [perPiAtMount] = useState(perPi);
  // The group the user moved to with ‹ ›, or that followed a pick.
  const [groupKey, setGroupKey] = useState<string | null>(null);
  // Follow `shownId` when it CHANGES after mount (a pill or the filter bar), not
  // the auto-picked sprint the board opened on. "All items" (null) keeps the group.
  const [lastShownId, setLastShownId] = useState(shownId);
  if (shownId !== lastShownId) {
    setLastShownId(shownId);
    const g = shownId ? groupKeyOf(groups, shownId) : null;
    if (g) setGroupKey(g);
  }
  const openGroupKey =
    (groupKey && groups.some((g) => g.key === groupKey) ? groupKey : null) ??
    (perPiAtMount
      ? firstGroupKey(groups, urlIntervalId, now)
      : ((shownId ? groupKeyOf(groups, shownId) : null) ?? firstGroupKey(groups, urlIntervalId, now)));
  const groupIdx = Math.max(0, groups.findIndex((g) => g.key === openGroupKey));

  // Team layout's popover. A pick closes it; focus goes back to the button.
  const [stripOpen, setStripOpen] = useState(false);
  const select = (id: string | null) => {
    if (strip) setStripOpen(false);
    onSelect(id);
  };
  const manage = () => {
    if (strip) setStripOpen(false);
    onManage();
  };

  const sprintPill = (c: Interval) => (
    <button
      key={c.id}
      type="button"
      aria-pressed={c.id === shownId}
      onClick={() => select(c.id)}
      className={pillClass(c.id === shownId)}
      title={`Show ${c.name || `Sprint ${c.number}`}`}
    >
      {c.name || `Sprint ${c.number}`}
    </button>
  );

  // The PI on screen: the one holding the shown sprint, OR the PI itself when
  // the board is scoped straight to it. Without the second case, scoping to a
  // past PI showed no "this is past work" warning at all — the exact footgun
  // COSMOS-203 added the warning for.
  const shownPi = tree.pis.find(
    (g) => g.interval.id === shownId || g.children.some((c) => c.id === shownId),
  );
  const viewingPast = shownPi && isPastProgramIncrement(shownPi.interval, now);

  // Without PIs: the original flat list (sprints only, unless there are none).
  const flat = (intervals.some((c) => c.intervalKind === "SPRINT")
    ? intervals.filter((c) => c.intervalKind === "SPRINT")
    : intervals
  )
    .slice()
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));

  const pastWarning = viewingPast && (
    <p role="status" className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-[var(--status-blocked-text)]">
      <History className="h-3.5 w-3.5" aria-hidden />
      You&apos;re viewing {shownPi.interval.name || `PI ${shownPi.interval.number}`}, a past
      Program Increment. Changes here edit past work.
    </p>
  );

  const pills = (
    <>
        <button
          type="button"
          onClick={manage}
          className="mr-1 inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--primary-tint)] hover:text-[var(--primary)]"
          title="Create, start, and complete sprints"
        >
          <ListChecks className="h-3 w-3" /> Manage
        </button>

        {perPi && tree.pis.length > 0 ? (
          <PerPiGroup
            group={groups[groupIdx]}
            hasPrev={groupIdx > 0}
            hasNext={groupIdx < groups.length - 1}
            onPrev={() => setGroupKey(groups[groupIdx - 1].key)}
            onNext={() => setGroupKey(groups[groupIdx + 1].key)}
            shownId={shownId}
            onSelect={select}
            sprintPill={sprintPill}
            now={now}
          />
        ) : tree.pis.length === 0
          ? flat.map(sprintPill)
          : (
            <>
              {tree.pis.map(({ interval: pi, children }) => {
                const past = isPastProgramIncrement(pi, now);
                const holdsShown = children.some((c) => c.id === shownId);
                const open = toggled[pi.id] ?? (!past || holdsShown);
                const label = pi.name || `PI ${pi.number}`;
                return (
                  <div
                    key={pi.id}
                    role="group"
                    aria-label={label}
                    className={cn(
                      "inline-flex flex-wrap items-center gap-1 rounded-full border border-dashed px-1 py-0.5",
                      // A past PI is set apart by its neutral border and its
                      // "Past" chip, not by opacity: `opacity-80` here faded
                      // the muted text inside toward the page, taking the name
                      // pill to 3.24:1 and the chip to 3.1:1 (axe, serious).
                      // At full opacity both clear 4.5:1 in either theme.
                      past ? "border-[var(--border)]" : "border-[var(--primary)]/40",
                    )}
                  >
                    {/* Two controls, deliberately: the chevron expands, the
                        name SCOPES THE BOARD to the whole PI (3d90c48e asked
                        for both and the single button could only ever do one).
                        Splitting rather than adding a third control is the
                        point — this row is the subject of ffe324aa, so the
                        feature had to cost no new horizontal space. */}
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${open ? "Collapse" : "Expand"} ${label}`}
                      onClick={() => setToggled((t) => ({ ...t, [pi.id]: !open }))}
                      className="inline-flex items-center rounded-full p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--primary-tint)] hover:text-[var(--primary)]"
                    >
                      <ChevronRight
                        className={cn("h-3 w-3 transition-transform", open && "rotate-90")}
                        aria-hidden
                      />
                    </button>
                    <button
                      type="button"
                      aria-pressed={pi.id === shownId}
                      onClick={() => select(pi.id)}
                      className={cn(pillClass(pi.id === shownId), "inline-flex items-center gap-1 font-medium")}
                    >
                      {/* Named by what it shows after this lead-in: "Show all
                          work in PI 1 Past". An aria-label of "Show all work in
                          PI 1" left out the Past chip and the sprint count
                          (WCAG 2.5.3 Label in Name). Absolutely positioned, so
                          it takes no gap in the flex row. */}
                      <span className="sr-only">Show all work in </span>
                      {label}
                      {past && (
                        <span className="rounded bg-muted px-1 text-[10px] font-normal uppercase text-[var(--text-muted)]">
                          Past
                        </span>
                      )}
                      {!open && (
                        <span className="text-[10px] font-normal text-[var(--text-muted)]">
                          {children.length} sprint{children.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </button>
                    {open && children.map(sprintPill)}
                  </div>
                );
              })}
              {tree.standalone.map(sprintPill)}
            </>
          )}

        {/* Escape hatch back to every item, matching the filter bar's "all
            intervals" state — otherwise, once a pill is picked there is no way
            back to the unscoped board from this row. */}
        <button
          type="button"
          aria-pressed={shownId == null}
          onClick={() => select(null)}
          className={pillClass(shownId == null)}
          title="Show every item, regardless of sprint"
        >
          All items
        </button>
    </>
  );

  if (strip) {
    const shown = shownId ? intervals.find((c) => c.id === shownId) : null;
    const label = shown
      ? shown.name || (shown.intervalKind === "PROGRAM_INCREMENT" ? `PI ${shown.number}` : `Sprint ${shown.number}`)
      : "All items";
    return (
      <div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="min-w-0 max-w-full text-sm font-semibold text-[var(--text)]">
            <Popover.Root open={stripOpen} onOpenChange={setStripOpen}>
              <Popover.Trigger
                ref={buttonRef}
                title={label}
                className="inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--primary-tint)]"
              >
                <span className="truncate">{label}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden />
              </Popover.Trigger>
              {/* keepMounted: the popup's content is not rebuilt on each open. */}
              <Popover.Portal keepMounted>
                <Popover.Positioner side="bottom" align="start" sideOffset={4} className="isolate z-50">
                  <Popover.Popup
                    aria-label="Sprints"
                    className="z-50 max-h-(--available-height) max-w-[min(40rem,calc(100vw-2rem))] overflow-y-auto rounded-lg bg-popover p-2 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none"
                  >
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">{pills}</div>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </h2>
          {trailing}
        </div>
        {/* Outside the popover: always on screen while a past PI is shown. */}
        {pastWarning}
      </div>
    );
  }

  return (
    // No border or page padding of its own: this row sits inside the single
    // sprint-context bar (see SprintBoard). Carrying them here is what made one
    // bar read as two. The "Sprints" caption went with them — the pills and
    // "Manage" say what the row is, and the label cost horizontal space on the
    // row ffe324aa is about.
    <div>
      {/* 6px between pills, as on main: at 8px, "All items" no longer fit
          beside them on a 360px phone and took a line of its own. */}
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {pills}
        {trailing}
      </div>
      {/* The AA-safe amber token rather than Tailwind's amber-600, which is
          3.19:1 on the light page (2.88:1 on the darkest light skin) — and
          this is 12px text, so it needs 4.5:1. The token measures 5.02:1
          here and stays above 4.5:1 on every skin's page background. */}
      {pastWarning}
    </div>
  );
}

interface PiGroup {
  /** The PI's id, or NO_PI_KEY for sprints outside any PI. */
  key: string;
  pi: Interval | null;
  sprints: Interval[];
}

const NO_PI_KEY = "__no_pi__";

/** The PIs by number, then "No PI" when there are sprints outside every PI. */
function piGroups(tree: ReturnType<typeof buildIntervalTree<Interval>>): PiGroup[] {
  const groups: PiGroup[] = tree.pis.map(({ interval, children }) => ({
    key: interval.id,
    pi: interval,
    sprints: children,
  }));
  if (tree.standalone.length > 0) groups.push({ key: NO_PI_KEY, pi: null, sprints: tree.standalone });
  return groups;
}

/** The group holding this interval (a sprint in it, or the PI itself). */
function groupKeyOf(groups: PiGroup[], id: string): string | null {
  return groups.find((g) => g.pi?.id === id || g.sprints.some((s) => s.id === id))?.key ?? null;
}

/**
 * The group the row opens on (parent plan §6): the one holding `?interval=`,
 * else the current PI (ACTIVE, else the one whose dates hold today), else the
 * latest PI (highest number).
 */
function firstGroupKey(groups: PiGroup[], urlIntervalId: string | null, now: number): string | null {
  const fromUrl = urlIntervalId ? groupKeyOf(groups, urlIntervalId) : null;
  if (fromUrl) return fromUrl;
  const pis = groups.filter((g) => g.pi !== null);
  const active = pis.find((g) => g.pi!.status === "ACTIVE");
  if (active) return active.key;
  const current = pis.find(
    (g) => new Date(g.pi!.startDate).getTime() <= now && now <= new Date(g.pi!.endDate).getTime(),
  );
  if (current) return current.key;
  return pis.length > 0 ? pis[pis.length - 1].key : (groups[0]?.key ?? null);
}

/**
 * One PI's sprints between ‹ and › (Team layout, plan §14). The arrows change
 * only which group is listed, never the board. The PI pill scopes the board to
 * the PI, as in the grouped row; "No PI" is a plain label.
 */
function PerPiGroup({
  group,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  shownId,
  onSelect,
  sprintPill,
  now,
}: {
  group: PiGroup;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  shownId: string | null;
  onSelect: (id: string | null) => void;
  sprintPill: (c: Interval) => ReactNode;
  now: number;
}) {
  const arrow =
    "inline-flex items-center rounded-full p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--primary-tint)] hover:text-[var(--primary)] disabled:pointer-events-none disabled:opacity-40";
  const pi = group.pi;
  const label = pi ? pi.name || `PI ${pi.number}` : "No PI";
  const past = pi ? isPastProgramIncrement(pi, now) : false;
  return (
    <>
      <button type="button" aria-label="Previous Program Increment" disabled={!hasPrev} onClick={onPrev} className={arrow}>
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
      </button>
      <div
        role="group"
        aria-label={label}
        className={cn(
          "inline-flex flex-wrap items-center gap-1 rounded-full border border-dashed px-1 py-0.5",
          past || !pi ? "border-[var(--border)]" : "border-[var(--primary)]/40",
        )}
      >
        {pi ? (
          <button
            type="button"
            aria-pressed={pi.id === shownId}
            onClick={() => onSelect(pi.id)}
            className={cn(pillClass(pi.id === shownId), "inline-flex items-center gap-1 font-medium")}
          >
            <span className="sr-only">Show all work in </span>
            {label}
            {past && (
              <span className="rounded bg-muted px-1 text-[10px] font-normal uppercase text-[var(--text-muted)]">
                Past
              </span>
            )}
          </button>
        ) : (
          <span className="px-1.5 text-xs font-medium text-[var(--text-muted)]">No PI</span>
        )}
        {group.sprints.map(sprintPill)}
      </div>
      <button type="button" aria-label="Next Program Increment" disabled={!hasNext} onClick={onNext} className={arrow}>
        <ChevronRight className="h-3.5 w-3.5" aria-hidden />
      </button>
    </>
  );
}

/** Column skeleton shown while the intervals fetch resolves (so the Kanban can
 *  mount already seeded with the active sprint — see the gate above). */
function KanbanBoardMountSkeleton() {
  return (
    <div className="flex gap-3 overflow-x-auto p-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="w-72 shrink-0 space-y-3">
          <Skeleton className="h-8 w-full rounded-lg" />
          <Skeleton className="h-24 w-full rounded-lg" />
          {i < 2 && <Skeleton className="h-24 w-full rounded-lg" />}
        </div>
      ))}
    </div>
  );
}

/**
 * The sprint context, on ONE line.
 *
 * This was a `py-4` header block: an h2, a wrapping goal paragraph, a
 * full-width progress bar with a "Day 5 of 14" caption under it, and a boxed
 * three-column close-out report — roughly 118px, and that sat above a second
 * bordered row for the sprint pills (ffe324aa: "clunky and spread out ... taking
 * up so much board real estate").
 *
 * Every value it showed is still shown. What changed is that they share a row
 * instead of each claiming one: the progress bar is a 64px inline meter whose
 * day count moved into its `title`, and the goal is a single truncated line
 * with the full text on hover. A sprint goal is usually a sentence, so left to
 * wrap it alone cost two lines above every board.
 *
 * The name stays an <h2>: it is the heading for the board underneath, and the
 * tests that assert the heading follows the selection are asserting something
 * real about orientation, not an implementation detail.
 *
 * It has no box of its own (`contents`): its parts are items of the pill row
 * it ends, so on a wide screen pills and summary are ONE line. When the row is
 * full they wrap in groups that each read as one thing, never word by word:
 * what the sprint is (name, status, dates, item count), how far through it is
 * (days left and the bar), how it closed (the report), and its goal. Measured
 * at 1280px with the count as an item of its own, "0 items" wrapped alone onto
 * a second line. The goal starts at 8rem, grows into what the row has left and
 * truncates there, so a sentence-long goal costs one line at most.
 */
function SprintSummaryLine({ sprint }: { sprint: IntervalWithCount }) {
  const start = new Date(sprint.startDate);
  const end = new Date(sprint.endDate);
  const now = new Date();

  const totalDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS));
  const elapsedDays = Math.min(
    totalDays,
    Math.max(0, Math.round((now.getTime() - start.getTime()) / DAY_MS)),
  );
  const daysRemaining = Math.max(0, Math.ceil((end.getTime() - now.getTime()) / DAY_MS));
  const pct = Math.round((elapsedDays / totalDays) * 100);

  const { label: statusLabel, variant } = statusBadge(sprint.status);
  // A Program Increment can be the scope now, and work links to a SPRINT, so a
  // PI's own `workItems` count is structurally zero. Printing "0 items" over a
  // board full of rows would be worse than printing nothing.
  const isPi = sprint.intervalKind === "PROGRAM_INCREMENT";
  const itemCount = isPi ? undefined : sprint._count?.workItems;
  const report = sprintReport(sprint);

  const name = sprint.name || `Sprint ${sprint.number}`;

  return (
    <div className="contents text-xs text-[var(--text-muted)]">
      {/* `max-w-full` + a truncating name: on a phone a long sprint name ends
          in an ellipsis inside the band rather than running off its edge. */}
      <div className="ml-1.5 inline-flex min-w-0 max-w-full items-center gap-2 whitespace-nowrap">
        <h2 className="min-w-0 truncate text-sm font-semibold text-[var(--text)]" title={name}>
          {name}
        </h2>
        <Badge variant={variant} showDot={false}>
          {statusLabel}
        </Badge>
        <span className="inline-flex items-center gap-1">
          <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {formatDateShortStable(start)} – {formatDateShortStable(end)}
        </span>
        {typeof itemCount === "number" && (
          <span>
            {itemCount} item{itemCount === 1 ? "" : "s"}
          </span>
        )}
      </div>
      {sprint.status === "ACTIVE" && (
        <span className="ml-0.5 inline-flex items-center gap-2 whitespace-nowrap">
          <span>
            {daysRemaining} day{daysRemaining === 1 ? "" : "s"} left
          </span>
          {/* The bar is decoration over a number that is already written out;
              the day count lives in the title rather than on its own line. */}
          <span
            className="inline-flex items-center gap-1.5"
            title={`Day ${elapsedDays} of ${totalDays}`}
          >
            <span className="block h-1.5 w-16 overflow-hidden rounded-full bg-[var(--border)]">
              <span
                className="block h-full rounded-full bg-[var(--primary)] transition-[width]"
                style={{ width: `${pct}%` }}
              />
            </span>
            <span className="text-[10px] tabular-nums">
              {elapsedDays}/{totalDays}d
            </span>
          </span>
        </span>
      )}
      {/* Close-out numbers for a finished sprint. These used to live only in the
          per-sprint modal that the pills opened; the pills now scope the board,
          so the report follows the selection here instead of being lost. */}
      {report && <SprintReportLine report={report} />}
      {sprint.goal ? (
        <span className="ml-0.5 inline-flex min-w-0 grow basis-32 items-center gap-1" title={sprint.goal}>
          <Target className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{sprint.goal}</span>
        </span>
      ) : null}
    </div>
  );
}

type SprintReport = {
  velocity?: number;
  completedStoryPoints?: number;
  completedItems?: number;
  incompleteItems?: number;
};

function sprintReport(sprint: IntervalWithCount): SprintReport | null {
  return (sprint.report as SprintReport | null | undefined) ?? null;
}

/** Close-out numbers for a finished sprint. */
function SprintReportLine({ report }: { report: SprintReport }) {
  const strong = "font-medium text-[var(--text)]";
  return (
    <span className="ml-0.5 inline-flex items-center gap-2 whitespace-nowrap">
      <span>
        Velocity <span className={strong}>{report.velocity ?? report.completedStoryPoints ?? 0} pts</span>
      </span>
      <span>
        Done <span className={strong}>{report.completedItems ?? 0}</span>
      </span>
      <span>
        Carried <span className={strong}>{report.incompleteItems ?? 0}</span>
      </span>
    </span>
  );
}

/**
 * Team layout's sprint context (USMCPO-109 B3), after the sprint button: the
 * status and dates, the goal as an icon that opens its text, and for an
 * ACTIVE interval, on the right, the bar, "Day X of Y" and the points. The day
 * and the bar use the Portfolio card's rule (`sprintHealth`: whole UTC days,
 * start and end both count), so the strip and the card agree. No item count
 * and no "N days left" here; classic keeps both (SprintSummaryLine).
 */
function TeamSprintSummary({
  sprint,
  points,
}: {
  sprint: IntervalWithCount;
  /** Shown only for an ACTIVE sprint with a matching, estimated report. */
  points: { done: number; total: number } | null;
}) {
  const start = new Date(sprint.startDate);
  const end = new Date(sprint.endDate);
  const { day, days, timePct } = sprintHealth({ start, end, total: 0, done: 0, now: new Date() });
  const { label: statusLabel, variant } = statusBadge(sprint.status);
  const report = sprintReport(sprint);
  const active = sprint.status === "ACTIVE";
  const dayText = typeof day === "number" && typeof days === "number" ? `Day ${day} of ${days}` : null;
  const bar = typeof timePct === "number";
  return (
    <div className="contents text-xs text-[var(--text-muted)]">
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <Badge variant={variant} showDot={false}>
          {statusLabel}
        </Badge>
        <span className="inline-flex items-center gap-1">
          <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {formatDateShortStable(start)} – {formatDateShortStable(end)}
        </span>
      </span>
      {sprint.goal ? <SprintGoalButton goal={sprint.goal} /> : null}
      {report && <SprintReportLine report={report} />}
      {active && (bar || dayText || points) && (
        <span className="ml-auto inline-flex items-center gap-2 whitespace-nowrap" data-testid="sprint-progress">
          {bar && (
            <span className="block h-1.5 w-16 overflow-hidden rounded-full bg-[var(--border)]" aria-hidden>
              <span
                className="block h-full rounded-full bg-[var(--primary)] transition-[width]"
                style={{ width: `${timePct}%` }}
              />
            </span>
          )}
          <span className="tabular-nums">
            {dayText}
            {points && (
              <>
                {dayText ? " · " : ""}
                {points.done} of {points.total} pts
              </>
            )}
          </span>
        </span>
      )}
    </div>
  );
}

/** The sprint goal as a small icon; its text opens in a popover (tap and keyboard). */
function SprintGoalButton({ goal }: { goal: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Sprint goal: ${goal}`}
        className="inline-flex items-center rounded-full p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--primary-tint)] hover:text-[var(--primary)]"
      >
        <Target className="h-3.5 w-3.5" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={4} className="isolate z-50">
          <Popover.Popup className="z-50 max-h-(--available-height) max-w-xs overflow-y-auto rounded-lg bg-popover p-3 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
            <Popover.Title render={<p />} className="mb-1 font-medium">
              Sprint goal
            </Popover.Title>
            <p className="whitespace-pre-wrap break-words">{goal}</p>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Two reports that say the same thing (the receiver keeps the old one). */
function samePoints(a: PointsReport, b: PointsReport): boolean {
  if (a.boardId !== b.boardId || a.intervalId !== b.intervalId || a.teamId !== b.teamId) return false;
  if (a.notReady || b.notReady) return !!a.notReady && !!b.notReady;
  return a.done === b.done && a.total === b.total && a.estimated === b.estimated;
}

function statusBadge(status: Interval["status"]): {
  label: string;
  variant: "progress" | "done" | "neutral";
} {
  switch (status) {
    case "ACTIVE":
      return { label: "Active", variant: "progress" };
    case "COMPLETED":
      return { label: "Completed", variant: "done" };
    default:
      return { label: "Planned", variant: "neutral" };
  }
}

/**
 * Pick the sprint to focus: prefer an ACTIVE one, else one whose date range
 * brackets today, else the next upcoming PLANNED, else the most recent. Only
 * considers SPRINT-kind intervals when any exist (a SCRUM board is sprint-driven),
 * otherwise falls back to any interval.
 */
function pickActiveSprint(intervals: IntervalWithCount[]): IntervalWithCount | null {
  if (!intervals.length) return null;
  const sprints = intervals.filter((c) => c.intervalKind === "SPRINT");
  const pool = sprints.length ? sprints : intervals;
  const now = Date.now();

  const activeStatus = pool.find((c) => c.status === "ACTIVE");
  if (activeStatus) return activeStatus;

  const bracketing = pool.find(
    (c) =>
      new Date(c.startDate).getTime() <= now &&
      new Date(c.endDate).getTime() >= now,
  );
  if (bracketing) return bracketing;

  const upcoming = pool
    .filter((c) => new Date(c.startDate).getTime() > now)
    .sort(
      (a, b) =>
        new Date(a.startDate).getTime() - new Date(b.startDate).getTime(),
    );
  if (upcoming[0]) return upcoming[0];

  return [...pool].sort(
    (a, b) => new Date(b.endDate).getTime() - new Date(a.endDate).getTime(),
  )[0];
}
