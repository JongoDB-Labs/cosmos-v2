"use client";

import { useBoardQuery } from "@/components/boards/shared/use-board-query";
import { BoardQueryBar } from "@/components/boards/shared/board-query-bar";
import { useMemo, useState, useCallback, useRef } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { LoadError } from "@/components/ui/load-error";
import { loadErrorMessage } from "@/lib/query/load-state";
import { useLoadState } from "@/hooks/use-load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import {
  DndContext,
  closestCorners,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  ShieldAlert,
  Check,
  Tag as TagIcon,
  GripVertical,
  PanelRightOpen,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { notifyError } from "@/lib/errors/notify";
import { useOrgQueryKey } from "@/lib/query/keys";
import { FilterBar, emptyFilters, type BoardFilters } from "@/components/boards/shared/filter-bar";
import { intervalChildrenById } from "@/lib/intervals/interval-tree";
import { teamsByUser, type TeamLike } from "@/lib/teams/item-teams";
import { matchesFilters } from "@/lib/work-items/board-filters";
import { useProjectStatuses } from "@/hooks/use-project-statuses";
import { BoardItemDetailSheet } from "@/components/work-items/board-item-detail-sheet";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { highlightMenuGroup } from "@/lib/work-items/highlight-menu";
import { archiveAction, copyLinkAction } from "@/lib/work-items/item-actions";
import { useOrgSlug } from "@/lib/query/keys";
import { usePermissions } from "@/components/providers/permissions-provider";
import { Permission } from "@/lib/rbac/permissions";
import { DeleteWorkItemDialog } from "@/components/work-items/delete-work-item-dialog";
import { highlightLabel, highlightStyle } from "@/lib/work-items/highlights";
import {
  NewWorkItemButton,
  type NewWorkItemHandle,
} from "@/components/boards/shared/new-work-item-button";
import {
  BoardToolbar,
  BoardToolbarActions,
  BoardToolbarMeta,
  BoardToolbarTitle,
  HideDoneToggle,
} from "@/components/boards/shared/board-toolbar";
import { BoardCreateMenu } from "@/components/boards/shared/board-create-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  ActionMenu,
  type ActionMenuGroup,
} from "@/components/ui/action-menu";
import { cn } from "@/lib/utils";
import type { WorkItem, OrgMember, Interval } from "@/types/models";

interface RaidViewProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
}

/**
 * RAID = Risks, Assumptions, Issues, Dependencies. The data model has no
 * dedicated RAID field, so categorization rides on a work-item TAG: an item
 * tagged `risk` / `assumption` / `issue` / `dependency` (case-insensitive)
 * lands in the matching column; anything else falls into "Unclassified".
 *
 * Re-categorizing just rewrites tags: drop any existing RAID tag, add the
 * chosen one, preserve every other (non-RAID) tag. The 4 RAID tags are
 * mutually exclusive here — an item belongs to exactly one column.
 */

type RaidKey = "risk" | "assumption" | "issue" | "dependency";

interface RaidCategory {
  key: RaidKey;
  /** The lowercase tag written to the work item. */
  tag: RaidKey;
  label: string; // singular, used in the selector menu
  columnLabel: string; // plural, used as the column header
  /** Theme/CSS color used for the column accent and the count chip's tint. */
  color: string;
  /**
   * The count chip's text: a text token that clears 4.5:1 on the chip's 14%
   * tint of `color` (status-tone.contrast.test.ts). `color` itself is a fill,
   * too faint as text (USMCPO-110, USMCPO-114).
   */
  ink: string;
}

export const RAID_CATEGORIES: RaidCategory[] = [
  {
    key: "risk",
    tag: "risk",
    label: "Risk",
    columnLabel: "Risks",
    color: "#ef4444", // red
    ink: "var(--danger)",
  },
  {
    key: "assumption",
    tag: "assumption",
    label: "Assumption",
    columnLabel: "Assumptions",
    color: "#f59e0b", // amber
    ink: "var(--status-blocked-text)",
  },
  {
    key: "issue",
    tag: "issue",
    label: "Issue",
    columnLabel: "Issues",
    color: "#f97316", // orange
    ink: "var(--danger)", // the orange tone's ink (status-tone.ts)
  },
  {
    key: "dependency",
    tag: "dependency",
    label: "Dependency",
    columnLabel: "Dependencies",
    color: "#3b82f6", // blue
    ink: "var(--status-progress-text)",
  },
];

