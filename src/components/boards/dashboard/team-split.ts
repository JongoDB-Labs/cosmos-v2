/**
 * Dashboard "By team" (USMCPO-58 1c): one bucket per project team plus
 * "No team", and each bucket's panel numbers.
 *
 * Pure, client-safe. Every number comes from the functions Combined uses
 * (`overviewRows`, `dashboardMetrics`, `workloadBuckets`), and an item lands in
 * team T's bucket exactly when `itemMatchesTeam(item, T.id)` is true — the rule
 * Combined's team step uses — so T's panel equals Combined with T picked.
 *
 * The buckets hold the Current sprint tab's scoped items (USMCPO-64): the
 * caller narrows to the tab's interval first, as it does for Combined, and
 * `active` is the tab's burndown interval.
 *
 * The burn-down series is NOT built here: it is one point per day (up to ~400)
 * and would make every render pay for every panel. Each mounted panel builds
 * its own from `sprintItems`, and only when `sprintSig` changes.
 */
import type { Interval, WorkItem } from "@/types/models";
import type { TeamLike } from "@/lib/teams/item-teams";
import type { WidgetMetricKey } from "@/lib/boards/widget-data";
import { dashboardMetrics, overviewRows, type OverviewRows, type SlippageStatus } from "./dashboard-derive";
import { workloadBuckets } from "./workload";

export const NO_TEAM_KEY = "none";
export const NO_TEAM_NAME = "No team";

export interface TeamBucket {
  /** "none" = No team, else "team:<id>". */
  key: string;
  name: string;
  items: WorkItem[];
}

export interface TeamSplit {
  buckets: TeamBucket[];
  /** True when an item names a team that is not in the list (By team is then not shown). */
  unknownTeam: boolean;
  unknownIds: string[];
}

/**
 * Bucket names that cannot clash with "No team": a real team called "No team"
 * becomes "No team (team)", then "No team (team 2)", … until it is unique.
 */
function bucketNames(teams: TeamLike[]): string[] {
  const used = new Set<string>([NO_TEAM_NAME, ...teams.map((t) => t.name)]);
  return teams.map((t) => {
    if (t.name !== NO_TEAM_NAME) return t.name;
    let candidate = `${NO_TEAM_NAME} (team)`;
    for (let n = 2; used.has(candidate); n += 1) candidate = `${NO_TEAM_NAME} (team ${n})`;
    used.add(candidate);
    return candidate;
  });
}

/**
 * One bucket per team in the order given (the teams route sorts by name), then
 * "No team" for every item that matches none of them. One pass.
 */
export function splitByTeam(
  items: WorkItem[],
  teams: TeamLike[],
  byUser: Map<string, TeamLike[]>,
): TeamSplit {
  const names = bucketNames(teams);
  const buckets: TeamBucket[] = teams.map((t, i) => ({ key: `team:${t.id}`, name: names[i], items: [] }));
  const byId = new Map(teams.map((t, i) => [t.id, buckets[i]]));
  const none: TeamBucket = { key: NO_TEAM_KEY, name: NO_TEAM_NAME, items: [] };
  const unknown = new Set<string>();

  for (const item of items) {
    if (item.teamId) {
      const own = byId.get(item.teamId);
      if (own) own.items.push(item);
      else {
        unknown.add(item.teamId);
        none.items.push(item);
      }
      continue;
    }
    let placed = false;
    if (item.assigneeId) {
      for (const t of byUser.get(item.assigneeId) ?? []) {
        const b = byId.get(t.id);
        if (!b) continue;
        b.items.push(item);
        placed = true;
      }
    }
    if (!placed) none.items.push(item);
  }

  return { buckets: [...buckets, none], unknownTeam: unknown.size > 0, unknownIds: [...unknown] };
}

export interface TeamPanelData extends TeamBucket {
  metrics: Record<WidgetMetricKey, number>;
  rows: OverviewRows;
  /** The bucket's items in the burn-down interval. */
  sprintItems: WorkItem[];
  /** One string per bucket: each sprint item's id, category and completedAt. */
  sprintSig: string;
  workload: Array<{ name: string; items: number }>;
}

export interface TeamPanelsInput {
  categories: Map<string, string>;
  lookup: ReadonlyMap<string, SlippageStatus>;
  /** The burn-down interval, picked once per pass (`defaultCeremonyInterval`). */
  active: Interval | null;
  memberMap: Map<string, string>;
  now: Date;
}

export function teamPanels(buckets: TeamBucket[], input: TeamPanelsInput): TeamPanelData[] {
  const { categories, lookup, active, memberMap, now } = input;
  return buckets.map((b) => {
    const sprintItems = active ? b.items.filter((i) => i.intervalId === active.id) : [];
    return {
      ...b,
      rows: overviewRows(b.items, categories, lookup, now),
      metrics: dashboardMetrics(b.items, categories, lookup, now),
      sprintItems,
      sprintSig: sprintItems
        .map((i) => `${i.id}:${categories.get(i.columnKey) ?? ""}:${i.completedAt ?? ""}`)
        .join("|"),
      workload: workloadBuckets(b.items, memberMap),
    };
  });
}

/**
 * One value-axis maximum per chart kind, so panels compare by eye. Burn-down:
 * the largest sprint scope (no point is above its scope). Each is at least 1.
 */
export function sharedMax(panels: TeamPanelData[]): { workload: number; burndown: number } {
  let workload = 1;
  let burndown = 1;
  for (const p of panels) {
    for (const w of p.workload) workload = Math.max(workload, w.items);
    burndown = Math.max(burndown, p.sprintItems.length);
  }
  return { workload, burndown };
}
