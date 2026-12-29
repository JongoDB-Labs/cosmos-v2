"use client";

import { useBoardQuery } from "@/components/boards/shared/use-board-query";
import { BoardQueryBar } from "@/components/boards/shared/board-query-bar";
import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { useMutationState, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError } from "@/components/ui/load-error";
import { loadErrorMessage } from "@/lib/query/load-state";
import { useLoadState } from "@/hooks/use-load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import {
  DndContext,
  closestCorners,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ChevronDown,
  ChevronRight,
  GripVertical,
  ListChecks,
  MoveRight,
  Inbox,
  PanelRightOpen,
  Trash2,
} from "lucide-react";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey } from "@/lib/query/keys";
import { FilterBar, emptyFilters, type BoardFilters } from "@/components/boards/shared/filter-bar";
import { teamsByUser, type TeamLike } from "@/lib/teams/item-teams";
import { useTeamStep, passesTeamStep, newItemTeamId } from "@/components/boards/shared/team-step";
import type { StatusColumn } from "@/lib/boards/project-statuses";
import { matchesFilters } from "@/lib/work-items/board-filters";
import { useProjectStatuses } from "@/hooks/use-project-statuses";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { useOrgSlug } from "@/lib/query/keys";
import { highlightMenuGroup } from "@/lib/work-items/highlight-menu";
import { archiveAction, copyLinkAction } from "@/lib/work-items/item-actions";
import { highlightRowStyle } from "@/lib/work-items/highlights";
import {
  resolveDrag,
  rerankContainer,
  buildIntervalSections,
  BACKLOG_CONTAINER,
  type Containers,
} from "@/lib/boards/backlog-dnd";
import { notifyError } from "@/lib/errors/notify";
import { cn } from "@/lib/utils";
import { isWorkItemResolved } from "@/lib/work-items/done-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { ActionMenu, type ActionMenuGroup } from "@/components/ui/action-menu";
import { DeleteWorkItemDialog } from "@/components/work-items/delete-work-item-dialog";
import { usePermissions, Permission } from "@/components/providers/permissions-provider";
import { CardDetailSheet } from "@/components/work-items/card-detail-sheet";
import { syncOpenDetail } from "@/lib/work-items/detail-sync";
import {
  NewWorkItemButton,
  type NewWorkItemHandle,
} from "@/components/boards/shared/new-work-item-button";
import {
  BoardToolbar,
  BoardToolbarActions,
  BoardToolbarMeta,
  BoardToggle,
  HideDoneToggle,
} from "@/components/boards/shared/board-toolbar";
import { BoardCreateMenu } from "@/components/boards/shared/board-create-menu";
import { useWorkItemRealtime } from "@/hooks/use-work-item-realtime";
import { useCurrentUserId } from "@/lib/hooks/use-current-user";
import { formatDateShortStable } from "@/lib/format/stable-date";
import type {
  Board,
  BoardColumn,
  WorkItem,
  OrgMember,
  Interval,
} from "@/types/models";
import { useProjectTeams } from "@/hooks/use-project-teams";
import { intervalChildrenById } from "@/lib/intervals/interval-tree";

interface BacklogViewProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
}

// Map the WorkItem priority enum onto the Badge's fixed variant vocabulary so
// the chip uses the same theme tokens as the rest of the app.
const PRIORITY_VARIANT: Record<WorkItem["priority"], BadgeVariant> = {
  CRITICAL: "critical",
  HIGH: "blocked",
  MEDIUM: "progress",
  LOW: "neutral",
};

const PRIORITY_LABEL: Record<WorkItem["priority"], string> = {
  CRITICAL: "Critical",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
};

/** Saves a reorder sends at once: hundreds together exhaust the server's database connections. */
const REORDER_SAVES_AT_ONCE = 8;

