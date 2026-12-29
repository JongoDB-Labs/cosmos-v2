"use client";

import {
  Suspense,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import {
  DndContext,
  DragEndEvent,
  DragOverEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { KanbanColumn } from "./kanban-column";
import {
  NewWorkItemButton,
  type NewWorkItemHandle,
} from "@/components/boards/shared/new-work-item-button";
import { BoardToolbar, BoardToolbarActions } from "@/components/boards/shared/board-toolbar";
import { BoardCreateMenu } from "@/components/boards/shared/board-create-menu";
import { columnCollision } from "@/components/boards/shared/column-collision";
import { KanbanCard } from "./kanban-card";
import {
  FilterBar,
  SwimlaneSelect,
  STANDUP_SWIMLANE_NOTE,
  parseFilters,
  serializeFilters,
  withFilterParams,
  bareTypeKey,
  customFieldHasValue,
  type BoardFilters,
} from "@/components/boards/shared/filter-bar";
import { useTeamStep, passesTeamStep, newItemTeamId } from "@/components/boards/shared/team-step";
import { useTeamLayout } from "@/components/projects/team-layout-context";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { useProjectStatuses } from "@/hooks/use-project-statuses";
import { CardDetailSheet } from "@/components/work-items/card-detail-sheet";
import { syncOpenDetail } from "@/lib/work-items/detail-sync";
import { boardBaseline, matchesFilters } from "@/lib/work-items/board-filters";
import { boardScope, inBoardScope } from "@/lib/boards/saved-filter";
import { BoardScopeNotice } from "@/components/boards/shared/board-scope-notice";
import { BoardQueryBar } from "@/components/boards/shared/board-query-bar";
import { useBoardQuery } from "@/components/boards/shared/use-board-query";
import { presentLabels } from "@/lib/work-items/label-filter";
import {
  blockedItemIds,
  milestoneItemIds,
  presentStoryPoints,
} from "@/lib/work-items/relation-filters";
import { hasAnyEstimate } from "@/lib/work-items/estimate-filter";
import { itemMatchesTeam, teamsByUser, teamLaneFor, type TeamLike } from "@/lib/teams/item-teams";
import { classifyStatus } from "@/lib/pm/portfolio-counts";
import { selectRange } from "@/lib/boards/multi-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CheckSquare, Loader2, X } from "lucide-react";
import { usePermissions, Permission } from "@/components/providers/permissions-provider";
import { useWorkItemRealtime } from "@/hooks/use-work-item-realtime";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrgQueryKey, useOrgSlug } from "@/lib/query/keys";
import { jsonFetch, fetchErrorOf } from "@/lib/query/json-fetcher";
import { notifyError } from "@/lib/errors/notify";
import { isLeavingPage } from "@/lib/nav/pending-navigation";
import { sendItemChange, TransitionBackedOut, useTransitionPrompt } from "@/components/work-items/use-transition-prompt";
import { useWorkflowMoves } from "@/hooks/use-workflow-moves";
import { announceBulkChange, sendBulkChange } from "@/components/work-items/bulk-change";
import { toast } from "sonner";
import { LoadError } from "@/components/ui/load-error";
import {
  FRESH_READ,
  classifyLoad,
  loadErrorMessage,
  recordFetch,
  type ReadMemory,
} from "@/lib/query/load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import {
  MoveDatesDialog,
  type MoveDatesPrompt,
} from "@/components/boards/shared/move-dates-dialog";
import { blockingChildren, describeBlockers } from "@/lib/boards/parent-done-guard";
import type {
  Board,
  BoardColumn,
  WorkItem,
  OrgMember,
  Interval,
} from "@/types/models";
import { intervalChildrenById } from "@/lib/intervals/interval-tree";
import { useCqlSchema } from "@/components/work-items/cql/use-cql";
import { useStandupSummary, type StandupStatusKind } from "@/components/boards/scrum/use-standup-summary";
import { StandupLiveRefresh } from "@/components/boards/scrum/standup-live-refresh";
import { personRowCounts } from "@/lib/boards/standup";

/** What K tells the Sprint board's status line (USMCPO-58 1d). */
export interface StandupStatus {
  kind: StandupStatusKind;
  /** Stable: a retry through the summary's scheduler. */
  retry?: () => void;
}

/**
 * The shown sprint's story points, for Team layout's sprint strip (USMCPO-109
 * B3). Always the board's CURRENT scope: `intervalId` null = no sprint (All
 * items), `teamId` null = All teams. Same rule as the Portfolio card: the
 * whole sprint (search and filters do not narrow it), a picked team narrows it,
 * cancelled items are out of both numbers, and every project status counts,
 * archived ones included. `notReady` until this board's own items, the
 * project's statuses and (with a team) the roster have loaded.
 */
export type PointsReport =
  | {
      boardId: string;
      intervalId: string | null;
      teamId: string | null;
      done: number;
      total: number;
      /** At least one kept item has an estimate (0 is an estimate). */
      estimated: boolean;
      notReady?: undefined;
    }
  | { boardId: string; intervalId: string | null; teamId: string | null; notReady: true };

interface KanbanBoardProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
  /**
   * Default interval/sprint to scope the board to when the URL carries no explicit
   * interval filter. The Sprint board passes the active sprint here so a SCRUM board
   * opens already focused on the current sprint (the user can still clear it via
   * the filter bar).
   */
  initialIntervalId?: string;
  /**
   * Notifies the host whenever the board's sprint scope changes — including when
   * the change came from the board's own filter bar rather than the host. The
   * Sprint board's pill row uses this to stay in step with what the board is
   * actually showing, instead of highlighting a sprint the board has moved off.
   */
  onIntervalChange?: (intervalId: string | null) => void;
  /**
   * Team layout (USMCPO-109 B3): reports the shown sprint's points on every
   * scope change (see PointsReport). Passing it also starts the one extra
   * read it needs, the project's statuses with archived ones; without it the
   * board does no new work.
   */
  onPointsChange?: (r: PointsReport) => void;
  /**
   * Whether to offer the Milestone filter. A milestone spans months and cuts
   * across sprints, so on a board already scoped to ONE sprint it filters a set
   * that is nearly always all-or-nothing — noise in a row of controls that
   * should earn their space. Cross-sprint boards keep it.
   */
  showMilestoneFilter?: boolean;
  /**
   * Stand-up (USMCPO-58 1d). `undefined`: not available, today's board.
   * `false`: available, off. `true`: lanes by primary assignee, markers on the
   * cards, counts on the person rows. Only the Sprint board passes it.
   */
  standupMode?: boolean;
  /** Stand-up's state for the Sprint board's status line; called when the kind changes. */
  onStandupStatus?: (s: StandupStatus) => void;
  /**
   * The Sprint board's Manage sheet saved something (USMCPO-116). Each new
   * value re-reads the items and the sprint list together, silently and past
   * the cache. The value at mount does nothing.
   */
  refreshSignal?: number;
}

/** Stable empty list, so the memos that read `intervals` keep their identity. */
const NO_INTERVALS: Interval[] = [];

// Separator for composite swimlane droppable ids: `${laneId}::${columnKey}`.
// In flat mode the droppable id is just the column key (no separator), so
// `resolveColumnKey` is a no-op there.
const LANE_SEP = "::";

/**
 * Strip a swimlane prefix off a droppable id to recover the column key. A card
 * (`over` is another item) has an `item.id` (UUID, no separator) so it's
 * returned untouched and the caller resolves the column from the item instead.
 */
function resolveColumnKey(id: string): string {
  const idx = id.indexOf(LANE_SEP);
  return idx === -1 ? id : id.slice(idx + LANE_SEP.length);
}

function titleCase(s: string): string {
  return s ? s.charAt(0) + s.slice(1).toLowerCase() : s;
}

/**
 * Exported board. `KanbanBoardInner` reads `useSearchParams()` (to make the
 * active filters shareable/reload-stable), which under Cache Components must be
 * client-rendered beneath a <Suspense> boundary — so we wrap it here rather
 * than relying on the (single, fully-client) parent renderer to provide one.
 */
export function KanbanBoard(props: KanbanBoardProps) {
  return (
    <Suspense fallback={<KanbanBoardSkeleton />}>
      <KanbanBoardInner {...props} />
    </Suspense>
  );
}