const RAID_TAGS = new Set<string>(RAID_CATEGORIES.map((c) => c.tag));

const UNCLASSIFIED_COLOR = "var(--text-muted)";

const priorityDot: Record<WorkItem["priority"], string> = {
  CRITICAL: "bg-red-500",
  HIGH: "bg-orange-500",
  MEDIUM: "bg-yellow-500",
  LOW: "bg-green-500",
};

const priorityLabel: Record<WorkItem["priority"], string> = {
  CRITICAL: "Critical",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
};

/** Prettify a columnKey like `in_progress` → `In Progress`. */
function prettifyStatus(key: string): string {
  if (!key) return "—";
  return key
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/**
 * The RAID category an item currently belongs to, by the FIRST of its tags
 * (case-insensitive) that matches a RAID tag. `null` ⇒ Unclassified.
 */
export function categorize(item: Pick<WorkItem, "tags">): RaidKey | null {
  for (const t of item.tags) {
    const lower = t.toLowerCase();
    if (RAID_TAGS.has(lower)) return lower as RaidKey;
  }
  return null;
}

/**
 * Rewrite an item's tags for a target RAID category (or `null` to clear):
 * strip every RAID tag, then add the chosen one. Preserves the order and
 * values of all non-RAID tags. Comparison is case-insensitive so a stray
 * `Risk` is removed too.
 */
export function retag(existing: string[], next: RaidKey | null): string[] {
  const kept = existing.filter((t) => !RAID_TAGS.has(t.toLowerCase()));
  return next ? [...kept, next] : kept;
}

export function RaidView({
  orgId,
  projectId,
  projectKey,
  boardId,
}: RaidViewProps) {
  const newIssueRef = useRef<NewWorkItemHandle>(null);
  const [hideDone, setHideDone] = useState(false);

  const basePath = `/api/v1/orgs/${orgId}/projects/${projectId}`;

  const qc = useQueryClient();
  // A RAID entry IS a work item — clicking its title opens the full editable
  // sheet, so a risk can be worked without hunting it down on another board.
  const [detailId, setDetailId] = useState<string | null>(null);
  const itemsKey = useOrgQueryKey("work-items", projectId);
  const membersKey = useOrgQueryKey("members");
  const teamsKey = useOrgQueryKey("project-teams", projectId);
  const intervalsKey = useOrgQueryKey("intervals", projectId);

  const [itemsQ, membersQ, intervalsQ, teamsQ] = useQueries({
    queries: [
      {
        queryKey: itemsKey,
        queryFn: () => jsonFetch<WorkItem[]>(`${basePath}/work-items`),
      },
      {
        queryKey: membersKey,
        queryFn: () =>
          jsonFetch<OrgMember[]>(`/api/v1/orgs/${orgId}/members`),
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

  const items: WorkItem[] = useMemo(() => itemsQ.data ?? [], [itemsQ.data]);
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

  // One filter model, one predicate — the same `matchesFilters` the Timeline
  // uses. A board that filters differently from its neighbours is worse than a
  // board that does not filter at all.
  const [filters, setFilters] = useState<BoardFilters>(emptyFilters);
  const projectStatuses = useProjectStatuses(orgId, projectId);
  // With the query language on, the bar and the board's scope are one CQL query (boards/shared/use-board-query).
  const boardQuery = useBoardQuery({ orgId, projectId, config: undefined, rows: items as unknown as Record<string, unknown>[] });
  const visibleItems = useMemo(
    () =>
      items.filter((it) =>
        boardQuery.enabled
          ? boardQuery.keep(it)
          : matchesFilters(it, filters, [], teamsByUserId, undefined, { intervalChildren }),
      ),
    [items, filters, boardQuery, intervalChildren, teamsByUserId],
  );

  const loading = itemsQ.isLoading || membersQ.isLoading || intervalsQ.isLoading;
  // Fatal vs stale: a failed background refresh keeps the loaded board
  // (lib/query/load-state.ts).
  const load = useLoadState([
    { queryKey: itemsKey, query: itemsQ, notFoundIsAccess: true },
  ]);
  useRefreshFailedNotice(load.refreshFailed, load.noticeKey);

  const memberById = useMemo(() => {
    const map = new Map<string, OrgMember>();
    for (const m of membersQ.data ?? []) map.set(m.userId, m);
    return map;
  }, [membersQ.data]);

  // Re-tag mutation. Invalidates the work-items query so a card hops columns.
  // Keyed by itemId so the in-flight category sticks to one card.
  const retagMutation = useOrgMutation<
    unknown,
    Error,
    { itemId: string; tags: string[] }
  >({
    mutationFn: ({ itemId, tags }) =>
      jsonFetch(`${basePath}/work-items/${itemId}`, {
        method: "PUT",
        body: JSON.stringify({ tags }),
      }),
    invalidate: [["work-items", projectId]],
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );

  // Drag a card onto a column → re-tag it into that RAID category (drop on
  // "Unclassified" clears the RAID tag). Fixes "can't drag and drop" and makes
  // classifying an Unclassified item a one-gesture move.
  const handleDragEnd = useCallback(
    (e: DragEndEvent) => {
      const { active, over } = e;
      if (!over) return;
      const item = items.find((i) => i.id === String(active.id));
      if (!item) return;
      const target = String(over.id); // a category key, or "__none__"
      const nextCat: RaidKey | null =
        target === "__none__" ? null : RAID_TAGS.has(target) ? (target as RaidKey) : null;
      if (categorize(item) === nextCat) return;
      const nextTags = retag(item.tags, nextCat);
      // Optimistic: the card hops columns instantly; the PUT persists + reconciles.
      qc.setQueryData<WorkItem[]>(itemsKey, (prev) =>
        (prev ?? []).map((i) => (i.id === item.id ? { ...i, tags: nextTags } : i)),
      );
      retagMutation.mutate({ itemId: item.id, tags: nextTags });
    },
    [items, qc, itemsKey, retagMutation],
  );

  // Bucket every (filtered) item into its RAID column. `null` key ⇒ Unclassified.
  const grouped = useMemo(() => {
    const map = new Map<RaidKey | "__none__", WorkItem[]>();
    for (const cat of RAID_CATEGORIES) map.set(cat.key, []);
    map.set("__none__", []);
    for (const item of visibleItems) {
      if (hideDone && item.columnKey === "done") continue;
      const cat = categorize(item);
      map.get(cat ?? "__none__")!.push(item);
    }
    return map;
  }, [visibleItems, hideDone]);

  const totalShown = useMemo(
    () =>
      Array.from(grouped.values()).reduce((sum, list) => sum + list.length, 0),
    [grouped],
  );

  if (loading) return <RaidViewSkeleton />;

  if (load.fatal) {
    if (load.fetching) return <RaidViewSkeleton />;
    return (
      <LoadError
        title="Failed to load RAID log"
        description={loadErrorMessage(load.fatalError)}
        onRetry={load.retry}
      />
    );
  }

  // What this board can DO, handed to whichever filter surface renders below
  // as its `actions` slot rather than drawn as a `<BoardToolbar>` band of its
  // own. That band's classes are identical to the filter bar's, so a board
  // carrying both drew the same band twice -- see ffe324aa and
  // kanban-board.one-band.test.tsx.
  const boardActions = (
    <>
  <BoardToolbarTitle icon={ShieldAlert}>RAID log</BoardToolbarTitle>
  <BoardToolbarMeta>
    {totalShown} item{totalShown === 1 ? "" : "s"}
  </BoardToolbarMeta>
  <BoardToolbarActions>
    <HideDoneToggle checked={hideDone} onChange={setHideDone} />
    <NewWorkItemButton
      ref={newIssueRef}
      orgId={orgId}
      projectId={projectId}
      projectKey={projectKey}
      boardId={boardId}
      // Seed a RAID category so a new entry defaults to a real category
      // instead of "Unclassified" (COSMOS-80). It arrives in the dialog's
      // Labels field, editable like any other label — a RAID category IS a
      // tag, so it needs no control of its own.
      initialLabels={[RAID_CATEGORIES[0].tag]}
      onCreated={() => qc.invalidateQueries({ queryKey: itemsKey })}
    />
  </BoardToolbarActions>
    </>
  );
  return (
    <div className="flex flex-col h-full">
      {boardQuery.enabled ? (
        <BoardQueryBar orgId={orgId} q={boardQuery} actions={boardActions} />
      ) : (
        <FilterBar
          filters={filters}
          onFilterChange={setFilters}
          members={membersQ.data ?? []}
          intervals={intervals}
          teams={teams}
          orgId={orgId}
          boardColumns={projectStatuses}
          actions={boardActions}
        />
      )}

      {items.length === 0 ? (
        /* The chrome above stays: a log with nothing in it is exactly when
           "New work item" matters most, and this branch used to be the one screen
           that hid it. Only the body changes. */
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={ShieldAlert}
            title="No items to triage"
            description="Risks, assumptions, issues, and dependencies you tag will show up here. Tag a work item risk, assumption, issue, or dependency to populate the RAID log."
          />
        </div>
      ) : (
      <BoardCreateMenu onCreate={(seed) => newIssueRef.current?.open(seed)}>
      {/* Columns — drag a card between them to (re)classify it. */}
      <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={handleDragEnd}>
      <div className="flex gap-3 overflow-x-auto scrollbar-x flex-1 p-4">
        {RAID_CATEGORIES.map((cat) => (
          <RaidColumn
            key={cat.key}
            categoryKey={cat.key}
            label={cat.columnLabel}
            color={cat.color}
            ink={cat.ink}
            items={grouped.get(cat.key) ?? []}
            projectKey={projectKey}
            memberById={memberById}
            onRecategorize={(item, next) =>
              retagMutation.mutate({
                itemId: item.id,
                tags: retag(item.tags, next),
              })
            }
            onOpen={setDetailId}
            isPending={retagMutation.isPending}
          />
        ))}
        <RaidColumn
          categoryKey={null}
          label="Unclassified"
          color={UNCLASSIFIED_COLOR}
          // The neutral Badge ink: readable on the --text-muted tint (badge-contrast.test.ts).
          ink="var(--status-neutral-text)"
          items={grouped.get("__none__") ?? []}
          projectKey={projectKey}
          memberById={memberById}
          onRecategorize={(item, next) =>
            retagMutation.mutate({
              itemId: item.id,
              tags: retag(item.tags, next),
            })
          }
          onOpen={setDetailId}
          isPending={retagMutation.isPending}
        />
      </div>
      </DndContext>
      </BoardCreateMenu>
      )}

      <BoardItemDetailSheet
        itemId={detailId}
        onOpenChange={(open) => !open && setDetailId(null)}
        orgId={orgId}
        projectId={projectId}
        boardId={boardId}
      />
    </div>
  );
}

interface RaidColumnProps {
  /** Current category of this column; `null` for Unclassified. */
  categoryKey: RaidKey | null;
  label: string;
  /** Column accent bar, dot and count-chip tint. */
  color: string;
  /** Count-chip text. */
  ink: string;
  items: WorkItem[];
  projectKey: string;
  memberById: Map<string, OrgMember>;
  onRecategorize: (item: WorkItem, next: RaidKey | null) => void;
  onOpen: (id: string) => void;
  isPending: boolean;
}

function RaidColumn({
  categoryKey,
  label,
  color,
  ink,
  items,
  projectKey,
  memberById,
  onRecategorize,
  onOpen,
  isPending,
}: RaidColumnProps) {
  // Each column is a drop target keyed by its RAID category ("__none__" for
  // Unclassified) — dropping a card here re-tags it into this category.
  const { setNodeRef, isOver } = useDroppable({ id: categoryKey ?? "__none__" });
  return (
    <div
      data-testid={`raid-col-${categoryKey ?? "none"}`}
      className={cn(
        "flex w-72 shrink-0 flex-col rounded-[var(--radius)] border bg-[var(--surface)] transition-colors",
        isOver ? "border-[var(--primary)] ring-1 ring-[var(--primary)]" : "border-[var(--border)]",
      )}
    >
      {/* Color accent bar */}
      <div
        className="h-1 rounded-t-[var(--radius)]"
        style={{ backgroundColor: color }}
      />

      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
            style={{ backgroundColor: color }}
            aria-hidden
          />
          <h3 className="text-sm font-medium text-[var(--text)]">{label}</h3>
        </div>
        <span
          className="inline-flex items-center justify-center rounded-full px-1.5 text-[11px] font-medium min-w-[20px] h-5"
          style={{
            backgroundColor: `color-mix(in oklab, ${color} 14%, transparent)`,
            color: ink,
          }}
        >
          {items.length}
        </span>
      </div>

      {/* Cards — this area is the column's drop zone. */}
      <div ref={setNodeRef} className="board-end-room flex-1 overflow-y-auto px-2 pb-2 space-y-2 min-h-[60px]">
        {items.map((item) => (
          <RaidCard
            key={item.id}
            item={item}
            currentCategory={categoryKey}
            projectKey={projectKey}
            assignee={
              item.assigneeId ? memberById.get(item.assigneeId) ?? null : null
            }
            onRecategorize={onRecategorize}
            onOpen={onOpen}
            isPending={isPending}
          />
        ))}

        {items.length === 0 && (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            Drop items here
          </div>
        )}
      </div>
    </div>
  );
}

interface RaidCardProps {
  item: WorkItem;
  currentCategory: RaidKey | null;
  projectKey: string;
  assignee: OrgMember | null;
  onRecategorize: (item: WorkItem, next: RaidKey | null) => void;
  onOpen: (id: string) => void;
  isPending: boolean;
}

function RaidCard({
  item,
  currentCategory,
  projectKey,
  assignee,
  onRecategorize,
  onOpen,
  isPending,
}: RaidCardProps) {
  const { setNodeRef, attributes, listeners, transform, isDragging } = useDraggable({
    id: item.id,
  });
  const dragStyle = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  const ticketLabel = projectKey
    ? `${projectKey}-${item.ticketNumber}`
    : `#${item.ticketNumber}`;

  // Highlight is owned by the card, not threaded down from the board: the ids
  // it needs are already on the work item, which is how `KanbanCard` does it.
  // Threading an `onHighlight` through RaidBoard -> RaidColumn -> RaidCard
  // would add two prop hops for no extra capability.
  const [highlightDraft, setHighlightDraft] = useState<string | null | undefined>(undefined);
  const highlight = highlightDraft === undefined ? item.highlight : highlightDraft;
  const highlightMutation = useOrgMutation<unknown, Error, string | null>({
    mutationFn: (next) =>
      jsonFetch(
        `/api/v1/orgs/${item.orgId}/projects/${item.projectId}/work-items/${item.id}`,
        { method: "PUT", body: JSON.stringify({ highlight: next }) },
      ),
    invalidate: [["work-items", item.projectId]],
    onError: (err) => {
      setHighlightDraft(undefined);
      notifyError(err, "Couldn't save the highlight.");
    },
  });

  const { can } = usePermissions();
  const canUpdate = can(Permission.ITEM_UPDATE);
  const canDelete = can(Permission.ITEM_DELETE);
  const orgSlug = useOrgSlug();
  const itemPath = `/api/v1/orgs/${item.orgId}/projects/${item.projectId}/work-items/${item.id}`;

  const [archivedDraft, setArchivedDraft] = useState<string | null | undefined>(undefined);
  const archivedAt = archivedDraft === undefined ? item.archivedAt : archivedDraft;
  const archiveMutation = useOrgMutation<unknown, Error, string | null>({
    mutationFn: (next) =>
      jsonFetch(itemPath, { method: "PUT", body: JSON.stringify({ archivedAt: next }) }),
    invalidate: [["work-items", item.projectId]],
    onError: (err) => {
      setArchivedDraft(undefined);
      notifyError(err, "Couldn't archive that item.");
    },
  });

  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteMutation = useOrgMutation<unknown, Error, void>({
    mutationFn: () => jsonFetch(itemPath, { method: "DELETE" }),
    invalidate: [["work-items", item.projectId]],
    onSuccess: () => setConfirmDelete(false),
    onError: (err) => notifyError(err, "Couldn't delete that item."),
  });

  // Gated like the Kanban card (COSMOS-210): Open and Copy link for anyone who
  // can see the card, every change behind ITEM_UPDATE, and Delete (with a
  // confirm) behind ITEM_DELETE. The menu used to offer Categorize, Clear and
  // Highlight to everyone, and had no way to open, link or delete the item.
  //
  // Selector: the 4 RAID categories (current one check-marked + disabled),
  // then a "Clear" action when the item currently sits in a RAID column.
  const menuGroups: ActionMenuGroup[] = [
    { items: [{ label: "Open", icon: PanelRightOpen, onClick: () => onOpen(item.id) }] },
    {
      label: "Categorize",
      items: !canUpdate ? [] : RAID_CATEGORIES.map((cat) => ({
        label: cat.label,
        icon: cat.key === currentCategory ? Check : (TagIcon as LucideIcon),
        disabled: cat.key === currentCategory || isPending,
        onClick: () => onRecategorize(item, cat.key),
      })),
    },
    {
      items:
        canUpdate && currentCategory !== null
          ? [
              {
                label: "Clear",
                disabled: isPending,
                onClick: () => onRecategorize(item, null),
              },
            ]
          : [],
    },
    highlightMenuGroup({
      current: highlight,
      canEdit: canUpdate,
      disabled: highlightMutation.isPending,
      onPick: (next) => {
        setHighlightDraft(next);
        highlightMutation.mutate(next);
      },
    }),
    {
      items: [
        ...copyLinkAction({ id: item.id, ticketKey: projectKey ? ticketLabel : null }, orgSlug),
        ...archiveAction({
          item: { id: item.id, archivedAt },
          canEdit: canUpdate,
          pending: archiveMutation.isPending,
          onToggle: (next) => {
            setArchivedDraft(next);
            archiveMutation.mutate(next);
          },
        }),
      ],
    },
    {
      items: canDelete
        ? [
            {
              label: "Delete",
              icon: Trash2,
              variant: "destructive" as const,
              onClick: () => setConfirmDelete(true),
            },
          ]
        : [],
    },
  ];

  return (
    <>
    {/* `group/action` on a box AROUND the menu: ActionMenu's ⋯ trigger is a
        sibling of the card, not inside it, so only an ancestor reveals it on
        hover. The box is also what drags, so the ⋯ moves with its card. */}
    <div
      ref={setNodeRef}
      style={dragStyle}
      className={cn("group/action relative", isDragging && "z-20")}
    >
    <ActionMenu groups={menuGroups} triggerClassName="absolute right-1.5 top-1.5 z-10">
      <div
        data-highlight={highlight ?? undefined}
        style={highlightStyle(highlight)}
        title={highlightLabel(highlight) ?? undefined}
        className={cn(
          "relative rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 transition-colors group-hover/action:border-[var(--primary)]/50",
          isDragging && "opacity-80 shadow-lg",
        )}
      >
        {/* pr-5 leaves room for the hover ⋯ menu button; pr-7 for its 32px
            touch size, always shown on a coarse pointer */}
        <div className="flex items-start gap-2 mb-2 pr-5 [@media(pointer:coarse)]:pr-7">
          {/* Drag handle — grab to move the card into another RAID column. */}
          <button
            type="button"
            aria-label="Drag to reclassify"
            className="mt-0.5 shrink-0 cursor-grab touch-none text-[var(--text-muted)] opacity-0 transition-opacity group-hover/action:opacity-100 active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>
          <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
            {ticketLabel}
          </span>
          <button
            type="button"
            onClick={() => onOpen(item.id)}
            className="flex-1 text-left text-sm font-medium leading-snug line-clamp-2 text-[var(--text)] hover:underline"
          >
            {item.title}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Priority chip */}
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[color-mix(in_oklab,var(--text-muted)_12%,transparent)] text-[var(--status-neutral-text)]">
              <span
                className={cn(
                  "inline-block h-1.5 w-1.5 rounded-full",
                  priorityDot[item.priority],
                )}
                aria-hidden
              />
              {priorityLabel[item.priority]}
            </span>

            {/* Status */}
            <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-[color-mix(in_oklab,var(--text-muted)_12%,transparent)] text-[var(--status-neutral-text)]">
              {prettifyStatus(item.columnKey)}
            </span>
          </div>

          {/* Assignee */}
          {assignee ? (
            <Avatar size="sm">
              {assignee.user?.avatarUrl && (
                <AvatarImage src={assignee.user.avatarUrl} />
              )}
              <AvatarFallback>
                {(assignee.user?.displayName ?? "?").charAt(0).toUpperCase()}
              </AvatarFallback>
            </Avatar>
          ) : (
            <span className="text-[10px] text-[var(--text-muted)]">
              Unassigned
            </span>
          )}
        </div>
      </div>
    </ActionMenu>
    </div>

    <DeleteWorkItemDialog
      open={confirmDelete}
      onCancel={() => setConfirmDelete(false)}
      onConfirm={() => deleteMutation.mutate()}
      pending={deleteMutation.isPending}
      ticketLabel={ticketLabel}
      title={item.title}
    />
    </>
  );
}

function RaidViewSkeleton() {
  return (
    <div className="flex flex-col h-full">
      <BoardToolbar>
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-5 w-16" />
      </BoardToolbar>
      <div className="flex gap-3 overflow-x-auto flex-1 p-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="w-72 shrink-0 space-y-3">
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-20 w-full rounded-lg" />
            {i < 3 && <Skeleton className="h-20 w-full rounded-lg" />}
          </div>
        ))}
      </div>
    </div>
  );
}
