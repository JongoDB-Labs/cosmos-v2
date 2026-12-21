"use client";

import { useEffect, useId, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useTeamLayout } from "@/components/projects/team-layout-context";
import { ALL_TEAMS } from "@/lib/teams/ceremony-team-scope";
import {
  boardHref,
  isSlotKey,
  slotBoard,
  slotForBoardType,
  type LayoutBoard,
  type SlotKey,
} from "@/lib/projects/team-layout";

/** The picker's help, shown when pointing at it (and under the team name in its tooltip). */
const PICKER_HELP = "Filters the five board tabs. It does not change who can see what.";
/** List labels may wrap anywhere, so a long name with no spaces still fits (USMCPO-88). */
const ITEM_TEXT = "min-w-0 whitespace-normal [overflow-wrap:anywhere]";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TeamPickerProps {
  /** `/${orgSlug}/projects/${projectKey}` */
  base: string;
  /** The same board list as the header (no `ownerId`). */
  boards: LayoutBoard[];
}

/** What the current URL is, as far as the picker cares. */
function readPage(pathname: string, base: string, boards: LayoutBoard[]) {
  const rest = pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : null;
  const slotMatch = rest?.match(/^\/slot\/([^/]+)$/);
  if (slotMatch && isSlotKey(slotMatch[1])) return { slotPage: slotMatch[1] as SlotKey, board: null, boardUrl: false };
  const boardMatch = rest?.match(/^\/boards\/([^/]+)$/);
  if (!boardMatch) return { slotPage: null, board: null, boardUrl: false };
  // The board page's own rule: slug, or id when the segment looks like a UUID.
  const seg = decodeURIComponent(boardMatch[1]);
  const board = boards.find((b) => b.slug === seg || (UUID_RE.test(seg) && b.id === seg)) ?? null;
  return { slotPage: null, board, boardUrl: true };
}

/**
 * Team picker for the Team layout header (USMCPO-58). Chooses which team's
 * boards the five slot tabs open. A view filter only: it never changes who can
 * see what.
 */
export function TeamPicker({ base, boards }: TeamPickerProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { teams, headerTeamId, setHeaderTeam } = useTeamLayout();
  const noteId = useId();
  // A slot href pushed by an earlier change that the URL has not reached yet.
  const pending = useRef<{ slot: SlotKey; href: string } | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [pathname]);

  const page = readPage(pathname, base, boards);
  const slotHref = (slot: SlotKey, teamId: string | null) => {
    const b = slotBoard(boards, slot, teamId);
    return b ? boardHref(base, b) : `${base}/slot/${slot}`;
  };

  /** The slot this page shows: a slot page, or a board some team value (or All teams) would open. */
  function pageSlot(): SlotKey | null {
    if (page.slotPage) return page.slotPage;
    const b = page.board;
    const slot = b ? slotForBoardType(b.type) : null;
    if (!b || !slot) return null;
    const values = [headerTeamId, null, ...teams.map((t) => t.id)];
    return values.some((v) => slotBoard(boards, slot, v)?.id === b.id) ? slot : null;
  }

  function onChange(value: string | null) {
    if (!value) return;
    const teamId = value === ALL_TEAMS ? null : value;
    const slot = pending.current?.slot ?? pageSlot();
    // State at once; the save runs in the queue and reverts on failure.
    void setHeaderTeam(teamId);
    if (!slot) return;
    const href = slotHref(slot, teamId);
    if (href !== (pending.current?.href ?? pathname)) {
      router.push(href);
      pending.current = { slot, href };
    }
  }

  const teamName = (id: string | null) => teams.find((t) => t.id === id)?.name ?? "another team";

  // Lock: only a board in the header's list, of a slot type, with its own team.
  const b = page.board;
  const slotOfBoard = b ? slotForBoardType(b.type) : null;
  const locked = b && slotOfBoard && b.teamId ? b : null;
  const fellBack =
    locked && slotOfBoard && slotBoard(boards, slotOfBoard, headerTeamId)?.id === locked.id && locked.teamId !== headerTeamId;
  const fallbackNote = fellBack
    ? headerTeamId
      ? `No board for ${teamName(headerTeamId)}; showing ${teamName(locked.teamId)}'s board`
      : `No shared board; showing ${teamName(locked.teamId)}'s board`
    : null;
  // The team filter is not used on other board types, feature pages, settings
  // or the builder. (A board URL the list does not hold: unknown, no note.)
  const unused = !page.slotPage && !slotOfBoard && !(page.boardUrl && !page.board);
  const labels: Record<string, string> = { [ALL_TEAMS]: "All teams", ...Object.fromEntries(teams.map((t) => [t.id, t.name])) };

  return (
    // Long team names must not push the tabs and the settings button out of
    // the header (#1511 review): the root is capped and every text truncates.
    // The layout's identity group is shrink-0 and shared with switch-off
    // projects, so the cap lives here, not there. A cut-off name can still be
    // read in full (USMCPO-88): the picked team's tooltip holds it, and the
    // list wraps it.
    <div
      data-testid="team-picker"
      className="flex min-w-0 max-w-sm items-center gap-2"
      title={PICKER_HELP}
    >
      <Select
        items={labels}
        value={headerTeamId ?? ALL_TEAMS}
        onValueChange={(v) => onChange(v as string | null)}
      >
        <SelectTrigger
          size="sm"
          aria-label="Team"
          aria-describedby={unused ? noteId : undefined}
          className={cn("h-7 min-w-0 max-w-40 text-xs", unused && "opacity-60")}
        >
          <SelectValue className="min-w-0">
            {(v: string | null) => {
              const label = labels[v ?? ALL_TEAMS] ?? "";
              return (
                <span className="truncate" title={`${label}\n${PICKER_HELP}`}>
                  {label}
                </span>
              );
            }}
          </SelectValue>
        </SelectTrigger>
        {/* As wide as the longest name, up to a cap that fits a phone, and
            below the picker for every input: the shared default lays the
            picked item over the trigger, which base-ui already turns off for
            touch, and a wrapped name is taller than the trigger. */}
        <SelectContent
          alignItemWithTrigger={false}
          className="w-max min-w-(--anchor-width) max-w-[min(20rem,calc(100vw-2rem))]"
        >
          <SelectItem value={ALL_TEAMS}>
            <span className={ITEM_TEXT}>All teams</span>
          </SelectItem>
          {teams.map((t) => (
            <SelectItem key={t.id} value={t.id}>
              <span className={ITEM_TEXT}>{t.name}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {locked && (
        <span
          role="note"
          className="flex min-w-0 max-w-32 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
          aria-label={`This board belongs to ${teamName(locked.teamId)}`}
          title={teamName(locked.teamId)}
        >
          <Lock className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{teamName(locked.teamId)}</span>
        </span>
      )}
      {fallbackNote && (
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={fallbackNote}>
          {fallbackNote}
        </span>
      )}
      {unused && (
        <span id={noteId} className="min-w-0 truncate text-xs text-muted-foreground">
          Team filter not used on this page
        </span>
      )}
    </div>
  );
}