function KanbanBoardInner({
  orgId,
  projectId,
  projectKey,
  boardId,
  initialIntervalId,
  onIntervalChange,
  onPointsChange,
  showMilestoneFilter = true,
  standupMode,
  onStandupStatus,
  refreshSignal,
}: KanbanBoardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [board, setBoard] = useState<Board | null>(null);
  const [columns, setColumns] = useState<BoardColumn[]>([]);
  const [items, setItems] = useState<WorkItem[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  // Teams in this project, with their members — a team's work is derived from
  // who it is assigned to, so the roster is what makes the lane/filter possible.
  const [teams, setTeams] = useState<TeamLike[]>([]);
  // Which board's items last loaded successfully (null after a failed read),
  // and whose teams last loaded successfully (kept when a later refresh
  // fails). The Sprint board's points report waits for both when a team is
  // picked (USMCPO-109 B3).
  const [itemsLoadedFor, setItemsLoadedFor] = useState<string | null>(null);
  const [teamsLoadedFor, setTeamsLoadedFor] = useState<string | null>(null);
  // Board identity whose last roster read failed. Only matters while no roster
  // is loaded for it: the team-step gate checks `teamsLoadedFor` first.
  const [teamsFailedFor, setTeamsFailedFor] = useState<string | null>(null);
  // Points (USMCPO-109 B3). `pointsReadyFor`: the identity whose critical read
  // (board + items) was last accepted. Unlike `itemsLoadedFor` a recoverable
  // failed refresh leaves it alone (the cards stay up, so the points do too);
  // a fatal failure and a board switch clear it. `pointStatuses`: every project
  // status, archived ones included (the Portfolio card's rule), for this identity.
  const [pointsReadyFor, setPointsReadyFor] = useState<string | null>(null);
  const [pointStatuses, setPointStatuses] = useState<{ key: string; category: string }[]>([]);
  const [pointStatusesFor, setPointStatusesFor] = useState<string | null>(null);
  const [links, setLinks] = useState<{ sourceItemId: string; targetItemId: string; type: string }[]>([]);
  const [milestones, setMilestones] = useState<{ id: string; title: string; links?: { workItemId: string }[] | null }[]>([]);
  // Whether the interval list has been asked for and answered (or failed).
  // Until then a selected interval's kind is unknown, and a PI is scoped
  // differently from a sprint (see the board query below).
  const [intervalsSettled, setIntervalsSettled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  // A background refresh failed while this board was loaded: keep showing it,
  // with a notice. Tagged with the board it belongs to, so a board switch
  // never inherits it (lib/query/load-state.ts).
  const [refreshFailedFor, setRefreshFailedFor] = useState<string | null>(null);
  // Initialize filter state FROM the URL so a shared/reloaded link restores the
  // filtered + swim-laned view. Computed once on mount (searchParams is stable
  // for the initializer); subsequent URL writes flow the other direction.
  const [filters, setFilters] = useState<BoardFilters>(() => {
    const parsed = parseFilters(searchParams);
    // Seed the sprint scope from the caller (Sprint board) only when the URL
    // doesn't already pin an interval — so a shared/filtered link still wins.
    if (initialIntervalId && !parsed.intervalId) {
      return { ...parsed, intervalId: initialIntervalId };
    }
    return parsed;
  });
  // Re-scope when the host picks a DIFFERENT sprint (the Sprint board's pill
  // row). The initializer above runs only on mount, so without this a pill
  // click would move the highlight and leave the board on the old sprint.
  // Tracking the last value we honoured — rather than comparing against
  // `filters.intervalId` — keeps a filter-bar change from being stomped back:
  // the prop hasn't changed, so there is nothing to re-apply.
  const seededIntervalRef = useRef(initialIntervalId);
  useEffect(() => {
    if (initialIntervalId === seededIntervalRef.current) return;
    seededIntervalRef.current = initialIntervalId;
    setFilters((prev) => ({ ...prev, intervalId: initialIntervalId ?? null }));
  }, [initialIntervalId]);

  // What this board looks like with NO filter on it — which is what "Clear" has
  // to restore. On a Sprint board that is the sprint, not every item in the
  // project: clearing to the empty filter dropped the sprint scope too and left
  // the user on a wider board than the one they filtered.
  const baseFilters = useMemo(
    () => boardBaseline(initialIntervalId),
    [initialIntervalId],
  );

  // Report the board's real scope back up, so the host's own sprint affordance
  // follows a filter-bar change too and the two can't disagree.
  useEffect(() => {
    onIntervalChange?.(filters.intervalId ?? null);
  }, [filters.intervalId, onIntervalChange]);
  // Snapshot of items at drag START (before handleDragOver mutates them for the
  // live preview), so a rejected move can be truly reverted.
  const beforeDragItemsRef = useRef<WorkItem[]>([]);
  const [activeItem, setActiveItem] = useState<WorkItem | null>(null);
  const [detailItem, setDetailItem] = useState<WorkItem | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  // Bulk-select mode: toggling it disables drag (cards drop their drag listeners)
  // and turns cards into checkbox toggles, so selection never fights dnd-kit.
  const { can } = usePermissions();
  const newIssueRef = useRef<NewWorkItemHandle>(null);
  const canBulkEdit = can(Permission.ITEM_BULK_EDIT);
  const canBulkDelete = can(Permission.ITEM_DELETE);
  const [selectMode, setSelectMode] = useState(false);
  // Set when a move causes the SERVER to stamp an actual start/end, so the user
  // can correct it. Detected from the PUT response rather than re-deriving the
  // rule client-side — the server owns which columns mean started/finished.
  const [datePrompt, setDatePrompt] = useState<MoveDatesPrompt | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkPending, setBulkPending] = useState(false);
  // Selection anchor for shift-click range selection: the last card the user
  // toggled with a plain / cmd-click. A shift-click selects the contiguous
  // range from here to the clicked card. A ref (not state) — it never needs to
  // re-render, it just seeds the next range calc.
  const anchorIdRef = useRef<string | null>(null);

  const basePath = `/api/v1/orgs/${orgId}/projects/${projectId}`;
  // Custom-field defs for this project — drives the FilterBar's per-field
  // controls and the client-side custom-field predicate below.
  const { fields: projectCustomFields } = useCustomFields(orgId, projectId);
  // A column whose status was archived stays on the board (its items are still
  // there) and is marked; nothing about saving the board brings it back.
  const liveStatuses = useProjectStatuses(orgId, projectId);
  const liveStatusKeys = useMemo(
    () => (liveStatuses.length > 0 ? new Set(liveStatuses.map((s) => s.key)) : null),
    [liveStatuses],
  );
  // A move the workflow wants details for (a resolution, a required field).
  const { ask: askTransition, dialog: transitionDialog } = useTransitionPrompt(projectCustomFields);
  // Where the dragged card's workflow lets it go, to dim the other columns.
  const allowedFrom = useWorkflowMoves(orgId, projectId);

  // Board data is cached in React Query (keyed per org/project) so switching
  // between a project's boards reuses it instead of refetching everything each
  // time. Local `items` state stays the source of truth for optimistic drag/edit;
  // `applyItems` mirrors every change into the cache so the two never diverge.
  // NB: build the query keys with useMemo (NOT useOrgQueryKey, which returns a
  // fresh array every render). fetchData depends on these keys, and its mount
  // effect re-runs whenever fetchData's identity changes — an unstable key array
  // there causes an infinite refetch loop that thrashes the board.
  const qc = useQueryClient();
  const orgSlug = useOrgSlug();
  const itemsKey = useMemo(() => ["org", orgSlug, "work-items", projectId], [orgSlug, projectId]);
  const membersKey = useMemo(() => ["org", orgSlug, "members"], [orgSlug]);
  const linksKey = useMemo(() => ["org", orgSlug, "item-links", projectId], [orgSlug, projectId]);
  const milestonesKey = useMemo(() => ["org", orgSlug, "milestones", projectId], [orgSlug, projectId]);
  const teamsKey = useMemo(
    () => ["org", orgSlug, "project-teams", projectId],
    [orgSlug, projectId],
  );
  const intervalsKey = useMemo(() => ["org", orgSlug, "intervals", projectId], [orgSlug, projectId]);
  // The sprint list is the shared cache entry, the same one the Sprint board's
  // strip reads (USMCPO-116), so a read of it by either one updates both.
  // `enabled: false`: this only subscribes. In this component, fetchData
  // below does the fetching, with its own timing and staleTime; on a Sprint
  // board the strip's own query (sprint-board.tsx) reads the same key too.
  const intervalsQ = useQuery({
    queryKey: useOrgQueryKey("intervals", projectId),
    queryFn: () => jsonFetch<Interval[]>(`${basePath}/intervals`),
    enabled: false,
  });
  const intervals = intervalsQ.data ?? NO_INTERVALS;
  // The Dashboard's key for the same read, so the two share one cache entry.
  const pointStatusesKey = useMemo(() => ["org", orgSlug, "statuses", projectId, "archived"], [orgSlug, projectId]);
  // A stable boolean, never the callback: a new callback each render must not re-run fetchData.
  const wantPoints = !!onPointsChange;
  const boardKey = useMemo(() => ["org", orgSlug, "board", boardId], [orgSlug, boardId]);

  const applyItems = useCallback(
    (updater: WorkItem[] | ((prev: WorkItem[]) => WorkItem[])) => {
      setItems((prev) => (typeof updater === "function" ? updater(prev) : updater));
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
        typeof updater === "function" ? updater(prev ?? []) : updater,
      );
    },
    [qc, itemsKey],
  );

  const toggleSelect = useCallback((id: string) => {
    // A plain toggle re-anchors: the next shift-click ranges from this card.
    anchorIdRef.current = id;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    anchorIdRef.current = null;
  }, []);

  // Ctrl/Cmd-click a card (outside select mode) → enter select mode with it
  // selected (FR: "hold ctrl/cmd to select multiple cards").
  const ctrlSelect = useCallback((id: string) => {
    anchorIdRef.current = id;
    setSelectMode(true);
    setSelectedIds((prev) => new Set(prev).add(id));
  }, []);

  // Shift-click a card → select the contiguous range between the anchor (last
  // plainly-clicked card) and this one, in on-screen order. Takes priority over
  // opening the detail sheet, so it works whether or not select mode is already
  // on and never pops the (modal) sheet mid-selection. `ordered` is the visible
  // card ids in display order, passed from the render body so it's never stale.
  const rangeSelect = useCallback((id: string, ordered: readonly string[]) => {
    setSelectMode(true);
    setSelectedIds((prev) => selectRange(ordered, anchorIdRef.current, id, prev));
    // Seed an anchor on the first-ever shift-click; keep it fixed afterwards so
    // repeated shift-clicks extend from the same origin (file-manager behavior).
    if (anchorIdRef.current == null) anchorIdRef.current = id;
  }, []);

  // Clicking empty board background clears the current multi-selection. Guarded
  // by the caller to fire only on genuine background clicks (not card clicks).
  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    anchorIdRef.current = null;
  }, []);

  // Monotonic request id: a realtime refetch may race the initial load (or
  // another refetch), so only the newest response is allowed to write state.
  const reqSeq = useRef(0);

  // Which board this component is showing. The App Router usually remounts on
  // a different [boardId], but nothing forces it, so a fetch that started for
  // another board must not land here, and "loaded" / access memory reset.
  const identity = `${orgId}/${projectId}/${boardId}`;
  // A board switch clears the points gate during render (not in the identity
  // effect below: the repo's set-state-in-effect rule), so A → B → A is not
  // ready until A's own read is accepted again.
  const [pointsIdentity, setPointsIdentity] = useState(identity);
  if (pointsIdentity !== identity) {
    setPointsIdentity(identity);
    setPointsReadyFor(null);
  }
  const identityRef = useRef(identity);
  // The identity whose board + items are in state (null until the first success).
  const loadedForRef = useRef<string | null>(null);
  const boardReadRef = useRef<ReadMemory>(FRESH_READ);
  const itemsReadRef = useRef<ReadMemory>(FRESH_READ);
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    identityRef.current = identity;
    loadedForRef.current = null;
    boardReadRef.current = FRESH_READ;
    itemsReadRef.current = FRESH_READ;
    return () => {
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      refetchTimer.current = null;
    };
  }, [identity]);

  // Fetch board, items, members, sprints. `silent` skips the loading skeleton
  // so a live-update refetch doesn't flash the board away under the user.
  const fetchData = useCallback(
    async (opts?: { silent?: boolean; fresh?: boolean; afterItemWrite?: boolean }) => {
      const seq = ++reqSeq.current;
      const forIdentity = `${orgId}/${projectId}/${boardId}`;
      // A silent refresh leaves the current screen (board or LoadError) up
      // until it has an answer.
      if (!opts?.silent) {
        setLoading(true);
        setError(null);
      }
      // Serve from cache on a plain board switch (staleTime), but force a live
      // read when a realtime event or our own bulk op needs server truth.
      const staleTime = opts?.fresh ? 0 : 30_000;
      try {
        // `afterItemWrite`: we just wrote an item, so the list must come from a
        // read that STARTED after the write. fetchQuery joins an in-flight
        // request, which may have captured the old list — cancel it first.
        if (opts?.afterItemWrite) {
          await qc.cancelQueries({ queryKey: itemsKey, exact: true });
        }
        // Two of these seven gate the first paint: the board (for its columns)
        // and the items (for the cards). The other five feed the filter bar and
        // card decorations, and three of them were already best-effort
        // `.catch(() => null)` — yet every one of them used to be inside the
        // same `Promise.all`, with `loading` cleared in the `finally`, so the
        // skeleton stayed up until the SLOWEST of seven requests came back.
        //
        // All seven still START together, so nothing loses parallelism. The
        // change is only what we WAIT for before painting. See
        // kanban-board.first-paint.test.tsx.
        // allSettled, not all: a 403 on one read must not hide behind a 500 on the other.
        const criticalP = Promise.allSettled([
          qc.fetchQuery({
            queryKey: boardKey,
            queryFn: () => jsonFetch<Board>(`${basePath}/boards/${boardId}`),
            staleTime,
          }),
          qc.fetchQuery({
            queryKey: itemsKey,
            queryFn: () => jsonFetch<WorkItem[]>(`${basePath}/work-items`),
            staleTime,
          }),
        ]);
        const auxP = Promise.all([
          // Members/intervals are non-critical — tolerate a failure (keep prior state).
          qc
            .fetchQuery({
              queryKey: membersKey,
              queryFn: () => jsonFetch<OrgMember[]>(`/api/v1/orgs/${orgId}/members`),
              staleTime,
            })
            .catch(() => null),
          qc
            .fetchQuery({
              queryKey: linksKey,
              queryFn: () =>
                jsonFetch<{ sourceItemId: string; targetItemId: string; type: string }[]>(
                  `${basePath}/work-item-links`,
                ),
              staleTime,
            })
            .catch(() => null),
          // Skipped entirely when the filter is hidden — a request whose only
          // consumer is a control that will not render.
          showMilestoneFilter
            ? qc
                .fetchQuery({
                  queryKey: milestonesKey,
                  queryFn: () =>
                    jsonFetch<{ id: string; title: string; links?: { workItemId: string }[] }[]>(
                      `${basePath}/milestones`,
                    ),
                  staleTime,
                })
                .catch(() => null)
            : Promise.resolve(null),
          qc
            .fetchQuery({
              queryKey: teamsKey,
              queryFn: () =>
                jsonFetch<{ id: string; name: string; members: { userId: string }[] }[]>(
                  `${basePath}/teams`,
                ),
              staleTime,
            })
            .catch(() => null),
          qc
            .fetchQuery({
              queryKey: intervalsKey,
              queryFn: () => jsonFetch<Interval[]>(`${basePath}/intervals`),
              staleTime,
            })
            .catch(() => null),
        ]);

        // Lands whenever it lands. Every member of auxP swallows its own
        // failure, so this never rejects; the seq guard drops it if a newer
        // fetch has started.
        void auxP.then(([membersData, linksData, milestonesData, teamsData]) => {
          if (seq !== reqSeq.current) return;
          if (membersData) setMembers(membersData);
          if (linksData) setLinks(linksData);
          if (milestonesData) setMilestones(milestonesData);
          // A failed refresh keeps the last roster for this board; a failed
          // first read leaves it unloaded and marks it failed.
          if (teamsData) {
            setTeams(teamsData);
            setTeamsLoadedFor(forIdentity);
          }
          setTeamsFailedFor(teamsData ? null : forIdentity);
          // The list itself is in the cache (read above); a failed read keeps it.
          setIntervalsSettled(true);
        });

        // Points only: every project status, archived included. Its own read,
        // not part of auxP, so a slow answer never holds back the roster, the
        // intervals or the cards. A failed refresh keeps the last list.
        if (wantPoints) {
          void qc
            .fetchQuery({
              queryKey: pointStatusesKey,
              queryFn: () => jsonFetch<{ key: string; category: string }[]>(`${basePath}/statuses?archived=true`),
              staleTime,
            })
            .then(
              (data) => {
                if (seq !== reqSeq.current || forIdentity !== identityRef.current) return;
                setPointStatuses(data);
                setPointStatusesFor(forIdentity);
              },
              () => {},
            );
        }

        const [boardRes, itemsRes] = await criticalP;

        if (seq !== reqSeq.current) return; // superseded by a newer fetch
        if (forIdentity !== identityRef.current) return; // started for another board

        boardReadRef.current = recordFetch(
          boardReadRef.current,
          boardRes.status === "fulfilled"
            ? { ok: true }
            : { ok: false, error: boardRes.reason, notFoundIsAccess: true },
        );
        itemsReadRef.current = recordFetch(
          itemsReadRef.current,
          itemsRes.status === "fulfilled"
            ? { ok: true }
            : { ok: false, error: itemsRes.reason, notFoundIsAccess: true },
        );
        if (itemsRes.status === "rejected") setItemsLoadedFor(null);
        if (boardRes.status === "rejected" || itemsRes.status === "rejected") {
          const hasData = loadedForRef.current === forIdentity;
          const verdict = classifyLoad([
            {
              error: boardRes.status === "rejected" ? boardRes.reason : null,
              hasData,
              lastFetchFailed: boardRes.status === "rejected",
              accessLatched: boardReadRef.current.accessLatched,
              notFoundIsAccess: true,
            },
            {
              error: itemsRes.status === "rejected" ? itemsRes.reason : null,
              hasData,
              lastFetchFailed: itemsRes.status === "rejected",
              accessLatched: itemsReadRef.current.accessLatched,
              notFoundIsAccess: true,
            },
          ]);
          if (verdict.fatal) {
            // Not shown again until a load succeeds.
            loadedForRef.current = null;
            setPointsReadyFor(null);
            setRefreshFailedFor(null);
            setError(
              verdict.fatalError ??
                (boardRes.status === "rejected" ? boardRes.reason : null) ??
                (itemsRes.status === "rejected" ? itemsRes.reason : null),
            );
          } else {
            setRefreshFailedFor(forIdentity);
          }
          return;
        }
        const boardData = boardRes.value;
        const itemsData = itemsRes.value;

        loadedForRef.current = forIdentity;
        setError(null);
        setRefreshFailedFor(null);
        setBoard(boardData);
        setColumns(
          (boardData.columns ?? []).sort((a, b) => a.sortOrder - b.sortOrder)
        );
        setItems(itemsData);
        setItemsLoadedFor(forIdentity);
        setPointsReadyFor(forIdentity);
      } catch (err) {
        if (seq === reqSeq.current && forIdentity === identityRef.current) {
          loadedForRef.current = null;
          setPointsReadyFor(null);
          setRefreshFailedFor(null);
          setError(err ?? new Error("Unknown error"));
        }
      } finally {
        // Whichever fetch is LATEST clears the skeleton, silent or not. A silent
        // fetch never raises `loading`, but it can supersede one that did: create
        // an item and the board's own refetch (loud) is overtaken ~400ms later by
        // the realtime `work-item.created` refetch (silent). If only the loud one
        // could clear `loading`, the superseded loud one returns early and the
        // skeleton stays up until a hard refresh.
        if (seq === reqSeq.current) setLoading(false);
      }
    },
    [orgId, projectId, basePath, boardId, qc, boardKey, itemsKey, membersKey, linksKey, milestonesKey, teamsKey, intervalsKey, wantPoints, pointStatusesKey],
  );

  // Initial load. fetchData sets `loading` up front (the skeleton); that's the
  // intended one-shot mount fetch, not a render-loop — same allowance the
  // detail sheet uses for its derive-from-prop effect.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchData();
  }, [fetchData]);

  // Live updates: silently refetch when another client mutates this project's
  // work items. Debounced so a burst of events coalesces into one refetch.
  useWorkItemRealtime(orgId, projectId, () => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(() => {
      void fetchData({ silent: true, fresh: true });
    }, 400);
  });
  useRefreshFailedNotice(refreshFailedFor === identity, identity);

  // The Manage sheet saved something: re-read items and the sprint list now.
  // The value at mount is not a change.
  const seenSignalRef = useRef(refreshSignal);
  useEffect(() => {
    if (refreshSignal === seenSignalRef.current) return;
    seenSignalRef.current = refreshSignal;
    void (async () => {
      // A read that started before the write must not land after ours:
      // cancel it, so ours is a new request, not a join. (An invalidate alone
      // joins a first read that is still pending.)
      const predicateKey = ["org", orgSlug, "board-predicate", projectId];
      const idsKey = ["org", orgSlug, "board-ids", projectId];
      await Promise.all([
        qc.cancelQueries({ queryKey: intervalsKey, exact: true }),
        qc.cancelQueries({ queryKey: predicateKey }),
        qc.cancelQueries({ queryKey: idsKey }),
      ]);
      // Query mode: a sprint function (currentSprint()) is resolved on the
      // server against sprint status, and its answer is cached. Ask again.
      void qc.invalidateQueries({ queryKey: predicateKey });
      void qc.invalidateQueries({ queryKey: idsKey });
      await fetchData({ silent: true, fresh: true, afterItemWrite: true });
    })();
  }, [refreshSignal, qc, intervalsKey, orgSlug, projectId, fetchData]);

  // Filters -> URL. Serialize the active filters into the query string so the
  // board is shareable + reload-stable. The search term is debounced (200ms)
  // so typing doesn't spam history; other toggles write on the next tick.
  // `router.replace` (not push) keeps the back button sane. The board is a
  // client component, so this client-side searchParams write is fine and adds
  // no server-side dynamic read.
  useEffect(() => {
    let handle: ReturnType<typeof setTimeout>;
    const write = () => {
      // Avoid a redundant replace (e.g. on mount when URL already matches).
      if (serializeFilters(parseFilters(searchParams)) === serializeFilters(filters)) return;
      // A replace now would undo a click to another page: wait for it to land.
      if (isLeavingPage(pathname)) {
        handle = setTimeout(write, 200);
        return;
      }
      // Only the filter params: the query language's `?cql=` / `&mode=` stay.
      const qs = withFilterParams(new URLSearchParams(searchParams.toString()), filters);
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    };
    handle = setTimeout(write, 200);
    return () => clearTimeout(handle);
  }, [filters, pathname, router, searchParams]);

  // Distinct bare type keys present on this board — scopes the Type filter to
  // what's actually here (see FilterBar.presentTypeKeys).
  const presentTypeKeys = useMemo(() => {
    const s = new Set<string>();
    for (const it of items) {
      if (it.workItemType?.key) s.add(bareTypeKey(it.workItemType.key));
    }
    return [...s];
  }, [items]);

  // Custom-field keys actually populated on this board — scopes the field
  // filters (see FilterBar.presentCustomFieldKeys).
  const presentCustomFieldKeys = useMemo(() => {
    const s = new Set<string>();
    for (const it of items) {
      const cf = it.customFields;
      if (cf) {
        for (const [k, v] of Object.entries(cf)) {
          if (customFieldHasValue(v)) s.add(k);
        }
      }
    }
    return [...s];
  }, [items]);

  // Apply filters
  // Rebuilt only when the roster changes, not per item.
  const teamsByUserId = useMemo(() => teamsByUser(teams), [teams]);
  // Team layout (USMCPO-58 1b-ii): on a SCRUM board with the switch on, the
  // header's team replaces the FilterBar's team. Inactive → a pass-through.
  const teamStep = useTeamStep(filters, setFilters);
  // Team layout names a sprint-only scope plainly ("Showing Sprint 12") in the query bar (USMCPO-109 B2).
  const { teamLayout } = useTeamLayout();
  const presentLabelNames = useMemo(() => presentLabels(items), [items]);
  // One instant for the whole pass: reading the clock per item lets a date
  // filter change its mind mid-list across a midnight boundary.
  const filterNow = useMemo(() => new Date(), [items]);
  // Resolved once, then asked per item — scanning the links per card would be
  // quadratic on a busy board.
  const blockedIds = useMemo(() => blockedItemIds(links), [links]);
  const milestoneMap = useMemo(() => milestoneItemIds(milestones), [milestones]);
  const presentPointValues = useMemo(() => presentStoryPoints(items), [items]);
  const showEstimate = useMemo(() => hasAnyEstimate(items), [items]);

  // ONE predicate, shared with every other board — see lib/work-items/board-filters.
  //
  // This was a 61-line copy of it, clause for clause and in the same order. A
  // second copy is how the two drift apart, and a filter that quietly means
  // something different depending on which board you are looking at is worse
  // than no filter at all. A team's work is still a membership test, so an item
  // owned by someone on two teams matches both.
  // The board's own scope (a board saved from Issues) comes first; the filter
  // bar narrows within it. See lib/boards/saved-filter.
  const scope = useMemo(() => boardScope(board?.config), [board]);
  // With the query language on, the board's scope and the bar are one CQL
  // query, decided in the browser (see boards/shared/use-board-query).
  //
  // A Program Increment selected here (the PI's name in the sprint row) is
  // `pi = …`, its own work and its sprints', so the interval's KIND goes with
  // it, and the board waits for the interval list rather than guess.
  const selectedInterval = intervals.find((i) => i.id === filters.intervalId);
  const boardQuery = useBoardQuery({
    orgId,
    projectId,
    config: board?.config,
    sprint: filters.intervalId
      ? { id: filters.intervalId, name: selectedInterval?.name, kind: selectedInterval?.intervalKind, number: selectedInterval?.number }
      : null,
    scopePending: !!filters.intervalId && !intervalsSettled,
    rows: items as unknown as Record<string, unknown>[],
    teamLayout,
  });
  // The same PI selection with the query language off: the PI's own work and
  // any sprint under it (3d90c48e). Work can be planned into a PI directly as
  // well as into its sprints, so both count.
  const intervalChildren = useMemo(() => intervalChildrenById(intervals), [intervals]);
  const barFiltered = items.filter((item) =>
    boardQuery.enabled
      ? boardQuery.keep(item)
      : inBoardScope(scope, item) &&
        matchesFilters(item, teamStep.barFilters, projectCustomFields, teamsByUserId, filterNow, {
          blocked: blockedIds,
          milestones: milestoneMap,
          intervalChildren,
        }),
  );
  // The team step runs after both filter surfaces (FilterBar and query
  // language); a CQL `team = …` clause and the header team both apply.
  const filteredItems = barFiltered.filter((item) => passesTeamStep(teamStep.eff, item, teamsByUserId));

  // ── Stand-up (USMCPO-58 1d) ───────────────────────────────────────────
  // Above every early return: the summary and its status keep running while
  // the board shows its skeleton or an error.
  const standupOn = standupMode === true;
  // The cards drawn: team-stepped items whose status is a column of this board.
  const columnKeySet = new Set(columns.map((c) => c.key));
  const standupCardIds = filteredItems.filter((i) => columnKeySet.has(i.columnKey)).map((i) => i.id);
  const cqlFlagLoading = useCqlSchema(orgId).isLoading;
  const standupSettled =
    !loading &&
    !error &&
    itemsLoadedFor === identity &&
    intervalsSettled &&
    !cqlFlagLoading &&
    !(boardQuery.enabled && boardQuery.pending) &&
    (!(teamStep.eff.active && teamStep.eff.teamId) || teamsLoadedFor === identity);
  const standup = useStandupSummary({
    orgId,
    projectId,
    boardId,
    cardIds: standupCardIds,
    enabled: standupOn,
    settled: standupSettled,
  });
  const standupDay = standup.since.toLocaleDateString(undefined, { weekday: "short" });
  // Tell the Sprint board's status line, only when the kind changes (kept in
  // a ref, so a new callback identity never re-sends). Sent again when
  // stand-up becomes available.
  const onStandupStatusRef = useRef(onStandupStatus);
  useEffect(() => {
    onStandupStatusRef.current = onStandupStatus;
  }, [onStandupStatus]);
  const standupKindSent = useRef<StandupStatusKind | null>(null);
  const standupKind: StandupStatusKind = standupOn ? standup.kind : "idle";
  const standupRetry = standup.retry;
  useEffect(() => {
    if (standupMode === undefined) {
      standupKindSent.current = null;
      return;
    }
    if (standupKindSent.current === standupKind) return;
    standupKindSent.current = standupKind;
    onStandupStatusRef.current?.({ kind: standupKind, retry: standupRetry });
  }, [standupMode, standupKind, standupRetry]);
  const refreshBoardLinks = useCallback(() => {
    // fetchQuery joins a links read already in flight, which may predate the change.
    void qc.cancelQueries({ queryKey: linksKey, exact: true }).then(() => fetchData({ silent: true, fresh: true }));
  }, [qc, linksKey, fetchData]);
  const standupLive = standupOn ? (
    <StandupLiveRefresh
      orgId={orgId}
      projectId={projectId}
      onRefresh={standup.requestRefresh}
      onLinksChanged={refreshBoardLinks}
      onResync={standup.onResync}
    />
  ) : null;
  /** Stand-up's swimlane: by person while on; the user's own choice is kept. */
  const swimlaneBy = standupOn ? "assignee" : filters.swimlaneBy;

  // The Sprint board's points (USMCPO-109 B3): the shown sprint's items over
  // the full loaded list (no search, no filters), narrowed by a picked team.
  const pointsTeamId = teamStep.eff.active ? teamStep.eff.teamId : null;
  const pointsIntervalId = filters.intervalId ?? null;
  const points: PointsReport | undefined = useMemo(() => {
    if (!wantPoints) return undefined;
    const scope = { boardId, intervalId: pointsIntervalId, teamId: pointsTeamId };
    const ready =
      pointsReadyFor === identity &&
      pointStatusesFor === identity &&
      (!pointsTeamId || teamsLoadedFor === identity);
    if (!ready) return { ...scope, notReady: true };
    let done = 0;
    let total = 0;
    let estimated = false;
    if (pointsIntervalId) {
      for (const i of items) {
        if (i.intervalId !== pointsIntervalId) continue;
        if (pointsTeamId && !itemMatchesTeam(i, pointsTeamId, teamsByUserId)) continue;
        const bucket = classifyStatus(i.columnKey, pointStatuses);
        if (bucket === "cancelled") continue;
        if (i.storyPoints !== null && i.storyPoints !== undefined) estimated = true;
        const pts = i.storyPoints ?? 0;
        total += pts;
        if (bucket === "done") done += pts;
      }
    }
    return { ...scope, done, total, estimated };
  }, [wantPoints, boardId, pointsIntervalId, pointsTeamId, pointsReadyFor, pointStatusesFor, teamsLoadedFor, identity, items, teamsByUserId, pointStatuses]);
  // Kept in a ref so a new callback identity never re-fires the report.
  const onPointsChangeRef = useRef(onPointsChange);
  useEffect(() => {
    onPointsChangeRef.current = onPointsChange;
  }, [onPointsChange]);
  useEffect(() => {
    if (points) onPointsChangeRef.current?.(points);
  }, [points]);

  // Selection narrowed to what's actually on screen under the current filters.
  // Drives the "N selected" counter, the Delete confirm label, and the bulk
  // payloads (passed in as the `ids` argument) — so the count never lies and a
  // narrowed filter can never apply a bulk move/assign/delete to items the user
  // can no longer see. The full selection set persists across filtering; only
  // the visible subset is ever acted on.
  const filteredIdSet = new Set(filteredItems.map((i) => i.id));
  const visibleSelectedIds = [...selectedIds].filter((id) =>
    filteredIdSet.has(id),
  );

  function itemsForColumn(columnKey: string) {
    return filteredItems
      .filter((i) => i.columnKey === columnKey)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // Swimlanes are a PURE PRESENTATION wrapper: we group the already-filtered
  // items by the chosen axis and render one labelled lane per group. Drag IDs
  // (card id over column.key) are unchanged, so a card still moves between
  // columns — and across lanes — exactly as before. Each lane just feeds its
  // own subset of items into the same KanbanColumn set. (Plain computations,
  // memoized automatically by the React Compiler — matching itemsForColumn /
  // filteredItems above.)
  const memberName = (userId: string | null) => {
    if (!userId) return null;
    const m = members.find((mem) => mem.userId === userId);
    return m?.user?.displayName ?? m?.user?.email ?? "Unknown";
  };

  // (laneId, laneLabel) for an item under the active axis. laneId === "" is the
  // empty / "none" bucket (Unassigned, No interval, …).
  const swimlaneKeyOf = (item: WorkItem): { id: string; label: string } => {
    switch (swimlaneBy) {
      case "assignee":
        return {
          id: item.assigneeId ?? "",
          label: memberName(item.assigneeId) ?? "Unassigned",
        };
      case "team":
        // One lane per card: the item's own team, else the assignee's
        // alphabetically-first one. See lib/teams/item-teams for why filtering
        // may match several but a lane cannot.
        return teamLaneFor(item, teamsByUserId, teams);
      case "priority":
        return { id: item.priority, label: titleCase(item.priority) };
      case "type": {
        const t = item.workItemType;
        return { id: t?.key ?? "", label: t?.name ?? "No type" };
      }
      case "interval": {
        const c = intervals.find((cy) => cy.id === item.intervalId);
        return {
          id: item.intervalId ?? "",
          label: c?.name ?? (item.intervalId ? item.intervalId : "No interval"),
        };
      }
      case "parent":
        return {
          id: item.parentId ?? "",
          label: item.parentId
            ? items.find((p) => p.id === item.parentId)?.title ??
              `Parent ${item.parentId}`
            : "No parent",
        };
      default:
        return { id: "", label: "—" };
    }
  };

  function computeLanes() {
    if (swimlaneBy === "none") return null;
    const map = new Map<
      string,
      { id: string; label: string; items: WorkItem[] }
    >();
    for (const item of filteredItems) {
      const { id, label } = swimlaneKeyOf(item);
      const existing = map.get(id);
      if (existing) existing.items.push(item);
      else map.set(id, { id, label, items: [item] });
    }
    // Stable, friendly order: empty bucket last, otherwise alphabetical.
    return Array.from(map.values()).sort((a, b) => {
      if (a.id === "" && b.id !== "") return 1;
      if (b.id === "" && a.id !== "") return -1;
      return a.label.localeCompare(b.label);
    });
  }

  const lanes = computeLanes();

  function itemsForColumnInLane(columnKey: string, laneItems: WorkItem[]) {
    return laneItems
      .filter((i) => i.columnKey === columnKey)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // Visible card ids in on-screen order (columns left-to-right, cards top-to-
  // bottom within each; lanes stacked top-to-bottom in swimlane mode). This is
  // the sequence a shift-click range walks — matching what the user sees.
  const orderedVisibleIds: string[] = lanes
    ? lanes.flatMap((lane) =>
        columns.flatMap((col) =>
          itemsForColumnInLane(col.key, lane.items).map((i) => i.id),
        ),
      )
    : columns.flatMap((col) => itemsForColumn(col.key).map((i) => i.id));

  // Bind the current visible order into the range handler so cards (which don't
  // know the board order) can just pass their own id on shift-click.
  const handleRangeSelect = (id: string) => rangeSelect(id, orderedVisibleIds);

  // Empty-space click clears the selection — but only genuine background clicks
  // (the board's own padding / gaps), never a click that bubbled from a card.
  const handleBackgroundClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && selectMode) clearSelection();
  };

  // DnD sensors - hybrid touch-aware activation:
  //   mouse: PointerSensor with 5px drag distance (immediate)
  //   touch: TouchSensor with 250ms long-press + 5px tolerance (avoids
  //   fighting native scroll on phones).
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 5 },
    }),
  );

  const collisionDetection = useMemo(
    () =>
      columnCollision((id) =>
        columns.some((c) => c.key === resolveColumnKey(id)),
      ),
    [columns],
  );

  function handleDragStart(event: DragStartEvent) {
    const item = items.find((i) => i.id === event.active.id);
    setActiveItem(item ?? null);
    beforeDragItemsRef.current = items;
  }

  function handleDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over) return;

    const activeItemId = active.id as string;
    const overId = over.id as string;

    // Find the source item
    const srcItem = items.find((i) => i.id === activeItemId);
    if (!srcItem) return;

    // Determine target column key. In swimlane mode `over.id` for a column is a
    // composite `${laneId}::${columnKey}`; resolveColumnKey() strips the lane
    // prefix so the drag still keys off the column (status) only.
    let targetColumnKey: string | null = null;

    // Check if over is a column
    const overColumn = columns.find((c) => c.key === resolveColumnKey(overId));
    if (overColumn) {
      targetColumnKey = overColumn.key;
    } else {
      // Over is another item - find its column
      const overItem = items.find((i) => i.id === overId);
      if (overItem) {
        targetColumnKey = overItem.columnKey;
      }
    }

    if (!targetColumnKey || srcItem.columnKey === targetColumnKey) return;

    // Move item to the new column optimistically
    applyItems((prev) =>
      prev.map((i) =>
        i.id === activeItemId ? { ...i, columnKey: targetColumnKey } : i
      )
    );
  }

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveItem(null);
      const { active, over } = event;
      if (!over) return;

      const activeId = active.id as string;
      const overId = over.id as string;

      const movedItem = items.find((i) => i.id === activeId);
      if (!movedItem) return;

      // Determine target column. Resolve any swimlane prefix off the droppable
      // id back to the bare column key (no-op in flat mode).
      let targetColumnKey = movedItem.columnKey;
      const overColumn = columns.find((c) => c.key === resolveColumnKey(overId));
      if (overColumn) {
        targetColumnKey = overColumn.key;
      } else {
        const overItem = items.find((i) => i.id === overId);
        if (overItem) {
          targetColumnKey = overItem.columnKey;
        }
      }

      // Get items in the target column
      const colItems = items
        .filter((i) => i.columnKey === targetColumnKey && i.id !== activeId)
        .sort((a, b) => a.sortOrder - b.sortOrder);

      // If dropped on another item, insert at its position
      let newOrder = colItems.length;
      if (!overColumn) {
        const overIdx = colItems.findIndex((i) => i.id === overId);
        if (overIdx >= 0) newOrder = overIdx;
      }

      // WIP-limit enforcement. Use the PRE-DRAG snapshot to find the card's
      // origin column (handleDragOver may have already moved it optimistically),
      // so we only enforce when the card is genuinely ENTERING a new column.
      // colItems already excludes the moved card, so the post-move count is
      // colItems.length + 1.
      const originColumnKey =
        beforeDragItemsRef.current.find((i) => i.id === activeId)?.columnKey ??
        movedItem.columnKey;
      const isEnteringNewColumn = originColumnKey !== targetColumnKey;
      const targetColumn = columns.find((c) => c.key === targetColumnKey);
      const wipLimit = targetColumn?.wipLimit ?? null;
      const wouldExceedWip =
        isEnteringNewColumn &&
        wipLimit != null &&
        colItems.length + 1 > wipLimit;

      if (wouldExceedWip) {
        const label = targetColumn?.name ?? targetColumnKey;
        // Hard-enforce mode (opt-in via board.config.wipHardEnforce) rolls the
        // move back using the pre-drag snapshot; default is warn-but-allow.
        const hardEnforce = board?.config?.wipHardEnforce === true;
        if (hardEnforce) {
          applyItems(beforeDragItemsRef.current);
          notifyError(
            new Error("wip-limit"),
            `"${label}" is at its WIP limit (${wipLimit}) — move blocked.`,
          );
          return;
        }
        toast.warning(`"${label}" is at its limit (${wipLimit})`);
      }

      // A parent finishes when its children do. Letting one into a Done column
      // over open children makes every rollup lie — the board says finished, the
      // children say otherwise, and the timeline stamps a completion on a span
      // that has not closed. This BLOCKS, unlike the old "move the parent too?"
      // prompt, which pushed the opposite way and asked on every ordinary move.
      //
      // Children come from the item's own relation, not from the board's visible
      // list: a filter that hides a child must not quietly unlock the parent.
      if (isEnteringNewColumn && targetColumn?.category === "DONE") {
        const kids = (movedItem.children ?? []).map((c) => ({
          id: c.id,
          title: c.title,
          columnKey: c.columnKey ?? null,
        }));
        const settled = (cat: string) =>
          new Set(columns.filter((c) => c.category === cat).map((c) => c.key));
        const blockers = blockingChildren(kids, settled("DONE"), settled("CANCELLED"));
        if (blockers.length > 0) {
          applyItems(beforeDragItemsRef.current);
          notifyError(
            new Error("children-open"),
            `Finish ${describeBlockers(blockers)} first — "${movedItem.title}" still has open children.`,
          );
          return;
        }
      }

      // Build the target column's new order (moved card inserted at newOrder)
      // and re-sequence EVERY card in it to a unique 0..n sortOrder. The server
      // stores sortOrder verbatim (no sibling shift), so assigning the moved
      // card the index of the card it landed on would otherwise collide two
      // cards at the same order — making the drop position non-deterministic
      // after a refetch. Only the target column needs renumbering; the source
      // column keeps its relative order (a gap is harmless). Mirrors the
      // Backlog view's reorder model.
      const reordered = [...colItems];
      reordered.splice(newOrder, 0, { ...movedItem, columnKey: targetColumnKey });
      const seqById = new Map(reordered.map((it, idx) => [it.id, idx] as const));

      // Optimistic update. (Pre-drag state was captured in handleDragStart,
      // before handleDragOver moved the card, so we can truly revert.)
      applyItems((prev) =>
        prev.map((i) => {
          const seq = seqById.get(i.id);
          if (i.id === activeId) {
            return { ...i, columnKey: targetColumnKey, sortOrder: seq ?? newOrder };
          }
          return seq !== undefined ? { ...i, sortOrder: seq } : i;
        })
      );

      // Fire confetti when the item is dragged into a DONE column for the
      // first time and its WorkItemType has celebrateOnComplete enabled.
      const isDoneColumn = (key: string) =>
        ["done", "completed", "closed"].some((k) =>
          key.toLowerCase().includes(k)
        );
      if (
        targetColumnKey !== movedItem.columnKey &&
        isDoneColumn(targetColumnKey) &&
        !isDoneColumn(movedItem.columnKey) &&
        movedItem.workItemType?.celebrateOnComplete
      ) {
        void import("@/lib/confetti").then(({ celebrate }) => celebrate());
      }

      // Persist the moved card (column + new order) plus any sibling whose
      // order actually shifted, in parallel. Revert the WHOLE drag on any
      // failure (raw fetch does NOT reject on 4xx/5xx — check res.ok).
      const updates: { id: string; body: Record<string, unknown> }[] = [
        {
          id: activeId,
          body: { columnKey: targetColumnKey, sortOrder: seqById.get(activeId) ?? newOrder },
        },
      ];
      for (const it of colItems) {
        const seq = seqById.get(it.id);
        if (seq !== undefined && seq !== it.sortOrder) {
          updates.push({ id: it.id, body: { sortOrder: seq } });
        }
      }
      void (async () => {
        try {
          const put = (id: string, body: Record<string, unknown>) =>
            fetch(`${basePath}/work-items/${id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
          // The card first, from this board (its hard WIP limits apply). If the
          // workflow asks for details, sendItemChange asks and sends the move
          // again; backing out puts the card back without a word.
          const [first, ...siblings] = updates;
          let moved: unknown;
          try {
            moved = await sendItemChange(
              `${basePath}/work-items/${first.id}`,
              { ...first.body, ...(board?.id && { boardId: board.id }) },
              askTransition,
            );
          } catch (err) {
            if (!(err instanceof TransitionBackedOut)) throw err;
            applyItems(beforeDragItemsRef.current);
            return;
          }
          // Only once the move stuck do the cards around it take their new order.
          const results = await Promise.all(siblings.map((u) => put(u.id, u.body)));
          const failed = results.find((r) => !r.ok);
          if (failed) throw await fetchErrorOf(failed);
          // Did the server stamp an actual date on this move? Compare the echoed
          // item against the pre-drag snapshot: a field that was empty and now
          // holds a value was auto-captured, and "now" is only right if the board
          // is being updated the same day the work happened.
          const savedItem = ((moved as { data?: WorkItem } | null)?.data ?? moved) as WorkItem | null;
          // Ask about dates whenever a move STARTS or FINISHES work, and never
          // otherwise. Shuffling within the backlog says nothing about when
          // anything happened, so a prompt there is pure friction; those two
          // moves are the only ones that stamp an actual.
          const targetCat = columns.find((c) => c.key === targetColumnKey)?.category;
          if (savedItem && (targetCat === "IN_PROGRESS" || targetCat === "DONE")) {
            setDatePrompt({
              itemId: activeId,
              itemTitle: savedItem.title,
              columnName:
                columns.find((c) => c.key === targetColumnKey)?.name ?? targetColumnKey,
              phase: targetCat === "DONE" ? "finished" : "started",
              current: {
                startDate: savedItem.startDate ?? null,
                dueDate: savedItem.dueDate ?? null,
                actualStart: savedItem.actualStart ?? null,
                completedAt: savedItem.completedAt ?? null,
              },
            });
          }
        } catch (err) {
          console.error("Failed to update work item position:", err);
          applyItems(beforeDragItemsRef.current);
          notifyError(err, "Couldn't move the card — it's been put back.");
        }
      })();
    },
    [items, columns, basePath, board, applyItems, askTransition]
  );

  // A column the dragged card's workflow doesn't lead to from where it started
  // (`activeItem` is the card as it was when the drag began).
  const dragAllowed = activeItem ? allowedFrom(activeItem.workItemTypeId, activeItem.columnKey) : null;
  const isUnavailable = (key: string) =>
    dragAllowed !== null && key !== activeItem?.columnKey && !dragAllowed.has(key);

  function handleCardCreated(item: WorkItem) {
    applyItems((prev) => [...prev, item]);
  }

  function handleCardClick(item: WorkItem) {
    // Record the anchor even on a plain open, so the user's described flow —
    // "click one card, then shift-click another" — selects the range between
    // them (the ref persists across the detail sheet opening/closing).
    anchorIdRef.current = item.id;
    setDetailItem(item);
    setDetailOpen(true);
  }

  // Open another item (a sub-item or a linked item) in the same detail sheet.
  // Same-project items are already loaded, so look up locally; fall back to a
  // fetch for anything not on this board (e.g. a parent-scoped child).
  async function handleOpenItemById(id: string) {
    const found = items.find((i) => i.id === id);
    if (found) {
      setDetailItem(found);
      setDetailOpen(true);
      return;
    }
    try {
      const res = await fetch(`${basePath}/work-items/${id}`);
      if (!res.ok) return;
      const full: WorkItem = await res.json();
      setDetailItem(full);
      setDetailOpen(true);
    } catch {
      /* swallow — the link row stays put */
    }
  }

  function handleItemUpdate(updated: WorkItem) {
    applyItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
    // Only re-point the open sheet when the updated row IS the one on screen —
    // re-parenting also patches the parent rows, and echoing those into the
    // sheet would flip it away from the child being edited (COSMOS-67).
    setDetailItem((cur) => syncOpenDetail(cur, updated));
  }

  function handleItemDeleted(id: string) {
    applyItems((prev) => prev.filter((i) => i.id !== id));
  }

  function handleItemDuplicated(dupe: WorkItem) {
    // Append the new item so it shows immediately, then open it for editing
    // (it lands in the same column as its source).
    applyItems((prev) => [...prev, dupe]);
    setDetailItem(dupe);
  }

  // Bulk-apply a field change to all selected cards via the shared bulk API,
  // then silently refetch and clear the selection (staying in select mode).
  const bulkUpdate = useCallback(
    async (ids: string[], update: Record<string, unknown>, label: string) => {
      // `ids` is the caller's visible-selected subset — never the raw selection.
      if (ids.length === 0) return;
      setBulkPending(true);
      try {
        announceBulkChange(await sendBulkChange({ basePath, ids, update, ask: askTransition }), label);
        setSelectedIds(new Set());
        await fetchData({ silent: true, fresh: true });
      } catch (err) {
        notifyError(err, "Couldn't apply the bulk change.");
      } finally {
        setBulkPending(false);
      }
    },
    [basePath, fetchData, askTransition],
  );

  const bulkDelete = useCallback(async (ids: string[]) => {
    // `ids` is the caller's visible-selected subset — never the raw selection.
    if (ids.length === 0) return;
    setBulkPending(true);
    try {
      // Go through jsonFetch so a non-2xx surfaces the server's real reason via
      // its FetchError — the old raw fetch threw a generic Error, so any failure
      // showed only an undiagnosable "Couldn't delete the selected items."
      // (COSMOS-76).
      await jsonFetch(`${basePath}/work-items/bulk`, {
        method: "DELETE",
        body: JSON.stringify({ ids }),
      });
      toast.success(`Deleted ${ids.length} item${ids.length === 1 ? "" : "s"}`);
      applyItems((prev) => prev.filter((i) => !ids.includes(i.id)));
      setSelectedIds(new Set());
    } catch (err) {
      notifyError(err, "Couldn't delete the selected items.");
    } finally {
      setBulkPending(false);
    }
  }, [basePath, applyItems]);

  if (loading) {
    return (
      <>
        {standupLive}
        <KanbanBoardSkeleton />
      </>
    );
  }

  if (error) {
    return (
      <>
        {standupLive}
        <LoadError
        title="Failed to load board"
        description={loadErrorMessage(error)}
        onRetry={() => void fetchData()}
        />
      </>
    );
  }

  // A picked team needs the roster: its work includes its members' items that
  // name no team. Without it those rows would silently drop out.
  if (teamStep.eff.active && teamStep.eff.teamId && teamsLoadedFor !== identity) {
    if (teamsFailedFor !== identity) {
      return (
        <>
          {standupLive}
          <KanbanBoardSkeleton />
        </>
      );
    }
    return (
      <>
        {standupLive}
        <LoadError
          title="Failed to load teams"
          description="The team list could not be loaded, so this team's work cannot be shown."
          onRetry={() => void fetchData()}
        />
      </>
    );
  }

  // Everything this board can DO, handed to whichever filter surface renders
  // below as its `actions` slot.
  //
  // This was a `<BoardToolbar>` band of its own, stacked directly under the
  // filter bar -- whose root classes are character-for-character identical, so
  // it was the same band drawn twice. In normal mode it held exactly two
  // controls, "Select" against the left edge and "New work item" at the right, with
  // nothing between; on a sprint board that was the fourth horizontal band
  // above the first card. Reported as ffe324aa: "cluttered and stacked on top
  // of each other, which just pushes the kanban board itself down way too much
  // to where you have no visibility."
  //
  // In SELECT mode the same slot legitimately fills with the bulk controls, and
  // they wrap onto a second ROW of the one band rather than adding a border and
  // another pair of paddings.
  const boardActions = (
    <>
  {(canBulkEdit || canBulkDelete) && (
    <>
    {!selectMode ? (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setSelectMode(true)}
        className="text-muted-foreground"
      >
        <CheckSquare className="h-4 w-4" />
        Select
      </Button>
    ) : (
      <>
        <span className="text-sm font-medium">
          {visibleSelectedIds.length} selected
          {selectedIds.size > visibleSelectedIds.length && (
            <span className="ml-1 font-normal text-muted-foreground">
              ({selectedIds.size - visibleSelectedIds.length} hidden by
              filters)
            </span>
          )}
        </span>
        {visibleSelectedIds.length > 0 && (
          <>
            {canBulkEdit && (
              <Select
                value=""
                onValueChange={(v) => {
                  if (!v) return;
                  const col = columns.find((c) => c.key === v);
                  void bulkUpdate(visibleSelectedIds, { columnKey: v }, `moved to ${col?.name ?? v}`);
                }}
              >
                <SelectTrigger size="sm" className="h-7">
                  <SelectValue placeholder="Move to…" />
                </SelectTrigger>
                <SelectContent>
                  {columns.map((c) => (
                    <SelectItem key={c.key} value={c.key}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {canBulkEdit && (
              <Select
                value=""
                onValueChange={(v) =>
                  v && bulkUpdate(visibleSelectedIds, { priority: v }, `priority ${titleCase(v)}`)
                }
              >
                <SelectTrigger size="sm" className="h-7">
                  <SelectValue placeholder="Priority…" />
                </SelectTrigger>
                <SelectContent>
                  {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((p) => (
                    <SelectItem key={p} value={p}>
                      {titleCase(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {canBulkEdit && members.length > 0 && (
              <Select
                value=""
                onValueChange={(v) => {
                  if (!v) return;
                  const m = members.find((mm) => mm.userId === v);
                  void bulkUpdate(
                    visibleSelectedIds,
                    { assigneeId: v },
                    `assigned to ${m?.user?.displayName ?? "member"}`,
                  );
                }}
              >
                <SelectTrigger size="sm" className="h-7">
                  <SelectValue placeholder="Assign…" />
                </SelectTrigger>
                <SelectContent>
                  {members.map((m) => (
                    <SelectItem key={m.userId} value={m.userId}>
                      {m.user?.displayName ?? "Member"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {canBulkEdit && intervals.length > 0 && (
              <Select
                value=""
                onValueChange={(v) => {
                  if (!v) return;
                  const target = v === "__none__" ? null : v;
                  const c = intervals.find((cy) => cy.id === v);
                  void bulkUpdate(
                    visibleSelectedIds,
                    { intervalId: target },
                    target ? `moved to ${c?.name ?? "interval"}` : "removed from interval",
                  );
                }}
              >
                <SelectTrigger size="sm" className="h-7">
                  <SelectValue placeholder="Interval…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No interval</SelectItem>
                  {intervals.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {canBulkDelete && (
              <ConfirmButton
                size="sm"
                pending={bulkPending}
                confirmLabel={`Delete ${visibleSelectedIds.length}`}
                onConfirm={() => void bulkDelete(visibleSelectedIds)}
              >
                Delete
              </ConfirmButton>
            )}
          </>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={exitSelectMode}
          className="ml-auto text-muted-foreground"
        >
          <X className="h-4 w-4" />
          Done
        </Button>
      </>
    )}
    </>
  )}
  {/* The create control is the band's right-hand group, as on Backlog,
      Table, RAID, Calendar and Timeline -- and as the Issues page already
      enforces by test. It left the left edge free for mode and counts.
      In select mode this is hidden and "Done" takes the ml-auto slot. */}
  {!selectMode && (
    <BoardToolbarActions>
      <NewWorkItemButton
        ref={newIssueRef}
        orgId={orgId}
        projectId={projectId}
        projectKey={projectKey}
        boardId={boardId}
        initialTeamId={newItemTeamId(teamStep.eff)}
        // Silent: the board is already painted, so no skeleton flash.
        // Fresh + afterItemWrite: a new read, not the 30s cache and not an
        // in-flight read from before the create.
        onCreated={() => void fetchData({ silent: true, fresh: true, afterItemWrite: true })}
      />
    </BoardToolbarActions>
  )}
    </>
  );


  return (
    <div className="flex flex-col h-full">
      {standupLive}
      {boardQuery.enabled ? (
        <BoardQueryBar orgId={orgId} q={boardQuery} actions={boardActions}>
          <SwimlaneSelect
            value={swimlaneBy}
            disabled={standupOn}
            note={standupOn ? STANDUP_SWIMLANE_NOTE : undefined}
            onChange={(next) => setFilters((f) => ({ ...f, swimlaneBy: next }))}
          />
        </BoardQueryBar>
      ) : (
          <FilterBar
            filters={teamStep.barFilters}
            onFilterChange={teamStep.onBarChange}
            members={members}
            intervals={intervals}
            teams={teams}
            hideTeamControl={teamStep.hideTeamControl}
            swimlaneLock={standupOn ? "assignee" : undefined}
            presentLabelNames={presentLabelNames}
            boardColumns={columns}
            milestoneOptions={showMilestoneFilter ? milestones : []}
            presentPointValues={presentPointValues}
            showEstimate={showEstimate}
            orgId={orgId}
            customFields={projectCustomFields}
            presentTypeKeys={presentTypeKeys}
            presentCustomFieldKeys={presentCustomFieldKeys}
            baseFilters={baseFilters}
            showSwimlane
            actions={boardActions}
            notice={<BoardScopeNotice scope={scope} />}
          />
      )}


      <DndContext
        // The same sensors in every mode: dnd-kit keys an effect on this list,
        // so swapping in [] while selecting changes its size and React warns.
        // Select mode still can't start a drag: the cards drop their drag
        // listeners then (kanban-card.tsx), and sensors only start from those.
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
      >
        {/* Right-click a column (or the space between) to create into it
            (COSMOS-88). Off in select mode, which hides "New work item". */}
        <BoardCreateMenu
          columns={columns}
          disabled={selectMode}
          onCreate={(seed) => newIssueRef.current?.open(seed)}
        >
        {columns.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm p-4">
            This board has no columns configured.
          </div>
        ) : lanes ? (
          // Swimlane mode: one labelled horizontal lane per group, each
          // containing the full column set. Lanes are presentation only — the
          // single DndContext above spans all of them so cards drag within and
          // across lanes (a drop changes columnKey/status; the lane it lands in
          // follows from the unchanged grouping attribute).
          <div
            className="board-end-room flex flex-col gap-4 overflow-auto flex-1 p-4 [--board-end-gap:1rem]"
            onClick={handleBackgroundClick}
          >
            {lanes.map((lane) => (
              <section key={lane.id || "__none__"} className="flex flex-col gap-2">
                <div className="flex items-center gap-2 sticky left-0">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {lane.label}
                  </h2>
                  <span className="inline-flex items-center justify-center rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground min-w-[20px] h-5">
                    {lane.items.length}
                  </span>
                  {standupOn && (
                    <StandupRowCounts
                      laneCards={lane.items.filter((i) => columnKeySet.has(i.columnKey))}
                      standup={standup}
                      day={standupDay}
                    />
                  )}
                </div>
                {/* Keyboard-reachable: a horizontally scrollable region needs
                    to be focusable, or its off-screen columns cannot be reached
                    without a pointer. axe `scrollable-region-focusable`. */}
                <div
                  className="flex gap-3 overflow-x-auto scrollbar-x"
                  tabIndex={0}
                  aria-label={`${lane.label} columns`}
                >
                  {columns.map((col) => (
                    <KanbanColumn
                      key={`${lane.id}${LANE_SEP}${col.id}`}
                      column={col}
                      archived={liveStatusKeys !== null && !liveStatusKeys.has(col.key)}
                      droppableId={`${lane.id}${LANE_SEP}${col.key}`}
                      headingLevel={3}
                      items={itemsForColumnInLane(col.key, lane.items)}
                      members={members}
                      onCardClick={handleCardClick}
                      selectMode={selectMode}
                      selectedIds={selectedIds}
                      onToggleSelect={toggleSelect}
                      onCtrlSelect={ctrlSelect}
                      onRangeSelect={handleRangeSelect}
                      unavailable={isUnavailable(col.key)}
                      standupById={standupOn ? standup.summaryById : undefined}
                      standupDay={standupDay}
                    />
                  ))}
                </div>
              </section>
            ))}
            {lanes.length === 0 && (
              <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
                No items match the current filters.
              </div>
            )}
          </div>
        ) : (
          /* Same as the swimlane strip above: scrollable, so focusable. On an
             EMPTY board this is the case that bites — scrollWidth 1520 against
             clientWidth 1024 with no cards to tab to, so the later columns'
             names were unreachable by keyboard entirely. */
          <div
            className="flex gap-3 overflow-x-auto scrollbar-x flex-1 p-4"
            onClick={handleBackgroundClick}
            tabIndex={0}
            aria-label="Board columns"
          >
            {columns.map((col) => (
              <KanbanColumn
                key={col.id}
                column={col}
                archived={liveStatusKeys !== null && !liveStatusKeys.has(col.key)}
                items={itemsForColumn(col.key)}
                members={members}
                onCardClick={handleCardClick}
                selectMode={selectMode}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
                onCtrlSelect={ctrlSelect}
                onRangeSelect={handleRangeSelect}
                unavailable={isUnavailable(col.key)}
                endRoom
              />
            ))}
          </div>
        )}
        </BoardCreateMenu>

        <DragOverlay>
          {activeItem && (
            <div className="w-[84vw] max-w-[19rem] sm:w-72">
              <KanbanCard
                item={activeItem}
                onClick={() => {}}
                members={members}
              />
            </div>
          )}
        </DragOverlay>
      </DndContext>

      <MoveDatesDialog
        prompt={datePrompt}
        onClose={() => setDatePrompt(null)}
        onConfirm={(itemId, changes) => {
          // Optimistic: the board already shows the card in its new column, and
          // the dates it displays come from these fields.
          applyItems((prev) =>
            prev.map((i) => (i.id === itemId ? { ...i, ...changes } : i)),
          );
          void (async () => {
            try {
              const res = await fetch(`${basePath}/work-items/${itemId}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(changes),
              });
              if (!res.ok) throw await fetchErrorOf(res);
            } catch (err) {
              notifyError(err, "Couldn't save the dates — the card kept what it had.");
            }
          })();
        }}
      />

      {transitionDialog}
      <CardDetailSheet
        item={detailItem}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        orgId={orgId}
        projectId={projectId}
        members={members}
        intervals={intervals}
        teams={teams}
        columns={columns}
        onUpdate={handleItemUpdate}
        onStatusesChanged={() => void fetchData({ silent: true, fresh: true })}
        onDelete={handleItemDeleted}
        onDuplicate={handleItemDuplicated}
        projectItems={items}
        onItemCreated={handleCardCreated}
        onOpenItem={handleOpenItemById}
      />
    </div>
  );
}

