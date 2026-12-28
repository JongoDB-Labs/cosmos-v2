"use client";

import { useBoardQuery } from "@/components/boards/shared/use-board-query";
import { BoardQueryBar } from "@/components/boards/shared/board-query-bar";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTeamStep, passesTeamStep } from "@/components/boards/shared/team-step";
import { LoadError } from "@/components/ui/load-error";
import { loadErrorMessage } from "@/lib/query/load-state";
import { useLoadState } from "@/hooks/use-load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import { GridLayout, verticalCompactor } from "react-grid-layout";
import { FetchError, jsonFetch } from "@/lib/query/json-fetcher";
import {
  activeIntervalIds,
  holdsCurrentSprint,
  intervalPick,
  intervalsRetry,
  type IntervalPick,
} from "@/lib/query/interval-pick";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MetricCard } from "./widgets/metric-card";
import { StatusChart } from "./widgets/status-chart";
import { PriorityChart } from "./widgets/priority-chart";
import { BurndownChart } from "./widgets/burndown-chart";
import { WorkloadChart } from "./widgets/workload-chart";
import { ActivityFeed } from "./widgets/activity-feed";
import { SprintTrendView, PiRollupView } from "./sprint-history";
import { BurndownView } from "./burndown-view";
import {
  CycleTimePanel,
  ThroughputPanel,
  WorkTypeMixPanel,
  ScopeChangePanel,
  CarryoverPanel,
  ImpedimentsPanel,
  PiObjectivesPanel,
  toDeliveryItems,
} from "./delivery-panels";
import type { IntervalChange } from "@/lib/dashboard/scope-change";
import type { WorkItemLinkLike, ObjectiveLike } from "@/lib/dashboard/impediments";
import { FilterBar, emptyFilters, type BoardFilters } from "@/components/boards/shared/filter-bar";
import { BoardItemDetailSheet } from "@/components/work-items/board-item-detail-sheet";
import { projectStatusColumns, type StatusColumn } from "@/lib/boards/project-statuses";
import { teamsByUser, type TeamLike } from "@/lib/teams/item-teams";
import { matchesFilters } from "@/lib/work-items/board-filters";
import { cn } from "@/lib/utils";
import { useTeamLayout } from "@/components/projects/team-layout-context";
import { assigneeLabel, workloadBuckets } from "./workload";
import { WidgetGrid } from "./widget-grid";
import { FitWidth } from "./fit-width";
import { TeamPanels } from "./team-panels";
import { localDayKey } from "./widgets/widget-parts";
import { sharedMax, splitByTeam, teamPanels } from "./team-split";
import { isProgramIncrement } from "@/lib/intervals/pi-lifecycle";
import {
  activeBurndown,
  categoryMapOf,
  deriveBoardWidgetData,
  groupSlipped,
  inSprint,
  memberNamesOf,
  metricsOf,
  OVERVIEW_LIST_LABEL,
  overviewRows,
  prioritySeries,
  SLIPPAGE_LABEL,
  slippageStatuses,
  statusSeries,
  tabScope,
  type OverviewRows,
  type TabScope,
} from "./dashboard-derive";
import {
  readBuilderWidgets,
  EMPTY_WIDGET_DATA,
  type BoardWidgetData,
} from "@/lib/boards/widget-data";
import type { WorkItem, Board, BoardColumn, OrgMember, Interval } from "@/types/models";
import type { PersonalLayoutResponse } from "@/lib/boards/personal-layout";

import "react-grid-layout/css/styles.css";
import { intervalChildrenById } from "@/lib/intervals/interval-tree";

/** Stable while loading, so memos keyed on the list do not re-run every render. */
const NO_STATUSES: StatusColumn[] = [];
const NO_INTERVALS: Interval[] = [];
const NO_DELIVERY: ReturnType<typeof toDeliveryItems> = [];
/** Off the Current sprint tab: no scope work runs. */
const NO_SCOPE: TabScope = { kind: "none", sprint: null, burndown: null };

/**
 * What a clicked card or chart lists, as data (never rows or a closure), so an
 * open list is resolved again on every render: it follows a scope change, a
 * refetch, an item that moves, and a status-category refresh (USMCPO-64).
 * An assignee bar keeps the user ids behind its label at the click.
 */
type DrillMatch =
  | { by: "category"; key: string }
  | { by: "priority"; key: string }
  | { by: "assignees"; userIds: string[] };

function drillMatches(i: WorkItem, match: DrillMatch, catOf: (i: WorkItem) => string): boolean {
  switch (match.by) {
    case "category":
      return catOf(i) === match.key;
    case "priority":
      return i.priority === match.key;
    case "assignees":
      return !!i.assigneeId && match.userIds.includes(i.assigneeId);
  }
}

/** The line at the top of the Current sprint tab: what it shows (wording approved, USMCPO-64). */
function scopeLine(scope: TabScope, stale: boolean): string {
  let text: string;
  if (scope.kind === "noAccess") text = "Showing all items (you can't see sprints).";
  else if (scope.kind === "none") text = "No sprints yet — showing all items.";
  else if (scope.kind === "pick" || scope.kind === "filter") text = "Showing your filter's results.";
  else {
    const s = scope.sprint;
    const state = s?.status === "ACTIVE" ? "active" : s?.status === "COMPLETED" ? "last completed" : "planned";
    text = `Showing ${s?.name ?? ""} (${state}).`;
  }
  return stale ? `${text} The interval list could not be refreshed.` : text;
}

/**
 * The list a clicked card or chart opens. A chart's is resolved live from a
 * match. An Overview card's reads the live rows behind its count
 * (`overviewRows`), so the list and the card always show the same number.
 */
type Drill =
  | { kind: "rows"; title: string; match: DrillMatch }
  | { kind: "overview"; list: keyof OverviewRows }
  // By team (USMCPO-58 1c): which panel and which count, never rows, so the
  // open list always shows the panel's current rows.
  | { kind: "split"; key: string; list: keyof OverviewRows };

interface DashboardViewProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
}

/**
 * Grid positions for the desktop layout.
 *
 * EVERY widget key must appear in EVERY breakpoint. react-grid-layout gives a
 * child with no matching entry a default 1x1 cell at the origin, so the widget
 * still renders — collapsed to an unreadable sliver, stacked under whatever else
 * landed there. That is exactly how "Blocked Work" and "Work Type Mix" reached
 * production looking broken: the component tests mock react-grid-layout and
 * assert against the mobile stack, so nothing exercised this array at all.
 *
 * `dashboard-layout.test.ts` now fails if a widget is missing an entry.
 */
