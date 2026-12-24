"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronDown, Eye, EyeOff, Plus, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActionMenu, type ActionMenuGroup, type ActionMenuItem } from "@/components/ui/action-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useBoardActions, type BoardActionItems } from "@/components/projects/board-actions";
import { useTeamLayout } from "@/components/projects/team-layout-context";
import { useCrumbTail } from "@/lib/navigation/crumb-tail-store";
import {
  layoutTabs,
  moreHiddenAfter,
  moreOrderAfterMove,
  NO_DEFAULTS,
  type LayoutBoard,
  type LayoutTabsInput,
  type MoreEntry,
} from "@/lib/projects/team-layout";

export interface TeamLayoutTabsProps {
  /** `/${orgSlug}/projects/${projectKey}` */
  base: string;
  orgId: string;
  projectId: string;
  /** The boards this viewer may open, without `ownerId`. */
  boards: LayoutBoard[];
  enabledFeatures: string[];
  featureTabLabels: Record<string, string>;
  canManageBoards: boolean;
  canCreateBoards: boolean;
  ownedBoardIds: string[];
}

const TAB = "relative flex items-center gap-1 px-2.5 py-2 text-sm font-medium transition-colors whitespace-nowrap";
const tone = (active: boolean) => (active ? "text-foreground" : "text-muted-foreground hover:text-foreground");
const Underline = () => <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary rounded-full" />;

function groupsOf(items: BoardActionItems): ActionMenuGroup[] {
  return [{ items: items.edit }, { items: items.destructive }];
}
const hasItems = (items: BoardActionItems) => items.edit.length + items.destructive.length > 0;

/** Where a board action was started, for where focus goes after its dialog. */
type LaunchFrom = "slot" | "arrange";

/**
 * The Team layout header (USMCPO-58): five board slots that follow the team
 * picker, Roadmap & Goals, More, then Members. Rendered in place of the old
 * strip when the project's switch is on.
 */