/** Prettify a raw column key (e.g. "in_progress" -> "In Progress"). */
function prettifyKey(key: string): string {
  return key
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/** Short, human date range for an interval/sprint header. */
function formatIntervalRange(interval: Interval): string {
  const fmt = (s: string) => {
    const d = new Date(s);
    return Number.isNaN(d.getTime())
      ? ""
      : formatDateShortStable(d);
  };
  const start = formatStart(interval.startDate, fmt);
  const end = formatStart(interval.endDate, fmt);
  if (start && end) return `${start} – ${end}`;
  return start || end || "";
}

function formatStart(value: string | null | undefined, fmt: (s: string) => string): string {
  return value ? fmt(value) : "";
}

/**
 * Is a work item assigned to `userId`? Matches the primary assignee OR any
 * member of the multi-assignee set — the same rule the Kanban filter bar uses,
 * so "Assigned to me" behaves identically across every board view.
 */
export function isAssignedTo(item: WorkItem, userId: string): boolean {
  return (
    item.assigneeId === userId ||
    (item.assignees?.some((a) => a.userId === userId) ?? false)
  );
}

export function BacklogView({
  orgId,
  projectId,
  projectKey,
  boardId,
}: BacklogViewProps) {
  const newIssueRef = useRef<NewWorkItemHandle>(null);
  const qc = useQueryClient();
  const basePath = `/api/v1/orgs/${orgId}/projects/${projectId}`;
  const currentUserId = useCurrentUserId();

  const [hideDone, setHideDone] = useState(false);
  // Team layout (USMCPO-58 1b-ii, plan §15): done AND cancelled are hidden by
  // default, with a toggle to show them. Lives beside `hideDone`, which keeps
  // today's behaviour when the switch is off; a refresh that flips the switch
  // swaps between them without a remount.
  const [showResolved, setShowResolved] = useState(false);
  // FR "Assigned to me": one-click filter to the current user, combinable with
  // "Hide done" (both fold into `visibleItems` below).
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [detailItem, setDetailItem] = useState<WorkItem | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const boardKey = useOrgQueryKey("board", boardId);
  const itemsKey = useOrgQueryKey("work-items", projectId);
  // Live updates: invalidate the backlog's items query when another client
  // mutates this project's work items (FR: issue updates without refresh).
  // Debounced, as on Kanban: a reorder sends one event per saved row.
  const pendingReload = useRef<{ timer: ReturnType<typeof setTimeout>; key: unknown[] } | null>(null);
  useWorkItemRealtime(orgId, projectId, () => {
    if (pendingReload.current) clearTimeout(pendingReload.current.timer);
    const timer = setTimeout(() => {
      pendingReload.current = null;
      void qc.invalidateQueries({ queryKey: itemsKey });
    }, 400);
    pendingReload.current = { timer, key: itemsKey };
  });
  // Leaving with a reload still waiting: mark the list stale, so the next view
  // to use it loads it again.
  useEffect(
    () => () => {
      const waiting = pendingReload.current;
      if (!waiting) return;
      clearTimeout(waiting.timer);
      pendingReload.current = null;
      void qc.invalidateQueries({ queryKey: waiting.key, refetchType: "none" });
    },
    [qc],
  );
  const membersKey = useOrgQueryKey("members");
  const teamsKey = useOrgQueryKey("project-teams", projectId);
  const intervalsKey = useOrgQueryKey("intervals", projectId);

  const [boardQ, itemsQ, membersQ, intervalsQ, teamsQ] = useQueries({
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
        queryKey: teamsKey,
        queryFn: () =>
          jsonFetch<TeamLike[]>(`${basePath}/teams`),
      },
    ],
  });

  const board: Board | null = boardQ.data ?? null;
  const columns: BoardColumn[] = useMemo(
    () => (board?.columns ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder),
    [board],
  );
  // Numbers of the reorders still being saved in this project, laid over the
  // loaded list. Kept out of the list itself, so a reload that lands mid-save
  // can't undo the order on screen or feed a half-saved one into the next drag.
  // Read from the mutation cache, not component state, so they survive leaving
  // the Backlog and coming back.
  const reorderScope = `backlog-order:${projectId}`;
  const runningRanks = useMutationState({
    filters: { status: "pending", predicate: (m) => m.options.scope?.id === reorderScope },
    select: (m) => m.state.variables as Map<string, number>,
  });
  const pendingOrder = useMemo(
    () => (runningRanks.length === 0 ? null : new Map(runningRanks.flatMap((r) => [...r]))),
    [runningRanks],
  );
  const items: WorkItem[] = useMemo(() => {
    const loaded = itemsQ.data ?? [];
    if (!pendingOrder) return loaded;
    return loaded.map((i) => {
      const sortOrder = pendingOrder.get(i.id);
      return sortOrder === undefined || sortOrder === i.sortOrder ? i : { ...i, sortOrder };
    });
  }, [itemsQ.data, pendingOrder]);

  // The shared filter bar and the ONE shared predicate, same as every other
  // board. Layered on top of whatever the board itself already narrows.
  const [filters, setFilters] = useState<BoardFilters>(emptyFilters);
  const projectStatuses = useProjectStatuses(orgId, projectId);
  // The Team picker on the detail sheet (COSMOS-204).
  const { data: detailTeams } = useProjectTeams(orgId, projectId);
  // Derived from the shared bar rather than a second piece of state that could
  // disagree with it. Only drives empty-state copy now.
  const assignedToMe = Boolean(
    currentUserId && filters.assigneeId === currentUserId,
  );

  // With the query language on, the bar and the board's scope are one CQL query (boards/shared/use-board-query).
  const boardQuery = useBoardQuery({ orgId, projectId, config: board?.config, rows: items as unknown as Record<string, unknown>[] });
  const intervals: Interval[] = useMemo(() => intervalsQ.data ?? [], [intervalsQ.data]);
  // A PI selection in the Interval filter means the PI's own work and any
  // sprint under it (3d90c48e).
  const intervalChildren = useMemo(() => intervalChildrenById(intervals), [intervals]);
  // The team rule needs this map, not just the list: a team's work is the items
  // naming it PLUS its members' items that name no team. Without it the filter
  // is documented as inert, so the control would look like it worked and do
  // nothing (board-filters.ts).
  const teams: TeamLike[] = useMemo(() => teamsQ.data ?? [], [teamsQ.data]);
  const teamsByUserId = useMemo(() => teamsByUser(teams), [teams]);
  // Team layout (USMCPO-58 1b-ii): the header's team replaces the FilterBar's
  // team on this board. Inactive → a pass-through, today's behaviour.
  const teamStep = useTeamStep(filters, setFilters);
  const { eff } = teamStep;
  const barFilters = teamStep.barFilters;
  const barFiltered = useMemo(
    () =>
      items.filter((it) =>
        boardQuery.enabled
          ? boardQuery.keep(it)
          : matchesFilters(it, barFilters, [], teamsByUserId, undefined, { intervalChildren }),
      ),
    [items, barFilters, boardQuery, intervalChildren, teamsByUserId],
  );
  // The team step, after both filter surfaces (a CQL `team = …` clause and the
  // header team both apply).
  const teamFiltered = useMemo(
    () => (eff.active ? barFiltered.filter((it) => passesTeamStep(eff, it, teamsByUserId)) : barFiltered),
    [barFiltered, eff, teamsByUserId],
  );
  // Every status of the project, archived ones too, so a custom CANCELLED
  // status counts even on a Backlog board with no columns of its own. Only
  // while Team layout is active; same request and key as the Dashboard's.
  const allStatusesQ = useQuery({
    queryKey: useOrgQueryKey("statuses", projectId, "archived"),
    queryFn: () => jsonFetch<StatusColumn[]>(`${basePath}/statuses?archived=true`),
    enabled: eff.active,
  });
  // Fail open: while loading or after an error nothing is hidden.
  const allStatuses = eff.active ? allStatusesQ.data : undefined;
  const members: OrgMember[] = useMemo(() => membersQ.data ?? [], [membersQ.data]);

  const loading =
    boardQ.isLoading || itemsQ.isLoading || membersQ.isLoading || intervalsQ.isLoading;
  // Fatal vs stale: a failed background refresh keeps the loaded board
  // (lib/query/load-state.ts).
  const load = useLoadState([
    { queryKey: boardKey, query: boardQ, notFoundIsAccess: true },
    { queryKey: itemsKey, query: itemsQ, notFoundIsAccess: true },
  ]);
  useRefreshFailedNotice(load.refreshFailed, load.noticeKey);

  const memberById = useMemo(() => {
    const map = new Map<string, OrgMember>();
    for (const m of members) map.set(m.userId, m);
    return map;
  }, [members]);

  const columnMap = useMemo(() => {
    const map = new Map<string, BoardColumn>();
    for (const c of columns) map.set(c.key, c);
    return map;
  }, [columns]);

  // "Done" = the canonical `done` column key (per spec); also treat any column
  // the board flags as DONE category as done, so re-themed boards behave.
  const isDone = useCallback(
    (item: WorkItem) =>
      item.columnKey === "done" || columnMap.get(item.columnKey)?.category === "DONE",
    [columnMap],
  );

  // PRESENTATION only, and deliberately NOT the same question as `isDone`.
  //
  // `isDone` answers "is this delivered", which is what "Hide done" filters on and
  // what any figure may count. Striking a row out asks something else — "is this
  // settled" — and work that was given up on is settled without being delivered.
  // Bug 635be41c: a Cancelled/OBE row sat here unstruck beside struck Done rows,
  // so dropped work read as still outstanding.
  //
  // `isWorkItemResolved` exists for exactly this and says so in its own doc
  // ("the places that strike out a settled item"), but it had ONE call site —
  // the card-detail children list — so every other surface kept the old
  // behaviour. Widening `isDone` instead would feed cancelled items into
  // velocity and rollups as delivered work, which is the opposite of why the
  // Cancelled category exists.
  const isResolved = useCallback(
    (item: WorkItem) => isWorkItemResolved(item, columns),
    [columns],
  );

  const intervalMap = useMemo(() => {
    const map = new Map<string, Interval>();
    for (const c of intervals) map.set(c.id, c);
    return map;
  }, [intervals]);

  // Save a section's new numbers, one partial PUT per row whose number differs
  // from the loaded list. One reorder at a time: the next waits until this one
  // has saved and reloaded. A drag made while this one runs therefore also
  // sends any row this one failed to save; a drag made after it has ended
  // sends only its own changes, so a failed row stays until a drag moves it.
  const reorderMutation = useOrgMutation<unknown, Error, Map<string, number>>({
    scope: { id: reorderScope },
    mutationFn: async (rank) => {
      const updates = (qc.getQueryData<WorkItem[]>(itemsKey) ?? []).flatMap((i) => {
        const sortOrder = rank.get(i.id);
        return sortOrder === undefined || sortOrder === i.sortOrder ? [] : [{ id: i.id, sortOrder }];
      });
      // Highest new number first. Numbers only rise slot by slot, so each saved
      // row lands below the rows not yet saved: a half-done save (tab closed,
      // another tab reloading) is still the old order plus a finished tail.
      updates.sort((a, b) => b.sortOrder - a.sortOrder);
      const saved = new Map<string, number>();
      const errors: unknown[] = [];
      for (let at = 0; at < updates.length; at += REORDER_SAVES_AT_ONCE) {
        const slice = updates.slice(at, at + REORDER_SAVES_AT_ONCE);
        const results = await Promise.allSettled(
          slice.map((u) =>
            jsonFetch(`${basePath}/work-items/${u.id}`, {
              method: "PUT",
              body: JSON.stringify({ sortOrder: u.sortOrder }),
            }),
          ),
        );
        results.forEach((res, n) => {
          if (res.status === "fulfilled") saved.set(slice[n].id, slice[n].sortOrder);
          else errors.push(res.reason);
        });
      }
      // Only the number, never the PUT's response: the query bar asks the
      // server again about rows whose `updatedAt` changed.
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
        prev?.map((i) => (saved.has(i.id) ? { ...i, sortOrder: saved.get(i.id)! } : i)),
      );
      if (errors.length > 0) throw errors[0];
    },
    onError: (err) => notifyError(err, "Couldn't save the new order."),
    // After a failure too, so the list then shows what was really saved.
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: itemsKey });
    },
  });

  // Reassign an item to an interval (or back to the backlog when intervalId is null).
  const assignMutation = useOrgMutation<
    unknown,
    Error,
    { id: string; intervalId: string | null }
  >({
    mutationFn: ({ id, intervalId }) =>
      jsonFetch(`${basePath}/work-items/${id}`, {
        method: "PUT",
        body: JSON.stringify({ intervalId }),
      }),
    invalidate: [["work-items", projectId]],
    onMutate: ({ id, intervalId }) => {
      const previous = qc.getQueryData<WorkItem[]>(itemsKey);
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
        (prev ?? []).map((i) => (i.id === id ? { ...i, intervalId } : i)),
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      const ctx = context as { previous?: WorkItem[] } | undefined;
      if (ctx?.previous) qc.setQueryData(itemsKey, ctx.previous);
      notifyError(err, "Couldn't move the item to that sprint.");
    },
  });

  const orgSlug = useOrgSlug();
  const { can } = usePermissions();
  const canUpdate = can(Permission.ITEM_UPDATE);
  const canDelete = can(Permission.ITEM_DELETE);

  // The row menu's Delete asks first, exactly as the Kanban card's does.
  const [pendingDelete, setPendingDelete] = useState<WorkItem | null>(null);
  const removeFromList = useCallback(
    (id: string) =>
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) => (prev ?? []).filter((i) => i.id !== id)),
    [qc, itemsKey],
  );
  const deleteMutation = useOrgMutation<unknown, Error, string>({
    mutationFn: (id) => jsonFetch(`${basePath}/work-items/${id}`, { method: "DELETE" }),
    invalidate: [["work-items", projectId]],
    onSuccess: (_res, id) => {
      removeFromList(id);
      setPendingDelete(null);
      setDetailItem((cur) => (cur?.id === id ? null : cur));
    },
    onError: (err) => notifyError(err, "Couldn't delete that item."),
  });

  const archiveMutation = useOrgMutation<
    unknown,
    Error,
    { id: string; archivedAt: string | null }
  >({
    mutationFn: ({ id, archivedAt }) =>
      jsonFetch(`${basePath}/work-items/${id}`, {
        method: "PUT",
        body: JSON.stringify({ archivedAt }),
      }),
    invalidate: [["work-items", projectId]],
    onMutate: ({ id, archivedAt }) => {
      const previous = qc.getQueryData<WorkItem[]>(itemsKey);
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
        (prev ?? []).map((i) => (i.id === id ? { ...i, archivedAt } : i)),
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      const ctx = context as { previous?: WorkItem[] } | undefined;
      if (ctx?.previous) qc.setQueryData(itemsKey, ctx.previous);
      notifyError(err, "Couldn't archive that item.");
    },
  });

  const highlightMutation = useOrgMutation<
    unknown,
    Error,
    { id: string; highlight: string | null }
  >({
    mutationFn: ({ id, highlight }) =>
      jsonFetch(`${basePath}/work-items/${id}`, {
        method: "PUT",
        body: JSON.stringify({ highlight }),
      }),
    invalidate: [["work-items", projectId]],
    onMutate: ({ id, highlight }) => {
      const previous = qc.getQueryData<WorkItem[]>(itemsKey);
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
        (prev ?? []).map((i) => (i.id === id ? { ...i, highlight } : i)),
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      const ctx = context as { previous?: WorkItem[] } | undefined;
      if (ctx?.previous) qc.setQueryData(itemsKey, ctx.previous);
      notifyError(err, "Couldn't save the highlight.");
    },
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Sort helper: primary key sortOrder, tiebreak ticketNumber.
  const byRank = useCallback(
    (a: WorkItem, b: WorkItem) =>
      a.sortOrder - b.sortOrder || a.ticketNumber - b.ticketNumber,
    [],
  );

  // Active: after the team step and Assigned to me, before done/cancelled.
  const mineFiltered = useMemo(
    () =>
      assignedToMe && currentUserId
        ? teamFiltered.filter((i) => isAssignedTo(i, currentUserId))
        : teamFiltered,
    [teamFiltered, assignedToMe, currentUserId],
  );
  const visibleItems = useMemo(() => {
    if (eff.active) {
      return showResolved || !allStatuses
        ? mineFiltered
        : mineFiltered.filter((i) => !isWorkItemResolved(i, allStatuses));
    }
    let list = hideDone ? barFiltered.filter((i) => !isDone(i)) : barFiltered;
    if (assignedToMe && currentUserId) {
      list = list.filter((i) => isAssignedTo(i, currentUserId));
    }
    return list;
  }, [eff.active, showResolved, allStatuses, mineFiltered, barFiltered, hideDone, isDone, assignedToMe, currentUserId]);

  // Top "Backlog" section = items with no interval, ranked.
  const backlogItems = useMemo(
    () => visibleItems.filter((i) => i.intervalId == null).slice().sort(byRank),
    [visibleItems, byRank],
  );

  // One section per interval, in (status, startDate) order, with its ranked
  // items. Every plannable sprint gets a section even when EMPTY — the section
  // is what renders the drop target, so without this a brand-new sprint could
  // not be dragged into at all.
  const intervalSections = useMemo(
    () => buildIntervalSections(visibleItems, intervals, byRank),
    [visibleItems, intervals, byRank],
  );

  // Container model for cross-section drag: the backlog plus one bucket per
  // sprint, each an ordered list of item ids.
  const containers: Containers = useMemo(() => {
    const c: Containers = { [BACKLOG_CONTAINER]: backlogItems.map((i) => i.id) };
    for (const s of intervalSections) c[s.intervalId] = s.items.map((i) => i.id);
    return c;
  }, [backlogItems, intervalSections]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      const move = resolveDrag(String(active.id), over ? String(over.id) : null, containers);
      if (!move) return;

      if (move.kind === "reorder") {
        const list = containers[move.container].slice();
        const [moved] = list.splice(move.fromIndex, 1);
        list.splice(move.toIndex, 0, moved);
        // Renumber the whole section, hidden rows included (filtered out, done,
        // other teams), so a reorder in a narrowed view keeps them in place.
        const containerInterval = move.container === BACKLOG_CONTAINER ? null : move.container;
        const full = items.filter((i) => (i.intervalId ?? null) === containerInterval).sort(byRank);
        const rank = rerankContainer(full, list);
        reorderMutation.mutate(rank);
      } else {
        // Moved to a different section → change its interval (null = back to
        // backlog). assignMutation applies the optimistic cache update.
        assignMutation.mutate({ id: move.itemId, intervalId: move.toIntervalId });
      }
    },
    [containers, items, byRank, reorderMutation, assignMutation],
  );

  const openDetail = useCallback((item: WorkItem) => {
    setDetailItem(item);
    setDetailOpen(true);
  }, []);

  // Open a sub-item / linked item in the same sheet. Same-project items are
  // already in the query cache; fall back to a fetch for anything off-list.
  const openItemById = useCallback(
    async (id: string) => {
      const found = items.find((i) => i.id === id);
      if (found) {
        setDetailItem(found);
        setDetailOpen(true);
        return;
      }
      try {
        const res = await fetch(`${basePath}/work-items/${id}`);
        if (!res.ok) return;
        setDetailItem(await res.json());
        setDetailOpen(true);
      } catch {
        /* swallow */
      }
    },
    [items, basePath],
  );

  const handleItemUpdate = useCallback((updated: WorkItem) => {
    qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
      (prev ?? []).map((i) => (i.id === updated.id ? updated : i)),
    );
    // Only re-point the open sheet when the updated row IS the one on screen —
    // re-parenting also patches the parent rows, and echoing those into the
    // sheet would flip it away from the child being edited (COSMOS-67).
    setDetailItem((cur) => syncOpenDetail(cur, updated));
  }, [qc, itemsKey]);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // Build the "Move to sprint" menu for a row. Excludes the item's current
  // interval and offers "Backlog" only when the item is in an interval.
  const buildMenuGroups = useCallback(
    (item: WorkItem): ActionMenuGroup[] => {
      const targets = intervals
        .filter((c) => c.id !== item.intervalId)
        .map((c) => ({
          label: c.name,
          icon: MoveRight,
          onClick: () => assignMutation.mutate({ id: item.id, intervalId: c.id }),
        }));
      const items = [
        ...(item.intervalId != null
          ? [
              {
                label: "Backlog",
                icon: Inbox,
                onClick: () =>
                  assignMutation.mutate({ id: item.id, intervalId: null }),
              },
            ]
          : []),
        ...targets,
      ];
      // Gated like the Kanban card: viewing and copying a link are open to
      // anyone who can see the row, every change takes ITEM_UPDATE, and Delete
      // takes ITEM_DELETE. The menu used to offer all of them to everyone.
      return [
        { items: [{ label: "Open", icon: PanelRightOpen, onClick: () => openDetail(item) }] },
        { label: "Move to sprint", items: canUpdate ? items : [] },
        {
          items: [
            ...copyLinkAction(
              { id: item.id, ticketKey: projectKey ? `${projectKey}-${item.ticketNumber}` : null },
              orgSlug,
            ),
            ...archiveAction({
              item,
              canEdit: canUpdate,
              pending: archiveMutation.isPending,
              onToggle: (next) =>
                archiveMutation.mutate({ id: item.id, archivedAt: next }),
            }),
          ],
        },
        highlightMenuGroup({
          current: item.highlight,
          canEdit: canUpdate,
          disabled: highlightMutation.isPending,
          onPick: (next) =>
            highlightMutation.mutate({ id: item.id, highlight: next }),
        }),
        {
          items: canDelete
            ? [
                {
                  label: "Delete",
                  icon: Trash2,
                  variant: "destructive" as const,
                  onClick: () => setPendingDelete(item),
                },
              ]
            : [],
        },
      ];
    },
    [
      intervals, assignMutation, highlightMutation, archiveMutation, orgSlug,
      openDetail, canUpdate, canDelete, projectKey,
    ],
  );

  if (loading) return <BacklogSkeleton />;

  if (load.fatal) {
    if (load.fetching) return <BacklogSkeleton />;
    return (
      <LoadError
        title="Failed to load backlog"
        description={loadErrorMessage(load.fatalError)}
        onRetry={load.retry}
      />
    );
  }

  // A picked team needs the roster: its work includes its members' items that
  // name no team. Without it those rows would silently drop out.
  if (eff.active && eff.teamId && !teamsQ.data) {
    if (!teamsQ.isError) return <BacklogSkeleton />;
    return (
      <LoadError
        title="Failed to load teams"
        description={loadErrorMessage(teamsQ.error)}
        onRetry={() => void teamsQ.refetch()}
      />
    );
  }

  const totalVisible = backlogItems.length + intervalSections.reduce((n, s) => n + s.items.length, 0);

  // What this board can DO, handed to whichever filter surface renders below
  // as its `actions` slot rather than drawn as a `<BoardToolbar>` band of its
  // own. That band's classes are identical to the filter bar's, so a board
  // carrying both drew the same band twice -- see ffe324aa and
  // kanban-board.one-band.test.tsx.
  const boardActions = (
    <>
  <BoardToolbarMeta>
    {totalVisible} item{totalVisible === 1 ? "" : "s"}
  </BoardToolbarMeta>
  {/* "Assigned to me" now comes from the shared FilterBar above — this
      board carried its own identical copy, so the toolbar showed the
      control twice. The bar's version has the same semantics, co-assignees
      included. */}
  <BoardToolbarActions>
    {eff.active ? (
      <BoardToggle checked={showResolved} onChange={setShowResolved}>
        Show done and cancelled
      </BoardToggle>
    ) : (
      <HideDoneToggle checked={hideDone} onChange={setHideDone} />
    )}
    <NewWorkItemButton
      ref={newIssueRef}
      orgId={orgId}
      projectId={projectId}
      projectKey={projectKey}
      boardId={boardId}
      initialTeamId={newItemTeamId(eff)}
      onCreated={() => qc.invalidateQueries({ queryKey: itemsKey })}
    />
  </BoardToolbarActions>
    </>
  );
  return (
    <div className="flex h-full flex-col">
      {boardQuery.enabled ? (
        <BoardQueryBar orgId={orgId} q={boardQuery} actions={boardActions} />
      ) : (
        <FilterBar
          filters={barFilters}
          onFilterChange={teamStep.onBarChange}
          members={membersQ.data ?? []}
          intervals={intervals}
          teams={teams}
          hideTeamControl={teamStep.hideTeamControl}
          orgId={orgId}
          boardColumns={projectStatuses}
          actions={boardActions}
        />
      )}

      <BoardCreateMenu onCreate={(seed) => newIssueRef.current?.open(seed)}>
      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={ListChecks}
            title="No work items yet"
            description="Create work items to start building your product backlog."
          />
        </div>
      ) : eff.active && totalVisible === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <TeamLayoutBacklogEmpty
            barCount={barFiltered.length}
            teamCount={teamFiltered.length}
            mineCount={mineFiltered.length}
            assignedToMe={assignedToMe}
            teamName={teams.find((t) => eff.active && t.id === eff.teamId)?.name ?? "this team"}
            onShowResolved={() => setShowResolved(true)}
          />
        </div>
      ) : totalVisible === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={ListChecks}
            title={assignedToMe ? "Nothing assigned to you" : "Everything is done"}
            description={
              assignedToMe
                ? "No items here are assigned to you. Toggle off “Assigned to me” to see the full backlog."
                : "Turn off “Hide done” to see completed items."
            }
          />
        </div>
      ) : (
        <div className="board-end-room flex-1 overflow-auto">
          {/* One DndContext spans the whole planner so a row can be dragged
              between the backlog and any sprint (cross-container reassign) as
              well as reordered within a section. */}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragEnd={handleDragEnd}
          >
            {/* Backlog section — drag to re-rank or out into a sprint */}
            <BacklogSection
              sectionKey="__backlog__"
              title="Backlog"
              subtitle={null}
              count={backlogItems.length}
              points={sumPoints(backlogItems)}
              collapsed={!!collapsed["__backlog__"]}
              onToggle={() => toggleCollapsed("__backlog__")}
            >
              <DroppableList id={BACKLOG_CONTAINER} itemIds={backlogItems.map((i) => i.id)}>
                {backlogItems.length === 0 ? (
                  <p className="px-4 py-3 text-xs text-[var(--text-muted)]">
                    Drop items here to move them out of a sprint.
                  </p>
                ) : (
                  backlogItems.map((item) => (
                    <SortableRow
                      key={item.id}
                      item={item}
                      projectKey={projectKey}
                      member={item.assigneeId ? memberById.get(item.assigneeId) : undefined}
                      statusLabel={
                        columnMap.get(item.columnKey)?.name ??
                        prettifyKey(item.columnKey)
                      }
                      intervalName={item.intervalId ? intervalMap.get(item.intervalId)?.name ?? null : null}
                      resolved={isResolved(item)}
                      menuGroups={buildMenuGroups(item)}
                      onOpen={() => openDetail(item)}
                    />
                  ))
                )}
              </DroppableList>
            </BacklogSection>

            {/* One section per interval/sprint */}
            {intervalSections.map((section) => {
              const key = `interval:${section.intervalId}`;
              const interval = section.interval;
              const subtitle = interval ? formatIntervalRange(interval) : null;
              return (
                <BacklogSection
                  key={key}
                  sectionKey={key}
                  title={interval?.name ?? "Unknown sprint"}
                  subtitle={subtitle}
                  statusBadge={interval?.status}
                  count={section.items.length}
                  points={sumPoints(section.items)}
                  collapsed={!!collapsed[key]}
                  onToggle={() => toggleCollapsed(key)}
                >
                  <DroppableList id={section.intervalId} itemIds={section.items.map((i) => i.id)}>
                    {section.items.length === 0 ? (
                      <p className="px-4 py-3 text-xs text-[var(--text-muted)]">
                        Drag items here to plan this sprint.
                      </p>
                    ) : (
                      section.items.map((item) => (
                        <SortableRow
                          key={item.id}
                          item={item}
                          projectKey={projectKey}
                          member={item.assigneeId ? memberById.get(item.assigneeId) : undefined}
                          statusLabel={
                            columnMap.get(item.columnKey)?.name ?? prettifyKey(item.columnKey)
                          }
                          intervalName={interval?.name ?? null}
                          resolved={isResolved(item)}
                          menuGroups={buildMenuGroups(item)}
                          onOpen={() => openDetail(item)}
                        />
                      ))
                    )}
                  </DroppableList>
                </BacklogSection>
              );
            })}
          </DndContext>
        </div>
      )}
      </BoardCreateMenu>

      <CardDetailSheet
        statusColumns={projectStatuses}
        item={detailItem}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        orgId={orgId}
        projectId={projectId}
        members={members}
        intervals={intervals}
        teams={detailTeams}
        columns={columns}
        onUpdate={handleItemUpdate}
        onDelete={removeFromList}
        onDuplicate={(dupe) => {
          qc.setQueryData<WorkItem[]>(itemsKey, (prev) => [...(prev ?? []), dupe]);
          setDetailItem(dupe);
          setDetailOpen(true);
        }}
        projectItems={items}
        onItemCreated={(child) =>
          qc.setQueryData<WorkItem[]>(itemsKey, (prev) => [...(prev ?? []), child])
        }
        onOpenItem={openItemById}
      />

      <DeleteWorkItemDialog
        open={pendingDelete !== null}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => pendingDelete && deleteMutation.mutate(pendingDelete.id)}
        pending={deleteMutation.isPending}
        ticketLabel={
          pendingDelete
            ? `${projectKey ? `${projectKey}-` : "#"}${pendingDelete.ticketNumber}`
            : "this item"
        }
        title={pendingDelete?.title}
      />
    </div>
  );
}

