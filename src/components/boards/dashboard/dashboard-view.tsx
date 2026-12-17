"use client";

import { useBoardQuery } from "@/components/boards/shared/use-board-query";
import { BoardQueryBar } from "@/components/boards/shared/board-query-bar";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useTeamStep, passesTeamStep } from "@/components/boards/shared/team-step";
import { LoadError } from "@/components/ui/load-error";
import { loadErrorMessage } from "@/lib/query/load-state";
import { useLoadState } from "@/hooks/use-load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import { GridLayout, verticalCompactor } from "react-grid-layout";
import { jsonFetch } from "@/lib/query/json-fetcher";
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
import { assigneeLabel, workloadBuckets } from "./workload";
import { WidgetGrid } from "./widget-grid";
import { FitWidth } from "./fit-width";
import { TeamPanels } from "./team-panels";
import { sharedMax, splitByTeam, teamPanels } from "./team-split";
import { defaultCeremonyInterval } from "@/lib/intervals/ceremony-intervals";
import {
  activeBurndown,
  categoryMapOf,
  dashboardMetrics,
  deriveBoardWidgetData,
  groupSlipped,
  memberNamesOf,
  prioritySeries,
  slippageStatuses,
  slippedItems,
  statusSeries,
  type OverviewRows,
} from "./dashboard-derive";
import {
  readBuilderWidgets,
  widgetMetricLabel,
  EMPTY_WIDGET_DATA,
  type BoardWidgetData,
} from "@/lib/boards/widget-data";
import type { WorkItem, Board, BoardColumn, OrgMember, Interval } from "@/types/models";
import type { PersonalLayoutResponse } from "@/lib/boards/personal-layout";

import "react-grid-layout/css/styles.css";
import { intervalChildrenById } from "@/lib/intervals/interval-tree";

const SLIPPAGE_LABEL = widgetMetricLabel("overdue");

/** Stable while loading, so memos keyed on the list do not re-run every render. */
const NO_STATUSES: StatusColumn[] = [];

/**
 * The list a clicked card or chart opens. Most hold the rows as they were at
 * the click; slippage holds none and reads the board's live ones, so the list
 * and the card it was opened from always show the same number.
 */
type Drill =
  | { kind: "rows"; title: string; rows: WorkItem[] }
  | { kind: "slippage" }
  // By team (USMCPO-58 1c): which panel and which count, never rows, so the
  // open list always shows the panel's current rows.
  | { kind: "split"; key: string; list: keyof OverviewRows };