const DEFAULT_LAYOUTS = {
  lg: [
    { i: "metrics", x: 0, y: 0, w: 12, h: 3 },
    { i: "status", x: 0, y: 3, w: 4, h: 7 },
    { i: "priority", x: 4, y: 3, w: 4, h: 7 },
    { i: "workload", x: 8, y: 3, w: 4, h: 7 },
    { i: "burndown", x: 0, y: 10, w: 6, h: 7 },
    { i: "activity", x: 6, y: 10, w: 6, h: 7 },
    { i: "impediments", x: 0, y: 17, w: 6, h: 7 },
    { i: "worktype", x: 6, y: 17, w: 6, h: 7 },
  ],
  md: [
    { i: "metrics", x: 0, y: 0, w: 10, h: 3 },
    { i: "status", x: 0, y: 3, w: 5, h: 7 },
    { i: "priority", x: 5, y: 3, w: 5, h: 7 },
    { i: "workload", x: 0, y: 10, w: 5, h: 7 },
    { i: "burndown", x: 5, y: 10, w: 5, h: 7 },
    { i: "activity", x: 0, y: 17, w: 10, h: 7 },
    { i: "impediments", x: 0, y: 24, w: 5, h: 7 },
    { i: "worktype", x: 5, y: 24, w: 5, h: 7 },
  ],
  sm: [
    { i: "metrics", x: 0, y: 0, w: 6, h: 4 },
    { i: "status", x: 0, y: 4, w: 6, h: 7 },
    { i: "priority", x: 0, y: 11, w: 6, h: 7 },
    { i: "workload", x: 0, y: 18, w: 6, h: 7 },
    { i: "burndown", x: 0, y: 25, w: 6, h: 7 },
    { i: "activity", x: 0, y: 32, w: 6, h: 7 },
    { i: "impediments", x: 0, y: 39, w: 6, h: 7 },
    { i: "worktype", x: 0, y: 46, w: 6, h: 7 },
  ],
};

/** The three widgets By team replaces with its per-team panels. */
export const SPLIT_WIDGETS = new Set(["metrics", "workload", "burndown"]);

/**
 * The desktop grid in By team (USMCPO-58 1c): the five widgets that are not
 * split, with no hole. A separate constant (and a grid remount per mode)
 * rather than trusting react-grid-layout to restore Combined's cells.
 */
export const BY_TEAM_LAYOUT_LG = [
  { i: "status", x: 0, y: 0, w: 4, h: 7 },
  { i: "priority", x: 4, y: 0, w: 4, h: 7 },
  { i: "worktype", x: 8, y: 0, w: 4, h: 7 },
  { i: "activity", x: 0, y: 7, w: 6, h: 7 },
  { i: "impediments", x: 6, y: 7, w: 6, h: 7 },
];

