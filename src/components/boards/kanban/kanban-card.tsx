"use client";

import { useMemo, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Pencil, Check, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { activateOnKey } from "@/lib/a11y/keyboard";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { ActionMenu, type ActionMenuGroup } from "@/components/ui/action-menu";
import { DeleteWorkItemDialog } from "@/components/work-items/delete-work-item-dialog";
import { usePermissions } from "@/components/providers/permissions-provider";
import { Permission } from "@/lib/rbac/permissions";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { notifyError } from "@/lib/errors/notify";
import { highlightMenuGroup } from "@/lib/work-items/highlight-menu";
import { archiveAction, copyLinkAction } from "@/lib/work-items/item-actions";
import { useOrgSlug } from "@/lib/query/keys";
import { highlightLabel, highlightStyle, type WorkItemHighlight } from "@/lib/work-items/highlights";
import type { WorkItem, OrgMember } from "@/types/models";
import type { StandupItem } from "@/lib/boards/standup";

interface KanbanCardProps {
  item: WorkItem;
  onClick: (item: WorkItem) => void;
  members: OrgMember[];
  /** Bulk-select mode: the card becomes a checkbox toggle (drag disabled). */
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  /** Ctrl/Cmd-click a card (when NOT already in select mode) → enter select
   *  mode with this card selected (FR: "hold ctrl/cmd to select cards"). */
  onCtrlSelect?: (id: string) => void;
  /** Shift-click a card → select the contiguous range from the anchor to this
   *  card (enters select mode if needed). COSMOS-39. */
  onRangeSelect?: (id: string) => void;
  /** The title's heading level: one below its column's (3 on a flat board, 4 in a swimlane). */
  headingLevel?: 3 | 4;
  /**
   * Stand-up (USMCPO-58 1d): this card's entry in the summary. Absent on every
   * board but a Sprint board in stand-up mode, and while it loads.
   */
  standup?: StandupItem;
  /** The last working day's short weekday ("Fri"), for "Done since Fri". */
  standupDay?: string;
}

type Priority = WorkItem["priority"];

const priorityDot: Record<string, string> = {
  CRITICAL: "bg-red-500",
  HIGH: "bg-orange-500",
  MEDIUM: "bg-yellow-500",
  LOW: "bg-green-500",
};

// Highest → lowest, matching the Prisma `Priority` enum.
const PRIORITIES: Priority[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

const priorityLabel: Record<Priority, string> = {
  CRITICAL: "Critical",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
};

export function KanbanCard({
  item,
  onClick,
  members,
  selectMode = false,
  selected = false,
  onToggleSelect,
  onCtrlSelect,
  onRangeSelect,
  headingLevel = 3,
  standup,
  standupDay,
}: KanbanCardProps) {
  const Title = headingLevel === 4 ? "h4" : "h3";
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const { can } = usePermissions();

  const [confirmDelete, setConfirmDelete] = useState(false);

  const basePath = `/api/v1/orgs/${item.orgId}/projects/${item.projectId}/work-items/${item.id}`;

  // Invalidate the project's work-items cache so React-Query-backed board
  // views (table, timeline, dashboard) re-fetch. The kanban board itself
  // holds items in local state, so it picks up changes on its next mount.
  const invalidate = useMemo(() => [["work-items", item.projectId]], [item.projectId]);

  const priorityMutation = useOrgMutation<unknown, Error, Priority>({
    mutationFn: (priority) =>
      jsonFetch(basePath, {
        method: "PUT",
        body: JSON.stringify({ priority }),
      }),
    invalidate,
  });

  // Optimistic locally so the border paints on the click, not on the round
  // trip: this board holds items in local state (see `invalidate` above), so a
  // cache invalidation alone would not repaint the card until its next mount.
  const [highlightDraft, setHighlightDraft] = useState<string | null | undefined>(undefined);
  const highlight = highlightDraft === undefined ? item.highlight : highlightDraft;

  const highlightMutation = useOrgMutation<unknown, Error, WorkItemHighlight | null>({
    mutationFn: (next) =>
      jsonFetch(basePath, { method: "PUT", body: JSON.stringify({ highlight: next }) }),
    invalidate,
    // Put the item's own value back on failure, so a rejected save does not
    // leave a border the server never stored.
    //
    // `notifyError` is called explicitly: `useOrgMutation` only applies its
    // default error toast when the caller passes NO onError, so a bare rollback
    // here would roll the border back silently and the user would just see
    // their click do nothing.
    onError: (err) => {
      setHighlightDraft(undefined);
      notifyError(err, "Couldn't save the highlight.");
    },
  });

  const orgSlug = useOrgSlug();
  const [archivedDraft, setArchivedDraft] = useState<string | null | undefined>(undefined);
  const archivedAt = archivedDraft === undefined ? item.archivedAt : archivedDraft;

  const archiveMutation = useOrgMutation<unknown, Error, string | null>({
    mutationFn: (next) =>
      jsonFetch(basePath, { method: "PUT", body: JSON.stringify({ archivedAt: next }) }),
    invalidate,
    onError: (err) => {
      setArchivedDraft(undefined);
      notifyError(err, "Couldn't archive that item.");
    },
  });

  const deleteMutation = useOrgMutation<unknown, Error, void>({
    mutationFn: () => jsonFetch(basePath, { method: "DELETE" }),
    invalidate,
    onSuccess: () => setConfirmDelete(false),
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const assignee = item.assigneeId
    ? members.find((m) => m.userId === item.assigneeId)
    : null;

  const projectKey =
    (item.customFields?.projectKey as string | undefined) ??
    ((item as unknown as Record<string, unknown>).projectKey as
      | string
      | undefined) ??
    "";

  const ticketLabel = projectKey
    ? `${projectKey}-${item.ticketNumber}`
    : `#${item.ticketNumber}`;

  const menuGroups = useMemo<ActionMenuGroup[]>(() => {
    const canUpdate = can(Permission.ITEM_UPDATE);

    const editGroup: ActionMenuGroup = {
      items: [
        ...(canUpdate
          ? [
              {
                label: "Edit",
                icon: Pencil,
                onClick: () => onClick(item),
              },
            ]
          : []),
      ],
    };

    // Priority is a non-destructive update, so render the four levels inline
    // as a labeled group instead of a confirmation dialog. The current
    // priority is disabled and check-marked.
    const priorityGroup: ActionMenuGroup = {
      label: "Priority",
      items: canUpdate
        ? PRIORITIES.map((p) => ({
            label: priorityLabel[p],
            icon: p === item.priority ? Check : undefined,
            disabled: p === item.priority || priorityMutation.isPending,
            onClick: () => priorityMutation.mutate(p),
          }))
        : [],
    };

    const destructiveGroup: ActionMenuGroup = {
      items: can(Permission.ITEM_DELETE)
        ? [
            {
              label: "Delete",
              icon: Trash2,
              variant: "destructive" as const,
              onClick: () => setConfirmDelete(true),
            },
          ]
        : [],
    };

    const highlightGroup = highlightMenuGroup({
      current: highlight,
      canEdit: canUpdate,
      disabled: highlightMutation.isPending,
      onPick: (next) => {
        setHighlightDraft(next);
        highlightMutation.mutate(next);
      },
    });

    // Copy link and Archive. Copy link is ungated — a link to something you can
    // already see reveals nothing; Archive takes ITEM_UPDATE, the same bar as
    // any other edit on this card.
    const shareGroup: ActionMenuGroup = {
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
    };

    return [editGroup, priorityGroup, highlightGroup, shareGroup, destructiveGroup];
  }, [
    can, item, onClick, priorityMutation, highlight, highlightMutation,
    orgSlug, archivedAt, archiveMutation,
  ]);

  return (
    <>
      {/* `group/action` on a box AROUND the menu: ActionMenu's ⋯ trigger is a
          sibling of the card, not inside it, so only an ancestor reveals it on
          hover; the box also pins it over the card's corner. The box is what
          sorts (dnd-kit's node and transform), so the ⋯ moves with its card,
          as on RAID's cards. */}
      <div ref={setNodeRef} style={style} className="group/action relative">
      <ActionMenu groups={menuGroups} triggerClassName="absolute right-1.5 top-1.5 z-10">
      <div
        // Stable hook for driving a real drag in e2e. dnd-kit needs a genuine
        // pointer gesture, so there is no way to cover a drop without one.
        data-testid={`kanban-card-${item.id}`}
        data-column={item.columnKey}
        data-highlight={highlight ?? undefined}
        // The highlight's border/ring; the sort's transform is on the box around.
        style={highlightStyle(highlight)}
        // The border is the signal; the tooltip is what makes it decodable by
        // someone who wasn't in the meeting where the colours were agreed.
        title={highlightLabel(highlight) ?? undefined}
        {...attributes}
        // In select mode the card is a checkbox toggle, NOT a draggable — omit
        // the drag listeners so a tap selects instead of starting a drag. The
        // sensors only activate from these listeners, so this alone disables drag.
        {...(selectMode ? {} : listeners)}
        // No aria-label: the card is named by what it shows, so its name is
        // the key, the title, the type, the points ("5 points") and the
        // assignee ("assigned to Ada Lovelace"), in that order. A label of "Open <key>: <title>" left out text the card
        // displays, which fails WCAG 2.5.3 Label in Name (axe
        // label-content-name-mismatch): "click Story" reached nothing by voice,
        // and a screen reader heard none of the chips. In select mode
        // aria-pressed says whether it is selected.
        // No KeyboardSensor is configured, so suppress dnd-kit's injected
        // "press space to pick up the draggable item" instruction — it is
        // non-functional and contradicts the Enter/Space-to-open behavior.
        aria-describedby={undefined}
        aria-pressed={selectMode ? selected : undefined}
        onClick={(e) => {
          // Shift-click always takes the range path (in or out of select mode)
          // so it never falls through to opening the detail sheet.
          if (e.shiftKey && onRangeSelect) return onRangeSelect(item.id);
          if (selectMode) return onToggleSelect?.(item.id);
          if ((e.metaKey || e.ctrlKey) && onCtrlSelect)
            return onCtrlSelect(item.id);
          onClick(item);
        }}
        // dnd-kit's attributes make the card focusable (role=button, tabIndex=0)
        // but no KeyboardSensor is configured, so Enter/Space are free to open
        // the detail. Placed after {...listeners} so it isn't overridden.
        onKeyDown={activateOnKey(() =>
          selectMode ? onToggleSelect?.(item.id) : onClick(item),
        )}
        data-archived={archivedAt ? "true" : undefined}
        className={cn(
          "relative rounded-lg border bg-card p-3 transition-colors",
          // An archived card is normally filtered out entirely; when a surface
          // deliberately shows one, it should not look like live work. It says
          // so with the "Archived item" badge below, not by fading (fading took
          // its text under 4.5:1; USMCPO-117 B).
          selectMode
            ? "cursor-pointer pl-8"
            : "cursor-grab active:cursor-grabbing",
          "group-hover/action:border-primary/50",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selected && "border-primary ring-2 ring-primary/40 bg-primary/5",
          isDragging && "opacity-50 shadow-lg ring-2 ring-primary/20"
        )}
      >
        {selectMode && (
          <span
            aria-hidden
            className={cn(
              "absolute left-2.5 top-3 flex h-4 w-4 items-center justify-center rounded border",
              selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-background",
            )}
          >
            {selected && <Check className="h-3 w-3" />}
          </span>
        )}
        {/* pr-5 leaves room for the hover ⋯ menu button; pr-7 for its 32px
            touch size, always shown on a coarse pointer */}
        <div className="flex items-start gap-2 mb-2 pr-5 [@media(pointer:coarse)]:pr-7">
          <span className="text-[11px] font-mono text-muted-foreground shrink-0">
            {ticketLabel}
          </span>
          <Title className="text-sm font-medium leading-snug line-clamp-2 flex-1">
            {item.title}
          </Title>
        </div>

        {standup && <StandupChips standup={standup} day={standupDay ?? ""} />}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* First in the wrapping row, so it never squeezes the title.
                "Archived item", not "Archived": an archived STATUS column is
                already headed "Archived" (kanban-column.tsx). */}
            {archivedAt && (
              <Badge variant="neutral" className="text-[10px]">
                Archived item
              </Badge>
            )}
            <span
              className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground"
            >
              {item.workItemType?.name ?? "Item"}
            </span>

            <span
              className={cn(
                "inline-block h-2 w-2 rounded-full shrink-0",
                priorityDot[item.priority] ?? priorityDot.MEDIUM
              )}
              title={item.priority}
            />

            {item.storyPoints != null && (
              <span className="inline-flex items-center justify-center rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {item.storyPoints}
                {/* The chip shows a bare number; the card's name says what it is. */}
                <span className="sr-only">{item.storyPoints === 1 ? " point" : " points"}</span>
              </span>
            )}
          </div>

          {assignee && (
            <div className="flex items-center -space-x-1.5">
              {/* The avatar is a picture of the person, so the card's name says
                  who in words and the avatar is hidden from it. Hidden whole,
                  not just its initial: an avatar with no text (its picture
                  loaded) is named by its tooltip, which would say the name
                  twice. The tooltip still shows on hover. */}
              <span className="sr-only">
                {assignee.user?.displayName ? `assigned to ${assignee.user.displayName}` : "assigned"}
              </span>
              <Avatar size="sm" title={assignee.user?.displayName} aria-hidden>
                {assignee.user?.avatarUrl && (
                  <AvatarImage src={assignee.user.avatarUrl} />
                )}
                <AvatarFallback>
                  {(assignee.user?.displayName ?? "?").charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              {/* Multi-assign: surface extra assignees as a +N chip. */}
              {(item.assignees?.length ?? 0) > 1 && (
                <MoreAssignees
                  count={(item.assignees?.length ?? 1) - 1}
                  others={item.assignees?.filter((a) => a.userId !== item.assigneeId) ?? []}
                />
              )}
            </div>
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

/**
 * The "+N" chip for the assignees after the first. It shows a bare number, so,
 * like the avatar beside it, it is hidden from the card's name and words take
 * its place: "1 more assignee: Bob", or "3 more assignees" when their names
 * are not loaded. The tooltip still lists them on hover.
 */
function MoreAssignees({ count, others }: { count: number; others: NonNullable<WorkItem["assignees"]> }) {
  const names = others.map((a) => a.user?.displayName).filter((n): n is string => !!n);
  const spoken = `${count} more ${count === 1 ? "assignee" : "assignees"}${names.length === count ? `: ${names.join(", ")}` : ""}`;
  return (
    <>
      <span className="sr-only">{spoken}</span>
      <span
        aria-hidden
        className="z-10 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium text-muted-foreground ring-1 ring-[var(--surface)]"
        title={others.map((a) => a.user?.displayName ?? "?").join(", ")}
      >
        +{count}
      </span>
    </>
  );
}

/**
 * Stand-up markers (USMCPO-58 1d): text chips for what changed since the last
 * working day. Text, so colour is never the only signal; no chip for a false,
 * zero or null value.
 */
function StandupChips({ standup, day }: { standup: StandupItem; day: string }) {
  const chips: string[] = [];
  if (standup.changes.includes("status")) chips.push("Status moved");
  if (standup.changes.includes("assignee")) chips.push("Reassigned");
  if (standup.changes.includes("sprint")) chips.push("Sprint changed");
  if (standup.movedToDone) chips.push(`Done since ${day}`);
  if (standup.newComments) chips.push(`${standup.newComments} new ${standup.newComments === 1 ? "comment" : "comments"}`);
  if (standup.blocked) chips.push("Blocked");
  if (chips.length === 0) return null;
  return (
    <ul className="mb-2 flex flex-wrap gap-1" data-testid="standup-markers">
      {chips.map((c) => (
        <li
          key={c}
          className={cn(
            "rounded border px-1.5 py-0.5 text-[10px] font-medium",
            c === "Blocked" ? "border-[var(--status-blocked-text)] text-[var(--status-blocked-text)]" : "text-muted-foreground",
          )}
        >
          {c}
        </li>
      ))}
    </ul>
  );
}