export function TeamLayoutTabs({
  base,
  orgId,
  projectId,
  boards,
  enabledFeatures,
  featureTabLabels,
  canManageBoards,
  canCreateBoards,
  ownedBoardIds,
}: TeamLayoutTabsProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { headerTeamId, layoutHiddenIds, layoutMoreOrder, setMoreLayout, writeTabPrefs } = useTeamLayout();
  const [arranging, setArranging] = useState(false);

  // The header never needs the landing href, so no default inputs.
  const input: LayoutTabsInput = {
    base,
    boards,
    enabledFeatures,
    featureTabLabels,
    headerTeamId,
    layoutHiddenIds,
    layoutMoreOrder,
    defaults: NO_DEFAULTS,
  };
  const lt = layoutTabs(input);

  // Focus after Rename/Delete (USMCPO-98 item 5). One useBoardActions serves
  // the slot "⋯" and every Arrange row, so the target is set at each launch and
  // resolved when the dialog closes. The dialogs are opened by code, with no
  // Dialog.Trigger, so base-ui's own default would be whatever had focus
  // before. Refs are only read or written in callbacks, never in render.
  const returnTo = useRef<LaunchFrom | "more">("slot");
  const closingForAction = useRef(false);
  const spotRef = useRef<HTMLDivElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const markLaunch = useCallback((from: LaunchFrom) => {
    returnTo.current = from;
    if (from === "arrange") closingForAction.current = true;
  }, []);
  // A confirmed delete closes its dialog first and navigates after
  // (board-actions.tsx handleDeleteBoard), so the old "⋯" may still be there
  // when focus is resolved and vanish right after: send focus to More instead.
  const focusMoreOnClose = useCallback(() => {
    returnTo.current = "more";
  }, []);
  const resolveFinalFocus = useCallback(() => {
    const slotBtn = spotRef.current?.querySelector("button") ?? null;
    const el = returnTo.current === "slot" ? slotBtn : moreBtn.current;
    return el?.isConnected ? el : (moreBtn.current ?? true);
  }, []);
  const openArrange = useCallback(() => {
    closingForAction.current = false;
    setArranging(true);
  }, []);
  const arrangeFinalFocus = useCallback(() => !closingForAction.current, []);

  const { itemsFor, dialogs } = useBoardActions({
    orgId,
    projectId,
    base,
    // The root resolves where to land now.
    onDeletedCurrent: () => {
      focusMoreOnClose();
      router.push(base);
    },
    finalFocus: resolveFinalFocus,
  });
  const gates = { canManageBoards, ownedBoardIds };

  const launch =
    (from: LaunchFrom) =>
    (it: ActionMenuItem): ActionMenuItem => {
      const run = it.onClick;
      if (!run) return it;
      return {
        ...it,
        onClick: () => {
          markLaunch(from);
          if (from === "arrange") setArranging(false);
          run();
        },
      };
    };
  const withLaunch = (items: BoardActionItems, from: LaunchFrom): BoardActionItems => ({
    edit: items.edit.map(launch(from)),
    destructive: items.destructive.map(launch(from)),
  });
  const arrangeItems = (entry: MoreEntry) => (entry.board ? withLaunch(itemsFor(entry.board, gates), "arrange") : null);

  // Breadcrumb tab names (item 1): exact hrefs of the five slots and of every
  // board in More, Hidden and Roadmap & Goals. Feature pages keep today's crumbs.
  // Slots are written last, so a slot label wins.
  const crumbMap = new Map<string, string>();
  for (const e of [...lt.more, ...lt.hidden, ...lt.roadmapBoards]) if (e.board) crumbMap.set(e.href, e.label);
  for (const slot of lt.slots) crumbMap.set(slot.href, slot.label);
  const crumbKey = JSON.stringify([...crumbMap].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const [crumbOwner] = useState(() => Symbol("crumbs"));
  // Keyed on the serialized pairs, so it republishes only when a label or an
  // href changes (a team switch, a board created, renamed or deleted).
  useEffect(() => {
    const labels = Object.fromEntries(JSON.parse(crumbKey) as [string, string][]);
    useCrumbTail.getState().publish({ owner: crumbOwner, labels });
  }, [crumbOwner, crumbKey]);
  // Runs on unmount and when Next hides this route (React Activity).
  useEffect(() => () => useCrumbTail.getState().clear(crumbOwner), [crumbOwner]);

  const isOn = (e: { href: string; prefix?: boolean }) =>
    e.prefix ? pathname === e.href || pathname.startsWith(`${e.href}/`) : pathname === e.href;

  function move(token: string, dir: "up" | "down") {
    const order = moreOrderAfterMove(input, token, dir);
    if (!order) return;
    setMoreLayout(layoutHiddenIds, order);
    void writeTabPrefs({ layoutMoreOrder: order });
  }
  function setHidden(token: string, hide: boolean) {
    const hidden = moreHiddenAfter(input, token, hide);
    setMoreLayout(hidden, layoutMoreOrder);
    void writeTabPrefs({ layoutHiddenIds: hidden });
  }

  const membersHref = `${base}/members`;
  const newBoardHref = `${base}/boards/new`;
  const moreActive = [...lt.more, ...lt.hidden].some(isOn);
  const rgActive = (lt.roadmapGoals?.links.some(isOn) ?? false) || lt.roadmapBoards.some(isOn);

  // The one fixed "⋯" (item 3): the active slot's board actions, or nothing.
  // Its space is kept on every page so the tabs after it never move.
  const activeSlot = lt.slots.find((s) => s.board && pathname === s.href) ?? null;
  const activeItems = activeSlot?.board ? itemsFor(activeSlot.board, gates) : null;

  return (
    // At least 240px (about three tabs) beside the name, scrolling inside;
    // with less room it wraps to its own line under the name (layout.tsx).
    <nav
      aria-label="Project tabs"
      className="flex min-w-[min(100%,240px)] flex-[1_1_240px] items-center gap-1 overflow-x-auto scrollbar-x"
    >
      {lt.slots.map((slot) => {
        const active = pathname === slot.href;
        return (
          <div key={slot.key} className="flex items-center">
            <Link href={slot.href} aria-current={active ? "page" : undefined} className={cn(TAB, tone(active))}>
              {slot.label}
              {active && <Underline />}
            </Link>
          </div>
        );
      })}
      <div
        ref={spotRef}
        data-testid="slot-actions"
        className="group/action flex w-7 shrink-0 items-center justify-center [@media(pointer:coarse)]:w-9"
      >
        {activeSlot?.board && activeItems && hasItems(activeItems) && (
          <ActionMenu
            key={activeSlot.board.id}
            groups={groupsOf(withLaunch(activeItems, "slot"))}
            triggerLabel={`Board actions for ${activeSlot.label}`}
            triggerClassName="opacity-70"
          >
            {null}
          </ActionMenu>
        )}
      </div>

      {lt.roadmapGoals && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button type="button" className={cn(TAB, tone(rgActive))}>
                Roadmap &amp; Goals
                <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                {rgActive && <Underline />}
              </button>
            }
          />
          <DropdownMenuContent className="min-w-[180px]">
            {lt.roadmapGoals.links.map((l) => (
              <DropdownMenuLinkItem key={l.feature} render={<Link href={l.href} />}>
                {l.label}
              </DropdownMenuLinkItem>
            ))}
            {lt.roadmapBoards.length > 0 && (
              <>
                <DropdownMenuSeparator />
                {/* base-ui needs a Group around a GroupLabel. */}
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Boards</DropdownMenuLabel>
                  {lt.roadmapBoards.map((entry) => (
                    <DropdownMenuLinkItem key={entry.token} render={<Link href={entry.href} />}>
                      {entry.label}
                    </DropdownMenuLinkItem>
                  ))}
                </DropdownMenuGroup>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button ref={moreBtn} type="button" className={cn(TAB, tone(moreActive))}>
              More
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
              {moreActive && <Underline />}
            </button>
          }
        />
        <DropdownMenuContent className="min-w-[200px]">
          {lt.more.map((entry) => (
            <DropdownMenuLinkItem key={entry.token} render={<Link href={entry.href} />}>
              {entry.label}
            </DropdownMenuLinkItem>
          ))}
          {lt.more.length > 0 && <DropdownMenuSeparator />}
          {lt.hidden.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <EyeOff className="h-3.5 w-3.5" /> Hidden ({lt.hidden.length})
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {lt.hidden.map((entry) => (
                  <DropdownMenuItem key={entry.token} onClick={() => setHidden(entry.token, false)}>
                    <Eye className="h-3.5 w-3.5" /> Show {entry.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem onClick={openArrange}>Arrange More…</DropdownMenuItem>
          {canCreateBoards && (
            <DropdownMenuLinkItem render={<Link href={newBoardHref} />}>
              <Plus className="h-3.5 w-3.5" /> New board
            </DropdownMenuLinkItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Members: project-scoped access (project managers + org admins). */}
      <Link
        href={membersHref}
        aria-current={pathname === membersHref ? "page" : undefined}
        aria-label="Members"
        title="Members"
        className={cn(TAB, "ml-auto justify-center [@media(pointer:coarse)]:min-h-9 [@media(pointer:coarse)]:min-w-9", tone(pathname === membersHref))}
      >
        <Users className="h-3.5 w-3.5" aria-hidden />
        {pathname === membersHref && <Underline />}
      </Link>

      <Dialog open={arranging} onOpenChange={setArranging}>
        {/* Closing for an action moves no focus, so it cannot pull focus out of
            the rename input that opens at the same time. */}
        <DialogContent finalFocus={arrangeFinalFocus}>
          <DialogHeader>
            <DialogTitle>Arrange More</DialogTitle>
            <DialogDescription>
              {lt.roadmapBoards.length > 0
                ? "Order and hide the entries in your More menu. Roadmap boards sit in Roadmap & Goals. Only you see this."
                : "Order and hide the entries in your More menu. Only you see this."}
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1">
            {lt.more.map((entry, i) => (
              <li key={entry.token} className="flex items-center gap-1">
                <EntryLabel entry={entry} items={arrangeItems(entry)} />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${entry.label} up`}
                  disabled={i === 0}
                  onClick={() => move(entry.token, "up")}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${entry.label} down`}
                  disabled={i === lt.more.length - 1}
                  onClick={() => move(entry.token, "down")}
                >
                  <ArrowDown className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Hide ${entry.label}`} onClick={() => setHidden(entry.token, true)}>
                  <EyeOff className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
          {lt.roadmapBoards.length > 0 && (
            <>
              <p className="text-xs font-medium text-muted-foreground">In Roadmap &amp; Goals</p>
              <ul className="flex flex-col gap-1">
                {lt.roadmapBoards.map((entry) => (
                  <li key={entry.token} className="flex items-center gap-1">
                    <EntryLabel entry={entry} items={arrangeItems(entry)} />
                    <Button variant="ghost" size="icon-sm" aria-label={`Hide ${entry.label}`} onClick={() => setHidden(entry.token, true)}>
                      <EyeOff className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {lt.hidden.length > 0 && (
            <>
              <p className="text-xs font-medium text-muted-foreground">Hidden</p>
              <ul className="flex flex-col gap-1">
                {lt.hidden.map((entry) => (
                  <li key={entry.token} className="flex items-center gap-1">
                    <EntryLabel entry={entry} items={arrangeItems(entry)} />
                    <Button variant="ghost" size="icon-sm" aria-label={`Show ${entry.label}`} onClick={() => setHidden(entry.token, false)}>
                      <Eye className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </DialogContent>
      </Dialog>

      {dialogs}
    </nav>
  );
}

/** A row label in Arrange More; a board's carries its own actions kebab. */
function EntryLabel({ entry, items }: { entry: MoreEntry; items: BoardActionItems | null }) {
  const label = <span className="truncate text-sm">{entry.label}</span>;
  if (!items || !hasItems(items)) return <div className="flex min-w-0 flex-1 items-center">{label}</div>;
  return (
    <div className="group/action relative flex min-w-0 flex-1 items-center gap-1">
      <ActionMenu groups={groupsOf(items)} triggerLabel={`Board actions for ${entry.label}`} triggerClassName="opacity-70">
        {label}
      </ActionMenu>
    </div>
  );
}
