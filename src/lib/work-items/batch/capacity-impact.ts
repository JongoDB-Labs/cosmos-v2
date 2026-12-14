/**
 * The capacity view of a draft plan, as pure math: per sprint, per person and
 * per team, the load already there ("before"), the load the plan adds, the
 * load after, and the stored capacity.
 *
 * The route loads the data (`capacity.server.ts`); this module only groups and
 * adds, so every rule is unit-tested without a database.
 *
 * Load is every item in the sprint the caller can read, done or not, sized
 * with `itemSize`. Person load is by primary assignee. Team load is by
 * `itemTeamIds`: the item's own team, else every team of this project its
 * primary assignee is on, so one item can count for two teams ("shared").
 */
import { itemSize, type CapacityUnit } from "@/lib/intervals/sprint-planning";
import { itemTeamIds } from "@/lib/teams/item-teams";
import { BATCH_HOURS_MAX, BATCH_POINTS_MAX, type BatchRowDraft } from "@/lib/openapi/schemas/work-item-batch";

export interface CapacityNumbers {
  before: number | null;
  added: number;
  after: number | null;
  capacity: number | null;
  over: boolean | null;
}

export interface CapacityPersonRow extends CapacityNumbers {
  userId: string;
  name: string;
}

export interface CapacityTeamRow extends CapacityNumbers {
  teamId: string;
  name: string;
  shared: boolean;
  capacitySet: "all" | "some" | "none";
  setCount: number;
  memberCount: number;
}

export interface CapacitySprintView {
  intervalId: string;
  name: string;
  total: CapacityNumbers;
  people?: CapacityPersonRow[];
  teams?: CapacityTeamRow[];
}

export interface CapacityImpact {
  unit: CapacityUnit;
  hasTemplate: boolean;
  sprints: CapacitySprintView[];
  notCountedOnPi: number;
  notCounted: number;
  loadUnavailable: boolean;
  peopleUnavailable: boolean;
}

export interface CapacityImpactInput {
  /** The plan's project: its teams and items are all in it. */
  projectId: string;
  unit: CapacityUnit;
  /** False for a project with no template: capacity is stored in hours there, so no over / under. */
  hasTemplate: boolean;
  /** The draft's PI, only when it is a PI of this project. */
  piId: string | null;
  /** The kept sprints, in display order, each with its stored capacity rows. */
  sprints: { id: string; name: string; capacity: { userId: string; capacity: number }[] }[];
  /** Current project members and this project's teams; null without project read access. */
  roster: {
    members: { userId: string; name: string }[];
    teams: { id: string; name: string; memberUserIds: string[] }[];
  } | null;
  /** Existing items in the kept sprints; null when they could not be read. */
  existing: { intervalId: string; assigneeId: string | null; teamId: string | null; size: number }[] | null;
  rows: readonly BatchRowDraft[];
}

const NOT_IN_PROJECT = "not_in_project";
const UNASSIGNED = "unassigned";
const NO_TEAM = "no_team";

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The size a draft row adds, or null when its estimate in the plan's unit is missing or out of range. */
export function rowSize(row: BatchRowDraft, unit: CapacityUnit): number | null {
  if (unit === "points") {
    const p = row.storyPoints ?? null;
    if (p === null || !Number.isInteger(p) || p < 0 || p > BATCH_POINTS_MAX) return null;
    return itemSize({ storyPoints: p }, "points");
  }
  const h = row.estimateHours ?? null;
  if (h === null || !Number.isFinite(h) || h < 0 || h > BATCH_HOURS_MAX) return null;
  // As a commit writes it: seconds, rounded.
  return itemSize({ originalEstimate: Math.round(h * 3600) }, "hours");
}

const hasEstimate = (row: BatchRowDraft, unit: CapacityUnit) =>
  (unit === "points" ? row.storyPoints : row.estimateHours) != null;

interface Load {
  intervalId: string;
  assigneeId: string | null;
  teamId: string | null;
  size: number;
}

class Sum {
  before = 0;
  added = 0;
  add(kind: "before" | "added", n: number) {
    this[kind] += n;
  }
}

function numbers(sum: Sum | undefined, capacity: number | null, opts: { loadUnavailable: boolean; overKnown: boolean }): CapacityNumbers {
  const added = round1(sum?.added ?? 0);
  if (opts.loadUnavailable) return { before: null, added, after: null, capacity, over: null };
  const before = round1(sum?.before ?? 0);
  const after = round1(before + added);
  let over: boolean | null = null;
  if (opts.overKnown && capacity !== null) {
    // Not isOverCommitted, which says no for capacity 0: here 0 with any load is over.
    over = after > capacity;
  }
  return { before, added, after, capacity, over };
}

