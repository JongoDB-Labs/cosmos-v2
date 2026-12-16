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

  return (
    <div className="flex shrink-0 items-center gap-2" title="Filters the five board tabs. It does not change who can see what.">
      <Select
        items={{ [ALL_TEAMS]: "All teams", ...Object.fromEntries(teams.map((t) => [t.id, t.name])) }}
        value={headerTeamId ?? ALL_TEAMS}
        onValueChange={(v) => onChange(v as string | null)}
      >
        <SelectTrigger
          size="sm"
          aria-label="Team"
          aria-describedby={unused ? noteId : undefined}
          className={cn("h-7 text-xs", unused && "opacity-60")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_TEAMS}>All teams</SelectItem>
          {teams.map((t) => (
            <SelectItem key={t.id} value={t.id}>
              {t.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {locked && (
        <span
          role="note"
          className="flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
          aria-label={`This board belongs to ${teamName(locked.teamId)}`}
        >
          <Lock className="h-3 w-3" aria-hidden />
          {teamName(locked.teamId)}
        </span>
      )}
      {fallbackNote && <span className="text-xs text-muted-foreground">{fallbackNote}</span>}
      {unused && (
        <span id={noteId} className="text-xs text-muted-foreground">
          Team filter not used on this page
        </span>
      )}
    </div>
  );
}
