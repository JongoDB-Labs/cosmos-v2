"use client";

import { useCallback, useMemo, type Dispatch, type SetStateAction } from "react";
import { useEffectiveTeam } from "@/components/projects/team-layout-context";
import type { EffectiveTeam } from "@/lib/projects/team-layout";
import { itemMatchesTeam, type TeamLike, type TeamOwned } from "@/lib/teams/item-teams";

/**
 * Team layout's team step for a board view (USMCPO-58 1b-ii, plan §12).
 *
 * When the effective team is active (switch on, a board of one of the five slot
 * types), the header's team replaces the FilterBar's team: the view filters
 * with `teamId: null`, the FilterBar shows no Team control and gets
 * `teamId: null` (so "More filters" and "Clear" do not count it), and any
 * change from the FilterBar keeps the stored team value. The stored value and
 * `?team=` are left alone and apply again once the step is inactive.
 *
 * Inactive: everything passes through unchanged, so today's code runs.
 */
export function useTeamStep<F extends { teamId: string | null }>(
  filters: F,
  setFilters: Dispatch<SetStateAction<F>>,
): {
  eff: EffectiveTeam;
  /** Filters the view and the FilterBar use. */
  barFilters: F;
  /** FilterBar `onFilterChange`. */
  onBarChange: (next: F) => void;
  /** FilterBar `hideTeamControl`. */
  hideTeamControl: boolean;
} {
  const eff = useEffectiveTeam();
  // Stable while `filters` / `setFilters` are, so the view's memos keyed on
  // them are not rebuilt every render (USMCPO-87). Above the early return:
  // switching Team layout must not change the number of hooks.
  const stepFilters = useMemo(() => ({ ...filters, teamId: null }), [filters]);
  const stepChange = useCallback(
    (next: F) => setFilters((prev) => ({ ...next, teamId: prev.teamId })),
    [setFilters],
  );
  if (!eff.active) {
    return { eff, barFilters: filters, onBarChange: setFilters, hideTeamControl: false };
  }
  return { eff, barFilters: stepFilters, onBarChange: stepChange, hideTeamControl: true };
}

/** Does `item` survive the team step? Inactive or All teams keeps everything. */
export function passesTeamStep(
  eff: EffectiveTeam,
  item: TeamOwned,
  teamsByUserId: Map<string, TeamLike[]>,
): boolean {
  return !eff.active || itemMatchesTeam(item, eff.teamId, teamsByUserId);
}

/** The team a new item should start in: the effective team when one is picked. */
export function newItemTeamId(eff: EffectiveTeam): string | undefined {
  return eff.active && eff.teamId ? eff.teamId : undefined;
}