export function capacityImpact(input: CapacityImpactInput): CapacityImpact {
  const { unit, hasTemplate, roster } = input;
  const loadUnavailable = input.existing === null;
  const kept = new Set(input.sprints.map((s) => s.id));

  // Draft rows: what each adds, and the two "not counted" numbers.
  const added: Load[] = [];
  let notCountedOnPi = 0;
  let notCounted = 0;
  for (const row of input.rows) {
    const size = rowSize(row, unit);
    const intervalId = row.intervalId ?? null;
    if (intervalId && kept.has(intervalId) && size !== null) {
      added.push({ intervalId, assigneeId: row.assigneeIds?.[0] ?? null, teamId: row.teamId ?? null, size });
      continue;
    }
    if (!hasEstimate(row, unit)) continue;
    if (input.piId && intervalId === input.piId) notCountedOnPi += 1;
    else notCounted += 1;
  }

  const members = new Map((roster?.members ?? []).map((m) => [m.userId, m]));
  const teams = roster?.teams ?? [];
  const teamIds = new Set(teams.map((t) => t.id));
  // itemTeamIds' roster, limited to current members (a removed person is on no team).
  const rosters = new Map(
    teams.map((t) => [t.id, { projectId: input.projectId, userIds: t.memberUserIds.filter((u) => members.has(u)) }]),
  );
  const teamsOf = (l: Load): string[] =>
    // An own team outside this project counts as no own team.
    itemTeamIds({ projectId: input.projectId, assigneeId: l.assigneeId, teamId: l.teamId && teamIds.has(l.teamId) ? l.teamId : null }, rosters);

  const sprints: CapacitySprintView[] = input.sprints.map((s) => {
    const loads: [Load, "before" | "added"][] = [
      ...(input.existing ?? []).filter((e) => e.intervalId === s.id).map((e) => [e, "before"] as [Load, "before"]),
      ...added.filter((a) => a.intervalId === s.id).map((a) => [a, "added"] as [Load, "added"]),
    ];
    const capByUser = new Map<string, number>();
    for (const c of s.capacity) capByUser.set(c.userId, (capByUser.get(c.userId) ?? 0) + c.capacity);
    const capTotal = s.capacity.length ? round1(s.capacity.reduce((t, c) => t + c.capacity, 0)) : null;

    const total = new Sum();
    for (const [l, kind] of loads) total.add(kind, l.size);
    const view: CapacitySprintView = {
      intervalId: s.id,
      name: s.name,
      total: numbers(total, capTotal, { loadUnavailable, overKnown: hasTemplate }),
    };
    if (!roster) return view;

    // People: each member, then the two buckets.
    const byPerson = new Map<string, Sum>();
    const sumFor = (map: Map<string, Sum>, k: string) => map.get(k) ?? map.set(k, new Sum()).get(k)!;
    for (const [l, kind] of loads) {
      const who = !l.assigneeId ? UNASSIGNED : members.has(l.assigneeId) ? l.assigneeId : NOT_IN_PROJECT;
      sumFor(byPerson, who).add(kind, l.size);
    }
    let outsideCap: number | null = null;
    for (const [userId, cap] of capByUser) {
      if (!members.has(userId)) outsideCap = (outsideCap ?? 0) + cap;
    }
    const people: CapacityPersonRow[] = [...members.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((m) => {
        const cap = capByUser.get(m.userId);
        return { userId: m.userId, name: m.name, ...numbers(byPerson.get(m.userId), cap === undefined ? null : round1(cap), { loadUnavailable, overKnown: hasTemplate }) };
      });
    if (byPerson.has(NOT_IN_PROJECT) || outsideCap !== null) {
      people.push({
        userId: NOT_IN_PROJECT,
        name: "Not in this project",
        ...numbers(byPerson.get(NOT_IN_PROJECT), outsideCap === null ? null : round1(outsideCap), { loadUnavailable, overKnown: hasTemplate }),
      });
    }
    if (byPerson.has(UNASSIGNED)) {
      people.push({ userId: UNASSIGNED, name: "Unassigned", ...numbers(byPerson.get(UNASSIGNED), null, { loadUnavailable, overKnown: false }) });
    }
    view.people = people;

    // Teams: an item in two teams counts in both, marked shared.
    const byTeam = new Map<string, Sum>();
    const shared = new Set<string>();
    for (const [l, kind] of loads) {
      const ids = teamsOf(l);
      if (ids.length === 0) sumFor(byTeam, NO_TEAM).add(kind, l.size);
      for (const id of ids) {
        sumFor(byTeam, id).add(kind, l.size);
        if (ids.length > 1) shared.add(id);
      }
    }
    const teamRows: CapacityTeamRow[] = [...teams]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => {
        const current = rosters.get(t.id)!.userIds;
        const set = current.filter((u) => capByUser.has(u));
        const capacity = set.length ? round1(set.reduce((sum, u) => sum + capByUser.get(u)!, 0)) : null;
        const capacitySet = set.length === 0 ? "none" : set.length === current.length ? "all" : "some";
        return {
          teamId: t.id,
          name: t.name,
          shared: shared.has(t.id),
          capacitySet,
          setCount: set.length,
          memberCount: current.length,
          // Over only when every member's capacity is known.
          ...numbers(byTeam.get(t.id), capacity, { loadUnavailable, overKnown: hasTemplate && capacitySet === "all" }),
        };
      });
    if (byTeam.has(NO_TEAM)) {
      teamRows.push({
        teamId: NO_TEAM,
        name: "No team",
        shared: false,
        capacitySet: "none",
        setCount: 0,
        memberCount: 0,
        ...numbers(byTeam.get(NO_TEAM), null, { loadUnavailable, overKnown: false }),
      });
    }
    view.teams = teamRows;
    return view;
  });

  return { unit, hasTemplate, sprints, notCountedOnPi, notCounted, loadUnavailable, peopleUnavailable: !roster };
}