const CYCLE_STATUS_VARIANT: Record<Interval["status"], BadgeVariant> = {
  ACTIVE: "progress",
  PLANNED: "neutral",
  COMPLETED: "done",
};

/** Sum of story points across a set of items (0 when none are pointed). */
function sumPoints(items: WorkItem[]): number {
  return items.reduce((n, i) => n + (i.storyPoints ?? 0), 0);
}

/** A section body that is itself a drop target — so a row can be dropped onto an
 *  empty sprint (or anywhere in the section), not just onto another row. */
function DroppableList({
  id,
  itemIds,
  children,
}: {
  id: string;
  itemIds: string[];
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
      <div
        ref={setNodeRef}
        className={cn("min-h-[16px] transition-colors", isOver && "bg-[var(--primary)]/5")}
      >
        {children}
      </div>
    </SortableContext>
  );
}

/**
 * Empty states with Team layout active (USMCPO-58 1b-ii, plan §15), checked in
 * order on counts the view already has: other filters left nothing, then the
 * team step, then Assigned to me, then only done or cancelled items remain.
 * (No items at all is handled before this, with today's copy.)
 */
function TeamLayoutBacklogEmpty({
  barCount,
  teamCount,
  mineCount,
  assignedToMe,
  teamName,
  onShowResolved,
}: {
  barCount: number;
  teamCount: number;
  mineCount: number;
  assignedToMe: boolean;
  teamName: string;
  onShowResolved: () => void;
}) {
  if (barCount === 0) {
    return assignedToMe ? (
      <EmptyState icon={ListChecks} title="Nothing assigned to you" description="No items here are assigned to you." />
    ) : (
      <EmptyState icon={ListChecks} title="No items match these filters." />
    );
  }
  if (teamCount === 0) {
    return <EmptyState icon={ListChecks} title={`No items for ${teamName} in this backlog.`} />;
  }
  if (mineCount === 0) {
    return <EmptyState icon={ListChecks} title="Nothing assigned to you" description="No items here are assigned to you." />;
  }
  return (
    <EmptyState
      icon={ListChecks}
      title="Everything here is done or cancelled."
      action={
        <Button variant="outline" size="sm" onClick={onShowResolved}>
          Show done and cancelled
        </Button>
      }
    />
  );
}