/** A split drill's title per count: the same words as Combined's drills. */
const SPLIT_LIST_LABEL: Record<keyof OverviewRows, string> = {
  all: "All items",
  completed: "Completed",
  inProgress: "In Progress",
  overdue: SLIPPAGE_LABEL,
};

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
const SPLIT_WIDGETS = new Set(["metrics", "workload", "burndown"]);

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
  const intervals: Interval[] = useMemo(() => intervalsQ.data ?? [], [intervalsQ.data]);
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

  // One instant for the whole pass, so a due-date filter cannot classify two
  // items differently because the clock ticked between them.
  // With the query language on, the bar and the board's scope are one CQL query (boards/shared/use-board-query).
  const boardQuery = useBoardQuery({ orgId, projectId, config: board?.config, rows: items as unknown as Record<string, unknown>[] });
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
  const preTeamItems = useMemo(() => {
    const now = new Date();
    return items.filter((i) =>
      boardQuery.enabled
        ? boardQuery.keep(i)
        : matchesFilters(i, barFilters, [], teamsByUserId, now, { intervalChildren }),
    );
  }, [items, barFilters, boardQuery, intervalChildren, teamsByUserId]);
  // What every widget, saved widget and drill-down reads.
  const filteredItems = useMemo(
    () => (eff.active ? preTeamItems.filter((i) => passesTeamStep(eff, i, teamsByUserId)) : preTeamItems),
    [preTeamItems, eff, teamsByUserId],
  );

  // Every number below comes from `dashboard-derive.ts`, which the saved
  // widgets' bag is built from too — one derivation, so a stock panel and a
  // widget showing the same thing cannot disagree.
  const columnCategoryMap = useMemo(() => categoryMapOf(columns), [columns]);

  const memberMap = useMemo(() => memberNamesOf(members), [members]);

  const metrics = useMemo(
    () => dashboardMetrics(filteredItems, columnCategoryMap, slippageLookup, new Date()),
    [filteredItems, columnCategoryMap, slippageLookup],
  );

  // The card shows this array's length and its list shows these rows, so the
  // two cannot disagree.
  const slipped = useMemo(
    () => slippedItems(filteredItems, slippageLookup, new Date()),
    [filteredItems, slippageLookup],
  );

  const statusData = useMemo(
    () => statusSeries(filteredItems, columnCategoryMap),
    [filteredItems, columnCategoryMap],
  );

  const priorityData = useMemo(() => prioritySeries(filteredItems), [filteredItems]);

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
  // An open drill-down captured its rows from the old team's list, so a change
  // of the effective team closes it (rows and slippage). A By team drill reads
  // its rows from the panels, which ignore the header, so it stays (1c).
  const effTeamKey = eff.active ? (eff.teamId ?? "__all__") : "__off__";
  const lastEffTeamKey = useRef(effTeamKey);
  useEffect(() => {
    if (lastEffTeamKey.current === effTeamKey) return;
    lastEffTeamKey.current = effTeamKey;
    setDrill((d) => (d?.kind === "split" ? d : null));
  }, [effTeamKey]);
  const openDrill = (title: string, filter: (i: WorkItem) => boolean) =>
    setDrill({ kind: "rows", title, rows: filteredItems.filter(filter) });
  const catOf = (i: WorkItem) => columnCategoryMap.get(i.columnKey) ?? "TODO";

  // Workload data (shares `assigneeLabel` with the drill-down below so the bar
  // a user clicks and the tickets it lists always describe the same bucket).
  const workloadData = useMemo(
    () => workloadBuckets(filteredItems, memberMap),
    [filteredItems, memberMap],
  );

  // Burndown for the active interval, via the SHARED computation
  // (lib/intervals/burndown.ts — points vs counts, weekends, day boundaries and
  // reopened items are all handled there, once).
  const burndownData = useMemo(
    () => activeBurndown(filteredItems, intervals, columnCategoryMap, new Date()),
    [filteredItems, intervals, columnCategoryMap],
  );

  // One adaptation of the filtered set, shared by all three delivery panels, so
  // "done" and "type" cannot come to mean different things on the same screen.
  const deliveryItems = useMemo(
    () => toDeliveryItems(filteredItems, columns),
    [filteredItems, columns],
  );
  // Scope change and carry-over read the list before the team step (parent
  // plan: "a second deliveryItems before the team step"); 1c labels them.
  const preTeamDeliveryItems = useMemo(
    () => (eff.active ? toDeliveryItems(preTeamItems, columns) : deliveryItems),
    [eff.active, preTeamItems, columns, deliveryItems],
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
    if (activeWidgets.length === 0) return EMPTY_WIDGET_DATA;
    return deriveBoardWidgetData({
      items: filteredItems,
      columns,
      statuses,
      members,
      intervals,
      projectKey,
      now: new Date(),
    });
  }, [activeWidgets, filteredItems, columns, statuses, members, intervals, projectKey]);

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
  // Picked once per pass: the interval Combined's burn-down uses.
  const activeInterval = useMemo(() => defaultCeremonyInterval(intervals), [intervals]);
  // The list before the team step: the split ignores the header's team.
  const split = useMemo(
    () => (splitWanted ? splitByTeam(preTeamItems, teams, teamsByUserId) : null),
    [splitWanted, preTeamItems, teams, teamsByUserId],
  );
  const pass = useMemo(() => {
    const now = new Date();
    const panels =
      split && !split.unknownTeam
        ? teamPanels(split.buckets, {
            categories: columnCategoryMap,
            lookup: slippageLookup,
            active: activeInterval,
            memberMap,
            now,
          })
        : [];
    return { now, panels };
  }, [split, columnCategoryMap, slippageLookup, activeInterval, memberMap]);
  const panels = pass.panels;
  const byTeam = splitWanted && split !== null && !split.unknownTeam;
  const onDrill = useCallback(
    (key: string, list: keyof OverviewRows) => setDrill({ kind: "split", key, list }),
    [],
  );
  // A split drill never outlives its panel: gone when the split is (a board
  // change resets the view first), when its bucket is, or on a fatal error.
  const splitBucket =
    drill?.kind === "split" ? panels.find((p) => p.key === drill.key) : undefined;
  if (drill?.kind === "split" && (!byTeam || !splitBucket || load.fatal)) setDrill(null);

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
            onClick={() => openDrill("All items", () => true)}
          />
          <MetricCard
            label="Completed"
            value={metrics.completed}
            // `text-green-500` is 2.28:1 on white, which fails even the
            // relaxed 3:1 that large bold text is allowed. The red and blue
            // values beside it clear 3:1 at this size and are left alone.
            color="text-[var(--status-done-text)]"
            onClick={() => openDrill("Completed", (i) => catOf(i) === "DONE")}
          />
          <MetricCard
            label="In Progress"
            value={metrics.inProgress}
            color="text-blue-500"
            onClick={() => openDrill("In Progress", (i) => catOf(i) === "IN_PROGRESS")}
          />
          <MetricCard
            label={SLIPPAGE_LABEL}
            value={slipped.length}
            color="text-red-500"
            trend={slipped.length > 0 ? "down" : "flat"}
            trendValue={slipped.length > 0 ? "Action needed" : "On track"}
            onClick={() => setDrill({ kind: "slippage" })}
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
          onSliceClick={(name) =>
            openDrill(name, (i) => catOf(i).replace("_", " ") === name)
          }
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
            openDrill(`${name} priority`, (i) => i.priority === name.toUpperCase())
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
          onSliceClick={(name) =>
            openDrill(name, (i) => assigneeLabel(i, memberMap) === name)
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
      body: <ActivityFeed items={filteredItems} projectKey={projectKey} />,
    },
    {
      key: "impediments",
      title: "Blocked Work",
      body: (
        <ImpedimentsPanel
          items={deliveryItems}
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
      body: <WorkTypeMixPanel items={deliveryItems} bare />,
    },
  ];

  const drillRows =
    drill?.kind === "slippage"
      ? slipped
      : drill?.kind === "split"
        ? (splitBucket?.rows[drill.list] ?? [])
        : (drill?.rows ?? []);
  const drillTitle =
    drill?.kind === "slippage"
      ? SLIPPAGE_LABEL
      : drill?.kind === "split"
        ? `${splitBucket?.name ?? ""}: ${SPLIT_LIST_LABEL[drill.list]}`
        : drill?.title;
  // Combined's slippage list and a panel's Schedule Slippage list are grouped
  // by status, the same way.
  const drillGrouped =
    drill?.kind === "slippage" || (drill?.kind === "split" && drill.list === "overdue");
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

      {healthView !== "current" ? (
        <div className="flex-1 overflow-auto p-4">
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
      ) : (
      <>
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
            max={sharedMax(panels)}
            onDrill={onDrill}
            active={activeInterval}
            categories={columnCategoryMap}
            now={pass.now}
            skipTo={captionId}
          />
          <p id={captionId} tabIndex={-1} className="mt-4 text-xs text-[var(--text-muted)]">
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
      <div className="hidden md:block flex-1 overflow-auto p-4">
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
            <DialogTitle>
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