/**
 * A person row's stand-up counts (USMCPO-58 1d): "N in progress · N done since
 * Fri · N blocked", over the cards drawn in the lane. A spinner while the
 * summary loads; nothing at all after an error or over the cap, so no old
 * number stays on screen.
 */
function StandupRowCounts({
  laneCards,
  standup,
  day,
}: {
  laneCards: readonly { id: string }[];
  standup: ReturnType<typeof useStandupSummary>;
  day: string;
}) {
  if (standup.cap || standup.kind === "error" || standup.kind === "retrying") return null;
  const counts = personRowCounts(laneCards, standup.summaryById, standup.missingIsLoading);
  if (counts.inProgress === null) {
    return (
      <span className="inline-flex items-center text-xs text-muted-foreground" data-testid="standup-row-loading">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        <span className="sr-only">Loading stand-up</span>
      </span>
    );
  }
  return (
    <span className="text-xs text-muted-foreground" data-testid="standup-row-counts">
      {counts.inProgress} in progress · {counts.doneSince} done since {day} · {counts.blocked} blocked
    </span>
  );
}

function KanbanBoardSkeleton() {
  return (
    <div className="flex flex-col h-full">
      <BoardToolbar>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-6 w-24" />
      </BoardToolbar>
      <div className="flex gap-3 overflow-x-auto flex-1 p-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="w-[84vw] max-w-[19rem] shrink-0 space-y-3 sm:w-72">
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
            {i < 2 && <Skeleton className="h-24 w-full rounded-lg" />}
          </div>
        ))}
      </div>
    </div>
  );
}