function BacklogSection({
  title,
  subtitle,
  statusBadge,
  count,
  points,
  collapsed,
  onToggle,
  children,
}: {
  sectionKey: string;
  title: string;
  subtitle: string | null;
  statusBadge?: Interval["status"];
  count: number;
  points?: number;
  collapsed: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b border-[var(--border)]">
      <button
        type="button"
        onClick={onToggle}
        className="sticky top-0 z-10 flex w-full items-center gap-2 bg-[var(--surface)] px-4 py-2 text-left transition-colors hover:bg-[var(--surface)]/80"
        aria-expanded={!collapsed}
      >
        {collapsed ? (
          <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
        ) : (
          <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
        )}
        <span className="text-sm font-semibold text-[var(--text)]">{title}</span>
        {statusBadge && (
          <Badge variant={CYCLE_STATUS_VARIANT[statusBadge]} className="text-[10px]">
            {prettifyKey(statusBadge)}
          </Badge>
        )}
        {subtitle && (
          <span className="text-xs text-[var(--text-muted)]">{subtitle}</span>
        )}
        <span className="ml-auto flex items-center gap-2">
          {points != null && points > 0 && (
            <span
              className="inline-flex h-5 items-center justify-center rounded-full bg-[var(--primary)]/15 px-2 text-[11px] font-medium text-[var(--primary)]"
              title={`${points} story points`}
            >
              {points} pts
            </span>
          )}
          <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[var(--border)] px-1.5 text-[11px] font-medium text-[var(--text)]">
            {count}
          </span>
        </span>
      </button>
      {!collapsed && <div>{children}</div>}
    </section>
  );
}