export function DashboardView({ orgId, projectId, projectKey, boardId }: DashboardViewProps) {
  const basePath = `/api/v1/orgs/${orgId}/projects/${projectId}`;
  // Team layout's end room for the Claude button (USMCPO-109 B1), on the last
  // block only in Team layout, so a classic Dashboard's markup is unchanged.
  const endRoom = useTeamLayout().teamLayout ? "board-end-room" : undefined;

  const boardKey = useOrgQueryKey("board", boardId);
  const myLayoutKey = useOrgQueryKey("board-layout", boardId);
  // Sprint Health answered only "how is the sprint in flight?". These add the
  // two questions a team asks between ceremonies. Current stays the default so
  // the board opens exactly as it did.
  const [healthView, setHealthView] = useState<"current" | "burndown" | "across">("current");
  // "Trend across sprints" and "PI rollup" were two tabs asking the same
  // question at two altitudes, so a reader wanting both had to remember which
  // tab held which. One tab, one toggle: the SCOPE is the variable, not the
  // destination. Sprint is the default because that is the cadence a team
  // actually runs on; the increment view is the one you go looking for.
  const [timeScope, setTimeScope] = useState<"sprint" | "pi">("sprint");
  // Combined / By team (USMCPO-58 1c). Stored with its board: a same-type
  // board can change without a remount, and the new board starts Combined.
  // Not remembered across reloads, like the two toggles above.
  const [storedTeamView, setTeamView] = useState<{ boardId: string; view: "combined" | "byTeam" }>({
    boardId,
    view: "combined",
  });
  if (storedTeamView.boardId !== boardId) setTeamView({ boardId, view: "combined" });
  const teamView = storedTeamView.boardId === boardId ? storedTeamView.view : "combined";
  const captionId = useId();

  // Sprint Health was the only board family with no filtering at all — every
  // number on it described the whole project, so a lead could not ask "how is MY
  // team doing?" without leaving the page. This uses the SHARED predicate and
  // the SHARED control (see lib/work-items/board-filters.ts); a dashboard that
  // filtered differently from the boards it summarises would be worse than one
  // that does not filter.
  const [filters, setFilters] = useState<BoardFilters>(emptyFilters);

  const itemsKey = useOrgQueryKey("work-items", projectId);
  const changesKey = useOrgQueryKey("interval-changes", projectId);
  const linksKey = useOrgQueryKey("work-item-links", projectId);
  const objectivesKey = useOrgQueryKey("objectives", projectId);
  const membersKey = useOrgQueryKey("members");
  const intervalsKey = useOrgQueryKey("intervals", projectId);
  const boardsKey = useOrgQueryKey("boards", projectId);
  const teamsKey = useOrgQueryKey("project-teams", projectId);
  const statusesKey = useOrgQueryKey("statuses", projectId, "archived");

  const [boardQ, itemsQ, membersQ, intervalsQ, changesQ, linksQ, objectivesQ, boardsQ, teamsQ, statusesQ] =
    useQueries({
    queries: [
      {
        queryKey: boardKey,
        queryFn: () => jsonFetch<Board>(`${basePath}/boards/${boardId}`),
      },
      {
        queryKey: itemsKey,
        queryFn: () => jsonFetch<WorkItem[]>(`${basePath}/work-items`),
      },
      {
        queryKey: membersKey,
        queryFn: () => jsonFetch<OrgMember[]>(`/api/v1/orgs/${orgId}/members`),
      },
      {
        queryKey: intervalsKey,
        queryFn: () => jsonFetch<Interval[]>(`${basePath}/intervals`),
        // A 403 is never retried: a retry that failed differently would hide
        // that the viewer can't read sprints (USMCPO-64).
        retry: intervalsRetry,
      },
      {
        // Scope churn is the one panel that cannot be derived from the items
        // themselves — an item that LEFT a sprint is not in that sprint any
        // more, so only the activity history remembers it happened.
        queryKey: changesKey,
        queryFn: () =>
          jsonFetch<{ changes: IntervalChange[]; truncated: boolean }>(
            `${basePath}/interval-changes`,
          ),
      },
      {
        // Blocking is a RELATIONSHIP, not a field, so it lives in the links
        // table rather than on the item — nothing on a work item says it is
        // stuck.
        queryKey: linksKey,
        queryFn: () => jsonFetch<WorkItemLinkLike[]>(`${basePath}/work-item-links`),
      },
      {
        queryKey: objectivesKey,
        queryFn: () => jsonFetch<ObjectiveLike[]>(`${basePath}/objectives`),
      },
      {
        // A DASHBOARD board owns NO columns: `POST /boards` seeds them from
        // `BOARD_TYPE_REGISTRY[type].defaultColumns` and only the two ceremony
        // types declare any. Every category on this screen is therefore read
        // from a board that has nothing to say about categories — see `columns`
        // below. Same key the boards list already uses, so this is shared.
        queryKey: boardsKey,
        queryFn: () => jsonFetch<Board[]>(`${basePath}/boards`),
      },
      {
        queryKey: teamsKey,
        queryFn: () => jsonFetch<TeamLike[]>(`${basePath}/teams`),
      },
      {
        // Archived ones too: an item keeps its status when the status is
        // archived, and Schedule Slippage needs that status's category.
        queryKey: statusesKey,
        queryFn: () => jsonFetch<StatusColumn[]>(`${basePath}/statuses?archived=true`),
      },
    ],
    });

  const board: Board | null = boardQ.data ?? null;
  // What "done" and "in progress" MEAN on this board.
  //
  // This read the host board's own columns, and a Dashboard board is created
  // with none — so the map was empty, every item fell through to TODO, and
  // Completed / In Progress sat at 0 next to a Status Distribution donut that
  // was 100% "TODO" whatever the tickets actually said. `columnKey` is a
  // PROJECT-level value, so when the host board has no workflow of its own the
  // project's is the right one to describe it with. A board that DOES own
  // columns still wins, so nothing changes on the boards that have them —
  // `POST /projects` seeds real columns onto every board it creates, and those
  // beat a union that is ordered across boards and includes ceremony lanes.
  //
  // Same precedence as `board-item-detail-sheet.tsx`; the two describe one
  // workflow and `status-column-precedence.test.tsx` asserts them together.
  const columns: BoardColumn[] = useMemo(() => {
    const own = (board?.columns ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
    return own.length > 0 ? own : projectStatusColumns(boardsQ.data ?? []);
  }, [board, boardsQ.data]);
  // Memoised because `?? []` mints a NEW array on every render, which would make
  // every downstream useMemo — filtering, metrics, burndown — recompute each
  // time regardless of whether the data changed.
  const items: WorkItem[] = useMemo(() => itemsQ.data ?? [], [itemsQ.data]);
  const members: OrgMember[] = useMemo(() => membersQ.data ?? [], [membersQ.data]);
  // ── Can this viewer read intervals? (USMCPO-64) ─────────────────────────────
  //
  // The intervals route needs SPRINT_READ; the board needs only BOARD_READ and
  // ITEM_READ, so a 403 is a lasting state, not a failure. A latch, so a cached
  // list never comes back after a denial: it counts reads (never time stamps,
  // which tie under a frozen clock). Only a later successful read clears it; a
  // second 403 latches again.
  const qc = useQueryClient();
  const intervalsDataCount = qc.getQueryState(intervalsKey)?.dataUpdateCount ?? 0;
  const [denied, setDenied] = useState<{ errorCount: number; dataCount: number } | null>(null);
  if (
    intervalsQ.error instanceof FetchError &&
    intervalsQ.error.status === 403 &&
    intervalsQ.errorUpdateCount !== denied?.errorCount
  ) {
    setDenied({ errorCount: intervalsQ.errorUpdateCount, dataCount: intervalsDataCount });
  }
  const noAccess = denied !== null && intervalsDataCount === denied.dataCount;
  // A first read that failed (not a 403): the tab can't know its sprint.
  const intervalsUnavailable = intervalsQ.isError && intervalsQ.data === undefined && !noAccess;
  // A failed refresh: the last list is kept, and the tab says so.
  const intervalsStale = intervalsQ.isError && intervalsQ.data !== undefined && !noAccess;
  // Empty under noAccess, so no tab, panel or sheet shows a cached interval.
  const intervals: Interval[] = useMemo(
    () => (noAccess ? NO_INTERVALS : (intervalsQ.data ?? NO_INTERVALS)),
    [noAccess, intervalsQ.data],
  );
  // `currentSprint()` is sent as these ids (see use-board-query): the board's
  // own ACTIVE intervals, so its rows and its pick come from one list.
  const activeIdsKey = !noAccess && intervalsQ.data ? activeIntervalIds(intervalsQ.data).join(",") : null;
  const currentSprintIds = useMemo(
    () => (activeIdsKey === null ? undefined : activeIdsKey ? activeIdsKey.split(",") : []),
    [activeIdsKey],
  );
  const statuses = statusesQ.data ?? NO_STATUSES;
  const slippageLookup = useMemo(() => slippageStatuses(statuses, columns), [statuses, columns]);

  // A status can be newer than the cached list. Until the list is read again its
  // category is unknown and its finished items could count as late, so an
  // unknown key asks for a fresh list. Once per key, or a key the server does
  // not know either would refetch forever. If that read failed, the next change
  // to the items' cache may ask again. A failed FIRST read is left to the Retry button.
  const askedFor = useRef(new Map<string, number>());
  const {
    isFetching: statusesFetching,
    isError: statusesFailed,
    refetch: refetchStatuses,
  } = statusesQ;
  const statusesLoaded = statusesQ.data !== undefined;
  const itemsReadAt = itemsQ.dataUpdatedAt;
  useEffect(() => {
    if (!statusesLoaded || statusesFetching) return;
    const missing = items
      .filter((i) => !slippageLookup.has(i.columnKey))
      .map((i) => `${projectId}:${i.columnKey}`)
      .filter((k) => {
        const askedAt = askedFor.current.get(k);
        return askedAt === undefined || (statusesFailed && itemsReadAt > askedAt);
      });
    if (missing.length === 0) return;
    missing.forEach((k) => askedFor.current.set(k, itemsReadAt));
    void refetchStatuses();
  }, [
    items,
    itemsReadAt,
    slippageLookup,
    projectId,
    statusesLoaded,
    statusesFetching,
    statusesFailed,
    refetchStatuses,
  ]);

  const loading =
    boardQ.isLoading ||
    itemsQ.isLoading ||
    membersQ.isLoading ||
    intervalsQ.isLoading ||
    statusesQ.isLoading;

  // Fatal vs stale: a failed background refresh keeps the loaded board
  // (lib/query/load-state.ts).
  const load = useLoadState([
    { queryKey: boardKey, query: boardQ, notFoundIsAccess: true },
    { queryKey: itemsKey, query: itemsQ, notFoundIsAccess: true },
    { queryKey: statusesKey, query: statusesQ, notFoundIsAccess: true },
  ]);
  useRefreshFailedNotice(load.refreshFailed, load.noticeKey);

  // With the query language on, the bar and the board's scope are one CQL query (boards/shared/use-board-query).
  const boardQuery = useBoardQuery({
    orgId,
    projectId,
    config: board?.config,
    rows: items as unknown as Record<string, unknown>[],
    currentSprintIds,
  });
  const scopeWhere = boardQuery.scopeWhere;
  // A filter-bar interval pick made before a denial would keep filtering while
  // the Interval select is hidden, so it is cleared.
  if (noAccess && filters.intervalId) setFilters({ ...filters, intervalId: emptyFilters.intervalId });

  // `currentSprint()` sent as a function (no ACTIVE interval here) while the
  // server may already see a new sprint: read intervals again, once per
  // predicate reply. `intervalsKey` is a new array every render, so the ref
  // guard is what keeps this from restarting the read on each one.
  const lastReread = useRef<unknown>(null);
  useEffect(() => {
    if (scopeWhere.state !== "ready" || !scopeWhere.where || !scopeWhere.reply) return;
    if (lastReread.current === scopeWhere.reply) return;
    if (noAccess || currentSprintIds === undefined || currentSprintIds.length > 0) return;
    if (!holdsCurrentSprint(scopeWhere.where)) return;
    lastReread.current = scopeWhere.reply;
    void qc.invalidateQueries({ queryKey: intervalsKey });
  }, [scopeWhere, noAccess, currentSprintIds, qc, intervalsKey]);
  // A PI selection in the Interval filter means the PI's own work and any
  // sprint under it (3d90c48e).
  const intervalChildren = useMemo(() => intervalChildrenById(intervals), [intervals]);
  // The team rule needs this map, not just the list: a team's work is the items
  // naming it PLUS its members' items that name no team. Without it the filter
  // is documented as inert (board-filters.ts), so the control would look like
  // it worked and do nothing.
  const teams: TeamLike[] = useMemo(() => teamsQ.data ?? [], [teamsQ.data]);
  const teamsByUserId = useMemo(() => teamsByUser(teams), [teams]);
  // Team layout (USMCPO-58 1b-ii): on a DASHBOARD board with the switch on, the
  // header's team replaces the FilterBar's team. Inactive → a pass-through.
  // PORTFOLIO and PROGRAM boards are never active.
  const teamStep = useTeamStep(filters, setFilters);
  const { eff } = teamStep;
  const barFilters = teamStep.barFilters;
  // Every filter except the team step (1c builds its Combined/By team views on
  // this list).
  //
  // Keyed on the pieces it reads, not on `boardQuery` (a new object each
  // render), plus a clock key, so the lists and memos below (By team's split
  // among them) are rebuilt only when something they show changed
  // (USMCPO-87). Every clock reader below reads the reader's local day, so the
  // key is the local day. A time-based due filter compares instants (a due
  // date can carry a time of day), so while one is on the key is the instant.
  const { enabled: cqlOn, keep } = boardQuery;
  const clockNow = new Date();
  const timedDue =
    !cqlOn && (barFilters.due === "overdue" || barFilters.due === "week" || barFilters.due === "month");
  const clockKey = timedDue ? String(clockNow.getTime()) : localDayKey(clockNow);
  const preTeamItems = useMemo(() => {
    // One instant for the whole pass, so a due-date filter cannot classify two
    // items differently because the clock ticked between them. Rebuilt when
    // the items, filters or local day change (`clockKey`); whenever the clock
    // moves while a time-based due filter is on.
    const now = new Date();
    return items.filter((i) =>
      cqlOn ? keep(i) : matchesFilters(i, barFilters, [], teamsByUserId, now, { intervalChildren }),
    );
    // `clockKey` is a cache key only: a new local day, or a moved clock under a
    // time-based due filter. (This disable also hides future missing deps here:
    // check this list by hand when the body changes.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, barFilters, cqlOn, keep, intervalChildren, teamsByUserId, clockKey]);
  // Every filter, the team step included: the other tabs read this.
  const filteredItems = useMemo(
    () => (eff.active ? preTeamItems.filter((i) => passesTeamStep(eff, i, teamsByUserId)) : preTeamItems),
    [preTeamItems, eff, teamsByUserId],
  );

  // ── The Current sprint tab's scope (USMCPO-64) ─────────────────────────────
  //
  // The tab shows one interval: the one the filter picks, else the current
  // sprint (the rule the burndown always used). The pick is read from the
  // predicate's reply, the same reply that decides the rows.
  const onCurrent = healthView === "current";
  // The body shows no counts while the rows are not settled.
  const bodyPending = onCurrent && scopeWhere.state === "pending";
  const notEstablished: { title: string; error: unknown; retry: () => unknown } | null = !onCurrent
    ? null
    : intervalsUnavailable
      ? { title: "Failed to load sprints", error: intervalsQ.error, retry: intervalsQ.refetch }
      : scopeWhere.state === "error"
        ? { title: "Failed to apply the filter", error: scopeWhere.error, retry: scopeWhere.retry }
        : null;
  const barIntervalId = barFilters.intervalId;
  const pick: IntervalPick | null = useMemo(() => {
    if (!onCurrent || noAccess) return null;
    if (scopeWhere.state === "refused") return { kind: "filter" };
    if (scopeWhere.state !== "ready") return null;
    if (scopeWhere.where) return intervalPick(scopeWhere.where, intervals, preTeamItems);
    if (cqlOn) return { kind: "none" };
    // The filter bar: one loaded interval that is not a PI. A PI means the PI
    // and its sprints, and an unknown id can't be narrowed on.
    if (!barIntervalId) return { kind: "none" };
    const iv = intervals.find((i) => i.id === barIntervalId);
    return iv && !isProgramIncrement(iv.intervalKind) ? { kind: "pick", id: iv.id } : { kind: "filter" };
  }, [onCurrent, noAccess, scopeWhere, intervals, preTeamItems, cqlOn, barIntervalId]);
  const scope = useMemo(
    () => (!onCurrent ? NO_SCOPE : tabScope({ pick: pick ?? { kind: "none" }, intervals, noAccess })),
    [onCurrent, pick, intervals, noAccess],
  );
  // What every widget, saved widget and drill-down on the tab reads. On the
  // other tabs it is `filteredItems` itself.
  const sprintItems = useMemo(
    () => inSprint(filteredItems, onCurrent ? (scope.sprint?.id ?? null) : null),
    [filteredItems, onCurrent, scope],
  );

  // Every number below comes from `dashboard-derive.ts`, which the saved
  // widgets' bag is built from too — one derivation, so a stock panel and a
  // widget showing the same thing cannot disagree.
  const columnCategoryMap = useMemo(() => categoryMapOf(columns), [columns]);

  const memberMap = useMemo(() => memberNamesOf(members), [members]);

  // The rows behind the four Overview cards; each card's list shows its rows,
  // so a count and its list cannot disagree (the rule By team's panels use).
  const overview = useMemo(
    () => overviewRows(sprintItems, columnCategoryMap, slippageLookup, new Date()),
    [sprintItems, columnCategoryMap, slippageLookup],
  );
  const metrics = useMemo(() => metricsOf(overview), [overview]);
  const slipped = overview.overdue;

  const statusData = useMemo(
    () => statusSeries(sprintItems, columnCategoryMap),
    [sprintItems, columnCategoryMap],
  );

  const priorityData = useMemo(() => prioritySeries(sprintItems), [sprintItems]);

  // Drill-down (FR 81918e0e): clicking a metric or chart segment opens a list
  // of the matching tickets.
  //
  // A row used to be a <Link> to `/{org}/work-items?item=…`, which threw the reader
  // out of Sprint Health entirely to edit one overdue ticket — and left them on
  // the Issues page afterwards. Every other board opens the ticket in place, so
  // this does too: same sheet, same editing, and a save lands in the very
  // `work-items` cache entry this board's numbers are computed from.
  const [drill, setDrill] = useState<Drill | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  // A change of the effective team closes an open drill-down (a chart's or an
  // Overview card's). A By team drill reads its rows from the panels, which ignore
  // the header, so it stays (1c).
  const effTeamKey = eff.active ? (eff.teamId ?? "__all__") : "__off__";
  const lastEffTeamKey = useRef(effTeamKey);
  useEffect(() => {
    if (lastEffTeamKey.current === effTeamKey) return;
    lastEffTeamKey.current = effTeamKey;
    setDrill((d) => (d?.kind === "split" ? d : null));
  }, [effTeamKey]);
  const openDrill = (title: string, match: DrillMatch) => setDrill({ kind: "rows", title, match });
  const catOf = (i: WorkItem) => columnCategoryMap.get(i.columnKey) ?? "TODO";

  // Workload data (shares `assigneeLabel` with the drill-down below so the bar
  // a user clicks and the tickets it lists always describe the same bucket).
  const workloadData = useMemo(
    () => workloadBuckets(sprintItems, memberMap),
    [sprintItems, memberMap],
  );

  // Burndown for the active interval, via the SHARED computation
  // (lib/intervals/burndown.ts — points vs counts, weekends, day boundaries and
  // reopened items are all handled there, once).
  // The tab's interval (a one-item list: drawn whatever its status).
  const burndownData = useMemo(
    () => activeBurndown(sprintItems, scope.burndown ? [scope.burndown] : [], columnCategoryMap, new Date()),
    [sprintItems, scope, columnCategoryMap],
  );

  // One adaptation of the tab's set, shared by Blocked Work and Work Type Mix,
  // so "done" and "type" cannot come to mean different things on the same
  // screen. Built only on the tab that shows them.
  const sprintDeliveryItems = useMemo(
    () => (onCurrent ? toDeliveryItems(sprintItems, columns) : NO_DELIVERY),
    [onCurrent, sprintItems, columns],
  );
  // Across time reads the unnarrowed filtered set; built only there.
  const onAcross = healthView === "across";
  const deliveryItems = useMemo(
    () => (onAcross ? toDeliveryItems(filteredItems, columns) : NO_DELIVERY),
    [onAcross, filteredItems, columns],
  );
  // Scope change and carry-over read the list before the team step (parent
  // plan: "a second deliveryItems before the team step"); 1c labels them.
  const preTeamDeliveryItems = useMemo(
    () => (!onAcross ? NO_DELIVERY : eff.active ? toDeliveryItems(preTeamItems, columns) : deliveryItems),
    [onAcross, eff.active, preTeamItems, columns, deliveryItems],
  );

  // ── The widget layout this board has saved, if any ─────────────────────────
  //
  // `Board.config.widgets` is what the builder at
  // `boards/[boardId]/builder` writes, and until now THIS BOARD was the
  // missing half: the key had exactly one reader in the repo (the builder
  // reloading its own state), so a saved layout was never drawn anywhere. An
  // empty or malformed value falls through to `DEFAULT_LAYOUTS` below, which
  // is still the normal case for every board that exists today.
  const savedWidgets = useMemo(
    () => readBuilderWidgets(board?.config),
    [board?.config],
  );

  // ── This viewer's own arrangement of it, if they made one ──────────────────
  //
  // A personal layout changes what THIS person sees and nothing else: the
  // shared layout above stays the board's, for everyone who has not made their
  // own. It is read from its own route, which gates it exactly as the board is
  // gated, and a failure falls back to the shared layout rather than blanking
  // the board — the personal view is a preference, not the board.
  const myLayoutQ = useQuery({
    queryKey: myLayoutKey,
    queryFn: () =>
      jsonFetch<PersonalLayoutResponse>(`${basePath}/boards/${boardId}/my-layout`),
  });
  const personalWidgets = useMemo(
    () =>
      myLayoutQ.data?.layout
        ? readBuilderWidgets({ widgets: myLayoutQ.data.layout.widgets })
        : null,
    [myLayoutQ.data],
  );
  const usingPersonal = personalWidgets !== null;
  const activeWidgets = personalWidgets ?? savedWidgets;
  const resetLayout = useOrgMutation({
    mutationFn: () =>
      jsonFetch<void>(`${basePath}/boards/${boardId}/my-layout`, { method: "DELETE" }),
    invalidate: [["board-layout", boardId]],
  });

  // Everything a saved widget may read, derived from the SAME filtered set the
  // stock panels use — so the filter bar above narrows a custom layout exactly
  // as it narrows the default one.
  const widgetData: BoardWidgetData = useMemo(() => {
    // Short-circuit on a board with no saved widgets: it renders the stock
    // panels and never reads the bag, so deriving a row per filtered item there
    // would be a cost paid by every default dashboard for nothing.
    // The saved grid renders only on the Current sprint tab.
    if (activeWidgets.length === 0 || !onCurrent) return EMPTY_WIDGET_DATA;
    return deriveBoardWidgetData({
      items: sprintItems,
      columns,
      statuses,
      members,
      intervals,
      burndownInterval: scope.burndown,
      projectKey,
      now: new Date(),
    });
  }, [activeWidgets, onCurrent, sprintItems, columns, statuses, members, intervals, scope, projectKey]);

  // ── By team (USMCPO-58 1c) ──────────────────────────────────────────────────
  //
  // Shown only on an unlocked Dashboard board with the team step on, once the
  // teams list has loaded (and not failed a refresh) with at least one team.
  // `board.teamId` is DV's own read, so a board that gets a team while open
  // stops splitting at its next refetch.
  const boardLocked = eff.active && (eff.locked || Boolean(board?.teamId));
  const teamsReady = teamsQ.isSuccess;
  const canSplit = eff.active && !boardLocked && teamsReady && teams.length > 0;
  const splitWanted = canSplit && teamView === "byTeam" && healthView === "current";
  // The list before the team step (the split ignores the header's team),
  // narrowed to the tab's scope like Combined. Built when the items, filters,
  // scope, teams or local day change (whenever the clock moves while a
  // time-based due filter is on): see `preTeamItems`.
  const split = useMemo(
    () => (splitWanted ? splitByTeam(inSprint(preTeamItems, scope.sprint?.id ?? null), teams, teamsByUserId) : null),
    [splitWanted, preTeamItems, scope, teams, teamsByUserId],
  );
  const pass = useMemo(() => {
    const now = new Date();
    const panels =
      split && !split.unknownTeam
        ? teamPanels(split.buckets, {
            categories: columnCategoryMap,
            lookup: slippageLookup,
            active: scope.burndown,
            memberMap,
            now,
          })
        : [];
    return { now, panels, max: sharedMax(panels) };
  }, [split, columnCategoryMap, slippageLookup, scope, memberMap]);
  const panels = pass.panels;
  const byTeam = splitWanted && split !== null && !split.unknownTeam;
  const onDrill = useCallback(
    (key: string, list: keyof OverviewRows) => setDrill({ kind: "split", key, list }),
    [setDrill],
  );
  // A split drill never outlives its panel: gone when the split is (a board
  // change resets the view first), when its bucket is, or on a fatal error.
  const splitBucket =
    drill?.kind === "split" ? panels.find((p) => p.key === drill.key) : undefined;
  if (drill?.kind === "split" && (!byTeam || !splitBucket || load.fatal)) setDrill(null);
  // While the tab holds (rows unsettled, or not established), an open list
  // would show an old scope: it closes (USMCPO-64).
  else if (drill && (bodyPending || notEstablished)) setDrill(null);

  // Wait for the personal layout too, or a person with one would watch the
  // shared layout paint and then be swapped out from under them.
  if (loading || myLayoutQ.isLoading) return <DashboardSkeleton />;

  if (load.fatal) {
    if (load.fetching) return <DashboardSkeleton />;
    return (
      <LoadError
        title="Failed to load board"
        description={loadErrorMessage(load.fatalError)}
        onRetry={load.retry}
      />
    );
  }

  // A picked team needs the roster: its work includes its members' items that
  // name no team. Without it those rows would silently drop out.
  if (eff.active && eff.teamId && !teamsQ.data) {
    if (!teamsQ.isError) return <DashboardSkeleton />;
    return (
      <LoadError
        title="Failed to load teams"
        description={loadErrorMessage(teamsQ.error)}
        onRetry={() => void teamsQ.refetch()}
      />
    );
  }

  // Define each widget once; reused by both the desktop GridLayout and the
  // mobile vertical stack so we don't duplicate rendering logic.
  const widgetDefs: Array<{
    key: string;
    title: string;
    body: React.ReactNode;
  }> = [
    {
      key: "metrics",
      title: "Overview",
      body: (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <MetricCard
            label="Total Items"
            value={metrics.total}
            onClick={() => setDrill({ kind: "overview", list: "all" })}
          />
          <MetricCard
            label="Completed"
            value={metrics.completed}
            // `text-green-500` is 2.28:1 on white, which fails even the
            // relaxed 3:1 that large bold text is allowed. The red and blue
            // values beside it clear 3:1 at this size and are left alone.
            color="text-[var(--status-done-text)]"
            onClick={() => setDrill({ kind: "overview", list: "completed" })}
          />
          <MetricCard
            label="In Progress"
            value={metrics.inProgress}
            color="text-blue-500"
            onClick={() => setDrill({ kind: "overview", list: "inProgress" })}
          />
          <MetricCard
            label={SLIPPAGE_LABEL}
            value={slipped.length}
            color="text-red-500"
            trend={slipped.length > 0 ? "down" : "flat"}
            trendValue={slipped.length > 0 ? "Action needed" : "On track"}
            onClick={() => setDrill({ kind: "overview", list: "overdue" })}
          />
        </div>
      ),
    },
    {
      key: "status",
      title: "Status Distribution",
      body: (
        <StatusChart
          data={statusData}
          // The slice's name is its category with " " for "_" (statusSeries).
          onSliceClick={(name) => openDrill(name, { by: "category", key: name.replace(" ", "_") })}
        />
      ),
    },
    {
      key: "priority",
      title: "Priority Distribution",
      body: (
        <PriorityChart
          data={priorityData}
          onSliceClick={(name) =>
            openDrill(`${name} priority`, { by: "priority", key: name.toUpperCase() })
          }
        />
      ),
    },
    {
      key: "workload",
      title: "Assignee Workload",
      body: (
        <WorkloadChart
          data={workloadData}
          // The ids behind the bar's label now, from the bar's own items: the
          // "Unknown" bar holds every assignee missing from the member list.
          onSliceClick={(name) =>
            openDrill(name, {
              by: "assignees",
              userIds: [
                ...new Set(
                  sprintItems
                    .filter((i) => assigneeLabel(i, memberMap) === name)
                    .map((i) => i.assigneeId)
                    .filter((id): id is string => !!id),
                ),
              ],
            })
          }
        />
      ),
    },
    {
      key: "burndown",
      title: "Interval Burndown",
      body: <BurndownChart data={burndownData} />,
    },
    {
      key: "activity",
      title: "Recent Activity",
      body: <ActivityFeed items={sprintItems} projectKey={projectKey} />,
    },
    {
      key: "impediments",
      title: "Blocked Work",
      body: (
        <ImpedimentsPanel
          items={sprintDeliveryItems}
          links={linksQ.data ?? []}
          loading={linksQ.isLoading}
          bare
        />
      ),
    },
    {
      // Status and priority say where the work STANDS; neither says what kind of
      // work it is. A sprint that is 60% defects and one that is 60% features
      // are indistinguishable on this board without it, and they call for
      // opposite conversations.
      key: "worktype",
      title: "Work Type Mix",
      // `bare`: the grid cell already draws the border and the heading.
      body: <WorkTypeMixPanel items={sprintDeliveryItems} bare />,
    },
  ];

  const drillRows =
    drill?.kind === "overview"
      ? overview[drill.list]
      : drill?.kind === "split"
        ? (splitBucket?.rows[drill.list] ?? [])
        : drill?.kind === "rows"
          ? sprintItems.filter((i) => drillMatches(i, drill.match, catOf))
          : [];
  const drillTitle =
    drill?.kind === "overview"
      ? OVERVIEW_LIST_LABEL[drill.list]
      : drill?.kind === "split"
        ? `${splitBucket?.name ?? ""}: ${OVERVIEW_LIST_LABEL[drill.list]}`
        : drill?.title;
  // Combined's slippage list and a panel's Schedule Slippage list are grouped
  // by status, the same way.
  const drillGrouped =
    (drill?.kind === "overview" || drill?.kind === "split") && drill.list === "overdue";
  const drillRow = (i: WorkItem, status: string) => (
    <DrillRow
      key={i.id}
      item={i}
      projectKey={projectKey}
      status={status}
      onOpen={() => {
        // The list dialog closes first: two stacked modals fight over
        // the focus trap, and the sheet is what the user asked for.
        setDrill(null);
        setDetailId(i.id);
      }}
    />
  );

  const HEALTH_VIEWS = [
    { key: "current" as const, label: "Current sprint" },
    { key: "burndown" as const, label: "Burndown" },
    { key: "across" as const, label: "Across time" },
  ];

  const TIME_SCOPES = [
    { key: "sprint" as const, label: "By sprint" },
    { key: "pi" as const, label: "By increment" },
  ];

  const TEAM_VIEWS = [
    { key: "combined" as const, label: "Combined" },
    { key: "byTeam" as const, label: "By team" },
  ];

  // By team replaces the three split widgets with the panels above the grid.
  const shownDefs = byTeam ? widgetDefs.filter((w) => !SPLIT_WIDGETS.has(w.key)) : widgetDefs;
  const effTeamName =
    eff.active && eff.teamId ? teams.find((t) => t.id === eff.teamId)?.name : undefined;
  const caption = !eff.active || eff.teamId === null
    ? "Item charts below show all teams."
    : effTeamName
      ? `Item charts below show ${effTeamName} only.`
      : "Item charts below show the team picked in the header only.";
  // Team layout: the panels that never follow the header's team say so.
  const wholeProject = eff.active ? "Whole project" : undefined;
  const allTeams = eff.active ? "All teams" : undefined;

  return (
    <>
      <div
        role="tablist"
        aria-label="Sprint health view"
        className="flex flex-wrap gap-0.5 border-b border-[var(--border)] px-4 py-2"
      >
        {HEALTH_VIEWS.map((v) => (
          <button
            key={v.key}
            role="tab"
            aria-selected={healthView === v.key}
            onClick={() => setHealthView(v.key)}
            className={cn(
              "rounded-[calc(var(--radius)-2px)] px-3 py-1.5 text-sm font-medium transition-colors",
              healthView === v.key
                ? "bg-[var(--primary)] text-[var(--primary-foreground,#fff)]"
                : "text-[var(--text-muted)] hover:text-[var(--text)]",
            )}
          >
            {v.label}
          </button>
        ))}
      </div>

      {/* Combined / By team (USMCPO-58 1c). A sibling of the tablist, which
          may hold only tabs. Not rendered at all when it does not apply, so
          switch-off projects get the same DOM as before. */}
      {canSplit && healthView === "current" ? (
        <div
          role="group"
          aria-label="Team view"
          className="flex flex-wrap items-center gap-0.5 border-b border-[var(--border)] px-4 py-2"
        >
          {TEAM_VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={teamView === v.key}
              onClick={() => setTeamView({ boardId, view: v.key })}
              className={cn(
                "rounded-[calc(var(--radius)-3px)] px-3 py-1 text-xs font-medium transition-colors",
                teamView === v.key
                  ? "bg-[var(--primary)] text-[var(--primary-foreground,#fff)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]",
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
      ) : eff.active && !boardLocked && healthView === "current" && teamView === "byTeam" && teamsQ.isError ? (
        <p role="status" className="border-b border-[var(--border)] px-4 py-2 text-xs text-[var(--text-muted)]">
          Team list could not be refreshed; showing Combined.
        </p>
      ) : null}

      {/* Says so when the grid below is this viewer's own arrangement, not the
          one everyone else sees — otherwise two people looking at "the same"
          board would be describing different screens. A sibling of the
          tablist, not a child: a tablist may hold only tabs. */}
      {usingPersonal && (
        <div
          data-testid="personal-layout-notice"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--primary-tint)] px-4 py-1.5 text-xs text-[var(--text)]"
        >
          <span>You are viewing your own layout of this dashboard. Others see the shared layout.</span>
          <button
            type="button"
            onClick={() => resetLayout.mutate()}
            disabled={resetLayout.isPending}
            className="ml-auto rounded-[calc(var(--radius)-2px)] px-2 py-0.5 font-medium text-[var(--primary)] underline-offset-2 hover:underline disabled:opacity-60"
          >
            Use the shared layout
          </button>
        </div>
      )}

      {/* Filters apply to EVERY view, including the ones that read intervals —
          the burndown charts filtered items, so "my team's burndown" is the same
          question asked once. */}
      {boardQuery.enabled ? (
        <BoardQueryBar orgId={orgId} q={boardQuery} />
      ) : (
        <FilterBar
          filters={barFilters}
          onFilterChange={teamStep.onBarChange}
          members={members}
          intervals={intervals}
          teams={teams}
          hideTeamControl={teamStep.hideTeamControl}
          orgId={orgId}
          boardColumns={columns.map((c) => ({ key: c.key, name: c.name }))}
        />
      )}

      {/* board-end-room on the last block of each loaded branch: the view is a
          fragment, so the project content box scrolls and the end room goes at
          the bottom of what it shows (Team layout only, globals.css). Not on
          the By team panels: a grid always follows them. */}
      {healthView !== "current" ? (
        <div className={cn("flex-1 overflow-auto p-4", endRoom)}>
          {healthView === "burndown" ? (
            <BurndownView intervals={intervals} items={filteredItems} columns={columns} />
          ) : (
            <div className="space-y-4">
              {/* The scope toggle. Rendered as a real tablist rather than a
                  select: it is two options a reader flips between constantly,
                  and burying that in a dropdown costs a click every time. */}
              <div
                role="tablist"
                aria-label="Time scope"
                className="inline-flex gap-0.5 rounded-[var(--radius)] border border-[var(--border)] p-0.5"
              >
                {TIME_SCOPES.map((s) => (
                  <button
                    key={s.key}
                    role="tab"
                    aria-selected={timeScope === s.key}
                    onClick={() => setTimeScope(s.key)}
                    className={cn(
                      "rounded-[calc(var(--radius)-3px)] px-3 py-1 text-xs font-medium transition-colors",
                      timeScope === s.key
                        ? "bg-[var(--primary)] text-[var(--primary-foreground,#fff)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text)]",
                    )}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {timeScope === "sprint" ? (
                <div className="space-y-4">
                  <div className="grid gap-4 lg:grid-cols-2">
                    <ThroughputPanel items={deliveryItems} intervals={intervals} />
                    <CycleTimePanel items={deliveryItems} />
                    <ScopeChangePanel
                      scope={allTeams}
                      items={preTeamDeliveryItems}
                      intervals={intervals}
                      changes={changesQ.data?.changes ?? []}
                      truncated={changesQ.data?.truncated}
                      loading={changesQ.isLoading}
                    />
                    <CarryoverPanel
                      scope={allTeams}
                      items={preTeamDeliveryItems}
                      intervals={intervals}
                      changes={changesQ.data?.changes ?? []}
                      loading={changesQ.isLoading}
                    />
                  </div>
                  <SprintTrendView intervals={intervals} scope={wholeProject} />
                </div>
              ) : (
                /* Increment scope deliberately does NOT re-render the sprint
                   panels against PIs. A Program Increment holds no work items of
                   its own, so a throughput bar for one reads zero and a cycle
                   time over one is empty — the panels would render, and lie. */
                <div className="space-y-4">
                  <PiRollupView intervals={intervals} scope={wholeProject} />
                  <PiObjectivesPanel
                    scope={wholeProject}
                    intervals={intervals}
                    objectives={objectivesQ.data ?? []}
                    loading={objectivesQ.isLoading}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      ) : notEstablished ? (
        /* The tab can't know its rows or its interval (USMCPO-64): no counts
           at all, never unnarrowed ones. The bar above stays, so the query
           can still be changed. */
        <LoadError
          title={notEstablished.title}
          description={loadErrorMessage(notEstablished.error)}
          onRetry={() => void notEstablished.retry()}
        />
      ) : bodyPending ? (
        <DashboardSkeleton />
      ) : (
      <>
      {/* What the tab shows (USMCPO-64). */}
      <p data-testid="tab-scope" className="px-4 pt-3 text-sm text-[var(--text-muted)]">
        {scopeLine(scope, intervalsStale)}
      </p>
      {/* By team (USMCPO-58 1c): the panels and the caption render once at
          every width, above both the mobile stack and the desktop grid. */}
      {splitWanted && split?.unknownTeam ? (
        <p role="status" className="px-4 pt-3 text-sm text-[var(--text-muted)]">
          Some items name a team this page has not loaded. Reload the page to see By team.
        </p>
      ) : null}
      {byTeam ? (
        <div className="p-3 md:p-4">
          <TeamPanels
            panels={panels}
            max={pass.max}
            onDrill={onDrill}
            active={scope.burndown}
            categories={columnCategoryMap}
            now={pass.now}
            skipTo={captionId}
          />
          <p id={captionId} tabIndex={-1} className="mt-4 text-xs text-[var(--text-muted)] [overflow-wrap:anywhere]">
            {caption}
          </p>
        </div>
      ) : null}
      {activeWidgets.length > 0 ? (
        /* A board someone laid out in the builder shows THAT, not the stock
           panels. Only the Current-sprint BODY is replaced: the view tablist
           above and the filter band stay, so Burndown and Across-time remain
           reachable and the saved widgets are filtered by the same control. */
        <WidgetGrid
          widgets={activeWidgets}
          data={widgetData}
          orgId={orgId}
          projectId={projectId}
          boardId={boardId}
          endRoom={!!endRoom}
        />
      ) : (
      <>
      {/* Mobile: vertical stack of widget cards. Drag/resize is mouse-only,
          so at <md we render a read-only stack via CSS — no hydration flash. */}
      <div className="md:hidden flex-1 overflow-auto p-3">
        <div className="space-y-3">
          {shownDefs.map((w) => (
            <div
              key={w.key}
              className="rounded-lg border bg-background p-4"
            >
              <h3 className="text-xs font-medium text-muted-foreground mb-3">
                {w.title}
              </h3>
              <div className={w.key === "metrics" ? "" : "h-56"}>{w.body}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Desktop: react-grid-layout. Hidden via CSS below md. */}
      <div className={cn("hidden md:block flex-1 overflow-auto p-4", endRoom)}>
        <FitWidth>
          {(width) => (
            <GridLayout
              // A remount per mode, so each starts from its own layout.
              key={byTeam ? "by-team" : "combined"}
              layout={byTeam ? BY_TEAM_LAYOUT_LG : DEFAULT_LAYOUTS.lg}
              gridConfig={{ cols: 12, rowHeight: 30, margin: [12, 12] as [number, number] }}
              width={width}
              compactor={verticalCompactor}
            >
              {shownDefs.map((w) => (
                <div
                  key={w.key}
                  className="rounded-lg border bg-background p-4 flex flex-col"
                >
                  <h3 className="text-xs font-medium text-muted-foreground mb-2">
                    {w.title}
                  </h3>
                  <div
                    className={
                      w.key === "metrics"
                        ? ""
                        : w.key === "activity"
                        ? "flex-1 min-h-0 overflow-hidden"
                        : "flex-1 min-h-0"
                    }
                  >
                    {w.body}
                  </div>
                </div>
              ))}
            </GridLayout>
          )}
        </FitWidth>
      </div>
      </>
      )}
      </>
      )}

      {/* Drill-down: the tickets behind a clicked metric / chart segment. */}
      <Dialog open={drill !== null} onOpenChange={(o) => !o && setDrill(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            {/* A By team title holds the team's name, which may be one long word. */}
            <DialogTitle className="[overflow-wrap:anywhere]">
              {drillTitle} · {drillRows.length} item{drillRows.length === 1 ? "" : "s"}
            </DialogTitle>
          </DialogHeader>
          <div
            className={cn(
              "max-h-96 divide-y overflow-y-auto rounded-md border",
              // Keeps a row reached by keyboard clear of the sticky heading.
              drillGrouped && "scroll-pt-8",
            )}
          >
            {drill && drillRows.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">No matching items.</p>
            ) : drillGrouped ? (
              groupSlipped(drillRows, slippageLookup).map((g) => (
                <section key={g.key ?? "other:"} className="divide-y">
                  <h3 className="sticky top-0 bg-muted px-3 py-1.5 text-xs font-medium">
                    {g.name} · {g.rows.length}
                  </h3>
                  {g.rows.map((i) => {
                    const category = slippageLookup.get(i.columnKey)?.category;
                    return drillRow(i, category ? categoryText(category) : i.columnKey);
                  })}
                </section>
              ))
            ) : (
              drillRows.map((i) => drillRow(i, categoryText(catOf(i))))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* The same editable ticket the Table, Calendar and RAID boards open. */}
      <BoardItemDetailSheet
        itemId={detailId}
        onOpenChange={(open) => !open && setDetailId(null)}
        orgId={orgId}
        projectId={projectId}
        boardId={boardId}
        intervals={intervals}
      />
    </>
  );
}

/** One ticket in a drill-down list. */
function DrillRow({
  item,
  projectKey,
  status,
  onOpen,
}: {
  item: WorkItem;
  projectKey: string;
  status: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50"
      onClick={onOpen}
    >
      <span className="shrink-0 font-mono text-xs text-muted-foreground">
        {projectKey}-{item.ticketNumber}
      </span>
      <span className="flex-1 truncate">{item.title}</span>
      <span title={status} className="max-w-32 shrink-0 truncate text-xs text-muted-foreground">
        {status}
      </span>
    </button>
  );
}

/** `IN_PROGRESS` → `in progress`. */
function categoryText(category: string): string {
  return category.replace("_", " ").toLowerCase();
}

function DashboardSkeleton() {
  return (
    <div className="flex-1 p-4 space-y-3">
      <Skeleton className="h-24 w-full rounded-lg" />
      <div className="grid grid-cols-3 gap-3">
        <Skeleton className="h-52 rounded-lg" />
        <Skeleton className="h-52 rounded-lg" />
        <Skeleton className="h-52 rounded-lg" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Skeleton className="h-52 rounded-lg" />
        <Skeleton className="h-52 rounded-lg" />
      </div>
    </div>
  );
}
