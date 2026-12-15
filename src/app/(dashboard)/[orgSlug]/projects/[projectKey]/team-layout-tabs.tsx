"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronDown, Eye, EyeOff, Plus, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActionMenu, type ActionMenuGroup } from "@/components/ui/action-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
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

const TAB = "relative flex items-center gap-1 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap";
const tone = (active: boolean) => (active ? "text-foreground" : "text-muted-foreground hover:text-foreground");
const Underline = () => <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary rounded-full" />;

function groupsOf(items: BoardActionItems): ActionMenuGroup[] {
  return [{ items: items.edit }, { items: items.destructive }];
}
const hasItems = (items: BoardActionItems) => items.edit.length + items.destructive.length > 0;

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

  const { itemsFor, dialogs } = useBoardActions({
    orgId,
    projectId,
    base,
    // The root resolves where to land now.
    onDeletedCurrent: () => router.push(base),
  });
  const gates = { canManageBoards, ownedBoardIds };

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
  const rgActive = lt.roadmapGoals?.links.some(isOn) ?? false;

  return (
    <nav aria-label="Project tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-x">
      {lt.slots.map((slot) => {
        const active = pathname === slot.href;
        const link = (
          <Link href={slot.href} aria-current={active ? "page" : undefined} className={cn(TAB, tone(active))}>
            {slot.label}
            {active && <Underline />}
          </Link>
        );
        const items = slot.board ? itemsFor(slot.board, gates) : null;
        if (!items || !hasItems(items)) return <div key={slot.key} className="flex items-center">{link}</div>;
        return (
          <div key={slot.key} className="group/action relative flex items-center">
            <ActionMenu groups={groupsOf(items)} triggerLabel={`Tab actions for ${slot.label}`} triggerClassName="opacity-70">
              {link}
            </ActionMenu>
          </div>
        );
      })}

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
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button type="button" className={cn(TAB, tone(moreActive))}>
              More
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
              {moreActive && <Underline />}
            </button>
          }
        />
        <DropdownMenuContent className="min-w-[200px]">
          {lt.more.map((entry) => (
            <MoreMenuEntry key={entry.token} entry={entry} items={entry.board ? itemsFor(entry.board, gates) : null} />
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
          <DropdownMenuItem onClick={() => setArranging(true)}>Arrange More…</DropdownMenuItem>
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
        className={cn(TAB, "ml-auto", tone(pathname === membersHref))}
      >
        <Users className="h-3.5 w-3.5" />
        Members
        {pathname === membersHref && <Underline />}
      </Link>

      <Dialog open={arranging} onOpenChange={setArranging}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Arrange More</DialogTitle>
            <DialogDescription>Order and hide the entries in your More menu. Only you see this.</DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1">
            {lt.more.map((entry, i) => (
              <li key={entry.token} className="flex items-center gap-1">
                <EntryLabel entry={entry} items={entry.board ? itemsFor(entry.board, gates) : null} />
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
          {lt.hidden.length > 0 && (
            <>
              <p className="text-xs font-medium text-muted-foreground">Hidden</p>
              <ul className="flex flex-col gap-1">
                {lt.hidden.map((entry) => (
                  <li key={entry.token} className="flex items-center gap-1">
                    <EntryLabel entry={entry} items={entry.board ? itemsFor(entry.board, gates) : null} />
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

/** One More entry: a real link, then (for a board with actions) a "<name> actions" submenu. */
function MoreMenuEntry({ entry, items }: { entry: MoreEntry; items: BoardActionItems | null }) {
  return (
    <>
      <DropdownMenuLinkItem render={<Link href={entry.href} />}>{entry.label}</DropdownMenuLinkItem>
      {items && hasItems(items) && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="pl-4 text-xs text-muted-foreground">{entry.label} actions</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {groupsOf(items)
              .filter((g) => g.items.length > 0)
              .map((g, gi) => (
                <DropdownMenuGroup key={gi}>
                  {gi > 0 && <DropdownMenuSeparator />}
                  {g.items.map((item) => (
                    <DropdownMenuItem key={item.label} variant={item.variant} disabled={item.disabled} onClick={item.onClick}>
                      {item.icon && <item.icon className="h-4 w-4" />}
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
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