/** Shared row presentation. `dragHandle` is rendered by the sortable wrapper. */
function RowContent({
  item,
  projectKey,
  member,
  statusLabel,
  intervalName,
  resolved,
  menuGroups,
  onOpen,
  dragHandle,
}: {
  item: WorkItem;
  projectKey: string;
  member: OrgMember | undefined;
  statusLabel: string;
  intervalName: string | null;
  /** Settled: delivered OR dropped. Presentation only; see `isResolved`. */
  resolved: boolean;
  menuGroups: ActionMenuGroup[];
  onOpen: () => void;
  dragHandle?: React.ReactNode;
}) {
  const assigneeName = member?.user?.displayName ?? null;
  return (
    <div
      data-highlight={item.highlight ?? undefined}
      className={cn(
        "group/action flex items-center gap-2 border-b border-[var(--border)]/60 px-2 py-2 transition-colors hover:bg-[var(--surface)]/60",
      )}
      // A resolved row is NOT faded (USMCPO-117 B): opacity took its grey text
      // and badges under 4.5:1. The title's strike-through and grey say it.
      // Row shape, not card shape: this is a full-width divider row, so the
      // highlight is a left edge plus a wash rather than an outline.
      style={highlightRowStyle(item.highlight)}
    >
      {/* The menu wraps the ROW, not a hidden span.
          It used to enclose only an `sr-only` marker, which is a clipped 1x1px
          box — so `ActionMenu`'s own `onContextMenu` had no area over the ticket
          key, title, badge or avatar, and right-clicking the row did nothing.
          The only way in was the hover-revealed ⋯ button, which is unreachable
          on a touch device mid-scroll and undiscoverable everywhere else.

          `ActionMenu` renders its wrapper as `display: contents`, so every cell
          below stays a direct flex child of this row and the layout is
          unchanged. The ⋯ trigger still renders last, where it always did. */}
      <ActionMenu groups={menuGroups} triggerClassName="shrink-0">
      {dragHandle ?? <span className="w-5 shrink-0" aria-hidden />}

      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">
          {projectKey}-{item.ticketNumber}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            resolved ? "line-through text-[var(--text-muted)]" : "text-[var(--text)]",
          )}
        >
          {item.title}
        </span>
      </button>

      <Badge
        variant={PRIORITY_VARIANT[item.priority]}
        className="hidden shrink-0 text-[10px] sm:inline-flex"
      >
        {PRIORITY_LABEL[item.priority]}
      </Badge>

      {item.storyPoints != null && (
        <span
          className="hidden h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--border)] px-1.5 text-[11px] font-medium text-[var(--text)] md:inline-flex"
          title={`${item.storyPoints} story points`}
        >
          {item.storyPoints}
        </span>
      )}

      <span className="hidden w-28 shrink-0 truncate text-right text-xs text-[var(--text-muted)] lg:block">
        {statusLabel}
      </span>

      <span className="hidden w-28 shrink-0 truncate text-right text-xs text-[var(--text-muted)] xl:block">
        {intervalName ?? "Backlog"}
      </span>

      <div className="w-6 shrink-0" title={assigneeName ?? "Unassigned"}>
        {assigneeName ? (
          <Avatar size="sm">
            {member?.user?.avatarUrl && <AvatarImage src={member.user.avatarUrl} />}
            <AvatarFallback>{assigneeName.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
        ) : (
          <span className="text-xs text-[var(--text-muted)]">—</span>
        )}
      </div>

      <span className="sr-only">Row actions for {item.title}</span>
      </ActionMenu>
    </div>
  );
}

/** Interval-section row — no drag handle (re-rank lives in the Backlog section). */
/** Backlog-section row — draggable via dnd-kit sortable. */
function SortableRow(props: Omit<Parameters<typeof RowContent>[0], "dragHandle">) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(isDragging && "relative z-20 opacity-80 shadow-lg")}
    >
      <RowContent
        {...props}
        dragHandle={
          <button
            type="button"
            className="flex w-5 shrink-0 cursor-grab touch-none items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] active:cursor-grabbing"
            aria-label="Drag to reorder"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-4 w-4" />
          </button>
        }
      />
    </div>
  );
}

function BacklogSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <BoardToolbar>
        <Skeleton className="h-5 w-16" />
        <Skeleton className="ml-auto h-5 w-20" />
      </BoardToolbar>
      <div className="flex-1 space-y-1 p-4">
        <Skeleton className="h-8 w-40" />
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}
