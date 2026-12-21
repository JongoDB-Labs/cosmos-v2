// @vitest-environment node
//
// USMCPO-58 1c: the By team split and its panel numbers. Every panel must
// equal what Combined shows with that team picked, so each number is checked
// against the function Combined calls, and the bucket rule against
// `itemMatchesTeam` itself.
import { describe, it, expect, vi, afterAll } from "vitest";
import type { Interval, WorkItem } from "@/types/models";
import type { StatusColumn } from "@/lib/boards/project-statuses";
import { itemMatchesTeam, teamsByUser, type TeamLike } from "@/lib/teams/item-teams";
import {
  activeBurndown,
  categoryMapOf,
  dashboardMetrics,
  overviewRows,
  slippageStatuses,
  slippedItems,
} from "./dashboard-derive";
import { workloadBuckets } from "./workload";
import { sharedMax, splitByTeam, teamPanels, type TeamPanelData } from "./team-split";

// Slippage is by local day: pin the zone so no result depends on the machine.
const tz = vi.hoisted(() => {
  const was = process.env.TZ;
  process.env.TZ = "UTC";
  return was;
});
afterAll(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

const NOW = new Date("2026-03-12T12:00:00.000Z");
const PAST = "2026-03-10T00:00:00.000Z";

const STATUSES: StatusColumn[] = [
  { key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
  { key: "doing", name: "Doing", category: "IN_PROGRESS", sortOrder: 1 },
  { key: "done", name: "Done", category: "DONE", sortOrder: 2 },
  { key: "dropped", name: "Dropped", category: "CANCELLED", sortOrder: 3 },
];
const CATEGORIES = categoryMapOf(STATUSES as never);
const LOOKUP = slippageStatuses(STATUSES, STATUSES);
const MEMBERS = new Map([
  ["u1", "Uma"],
  ["u2", "Ugo"],
  ["u3", "Ula"],
]);

let n = 0;
const item = (over: Partial<WorkItem>): WorkItem => {
  n += 1;
  return {
    id: `i${n}`,
    title: `Item ${n}`,
    ticketNumber: n,
    columnKey: "todo",
    priority: "MEDIUM",
    dueDate: null,
    completedAt: null,
    assigneeId: null,
    teamId: null,
    intervalId: null,
    ...over,
  } as WorkItem;
};

const TEAMS: TeamLike[] = [
  { id: "tA", name: "Alpha", members: [{ userId: "u1" }] },
  { id: "tB", name: "Bravo", members: [{ userId: "u1" }, { userId: "u2" }] },
];
const BY_USER = teamsByUser(TEAMS);
const SPRINT = {
  id: "S",
  number: 1,
  name: "S",
  intervalKind: "SPRINT",
  status: "ACTIVE",
  parentId: null,
  startDate: "2026-03-09T00:00:00.000Z",
  endDate: "2026-03-20T00:00:00.000Z",
} as Interval;

const MIXED = [
  item({ id: "own-a", teamId: "tA", columnKey: "done", intervalId: "S", completedAt: NOW.toISOString(), assigneeId: "u3" }),
  item({ id: "own-b", teamId: "tB", columnKey: "todo", dueDate: PAST, intervalId: "S" }),
  item({ id: "u1-free", assigneeId: "u1", columnKey: "doing", intervalId: "S" }),
  item({ id: "u2-free", assigneeId: "u2", columnKey: "done", dueDate: PAST, completedAt: NOW.toISOString() }),
  item({ id: "u3-free", assigneeId: "u3", columnKey: "doing", dueDate: PAST }),
  item({ id: "nobody", columnKey: "todo", intervalId: "S" }),
  item({ id: "dropped-late", teamId: "tA", columnKey: "dropped", dueDate: PAST }),
  item({ id: "unknown-status", teamId: "tB", columnKey: "mystery", dueDate: PAST }),
];

const ids = (list: WorkItem[]) => list.map((i) => i.id);
const input = (active: Interval | null = SPRINT) => ({
  categories: CATEGORIES,
  lookup: LOOKUP,
  active,
  memberMap: MEMBERS,
  now: NOW,
});

describe("splitByTeam", () => {
  const { buckets, unknownTeam } = splitByTeam(MIXED, TEAMS, BY_USER);
  const bucket = (key: string) => buckets.find((b) => b.key === key)!;

  it("orders the given teams, then No team", () => {
    expect(buckets.map((b) => [b.key, b.name])).toEqual([
      ["team:tA", "Alpha"],
      ["team:tB", "Bravo"],
      ["none", "No team"],
    ]);
    expect(unknownTeam).toBe(false);
  });

  it("puts an explicit-team item only in its team", () => {
    expect(ids(bucket("team:tA").items)).toContain("own-a");
    expect(ids(bucket("team:tB").items)).not.toContain("own-a");
    expect(ids(bucket("none").items)).not.toContain("own-a");
  });

  it("puts a team-less item in each of its assignee's teams", () => {
    expect(ids(bucket("team:tA").items)).toContain("u1-free");
    expect(ids(bucket("team:tB").items)).toContain("u1-free");
    expect(ids(bucket("team:tB").items)).toContain("u2-free");
    expect(ids(bucket("team:tA").items)).not.toContain("u2-free");
  });

  it("puts unassigned and team-less-assignee items in No team", () => {
    expect(ids(bucket("none").items)).toEqual(["u3-free", "nobody"]);
  });

  it("puts an item naming a team not in the list in No team and flags it", () => {
    const odd = item({ id: "odd", teamId: "tZ" });
    const split = splitByTeam([odd], TEAMS, BY_USER);
    expect(ids(split.buckets.at(-1)!.items)).toEqual(["odd"]);
    expect(split.unknownTeam).toBe(true);
  });

  it("matches itemMatchesTeam exactly, and leaves no item out", () => {
    const fixture = [...MIXED, item({ teamId: "tZ" }), item({ assigneeId: "ghost" })];
    const split = splitByTeam(fixture, TEAMS, BY_USER);
    for (const team of TEAMS) {
      const expected = fixture.filter((i) => itemMatchesTeam(i, team.id, BY_USER));
      expect(ids(split.buckets.find((b) => b.key === `team:${team.id}`)!.items)).toEqual(ids(expected));
    }
    const none = fixture.filter((i) => !TEAMS.some((t) => itemMatchesTeam(i, t.id, BY_USER)));
    expect(ids(split.buckets.at(-1)!.items)).toEqual(ids(none));
    for (const i of fixture) {
      expect(split.buckets.some((b) => b.items.includes(i)), i.id).toBe(true);
    }
  });

  it("renames a real team called No team so every bucket name is distinct", () => {
    const clash: TeamLike[] = [
      { id: "t1", name: "No team", members: [] },
      { id: "t2", name: "No team (team)", members: [] },
    ];
    const names = splitByTeam([], clash, new Map()).buckets.map((b) => b.name);
    expect(names).toEqual(["No team (team 2)", "No team (team)", "No team"]);
    expect(splitByTeam([], [clash[0]], new Map()).buckets.map((b) => b.name)).toEqual([
      "No team (team)",
      "No team",
    ]);
  });

  // USMCPO-76: the counter steps one at a time past every name taken.
  it("steps past each taken name: No team (team) and (team 2) taken → (team 3)", () => {
    const taken: TeamLike[] = [
      { id: "t1", name: "No team", members: [] },
      { id: "t2", name: "No team (team)", members: [] },
      { id: "t3", name: "No team (team 2)", members: [] },
    ];
    expect(splitByTeam([], taken, new Map()).buckets.map((b) => b.name)).toEqual([
      "No team (team 3)",
      "No team (team)",
      "No team (team 2)",
      "No team",
    ]);
  });

  it("two teams named No team get two different names", () => {
    const twins: TeamLike[] = [
      { id: "t1", name: "No team", members: [] },
      { id: "t2", name: "No team", members: [] },
    ];
    expect(splitByTeam([], twins, new Map()).buckets.map((b) => b.name)).toEqual([
      "No team (team)",
      "No team (team 2)",
      "No team",
    ]);
  });
});

describe("overviewRows and dashboardMetrics", () => {
  it("dashboardMetrics returns what it returned at the 1c base, and the four row lengths", () => {
    // Values from the pre-1c `dashboardMetrics` on this fixture: a done item
    // past its due day, a cancelled one, and one in a status the lookup does
    // not know (that one is late: nothing says it is resolved).
    const metrics = dashboardMetrics(MIXED, CATEGORIES, LOOKUP, NOW);
    expect(metrics).toEqual({ total: 8, completed: 2, inProgress: 2, overdue: 3 });
    const rows = overviewRows(MIXED, CATEGORIES, LOOKUP, NOW);
    expect(metrics).toEqual({
      total: rows.all.length,
      completed: rows.completed.length,
      inProgress: rows.inProgress.length,
      overdue: rows.overdue.length,
    });
    expect(ids(rows.overdue)).toEqual(["own-b", "u3-free", "unknown-status"]);
  });
});

describe("teamPanels", () => {
  const panels = teamPanels(splitByTeam(MIXED, TEAMS, BY_USER).buckets, input());

  it("gives each bucket the numbers Combined computes for that list", () => {
    for (const p of panels) {
      expect(p.metrics).toEqual(dashboardMetrics(p.items, CATEGORIES, LOOKUP, NOW));
      expect(p.workload).toEqual(workloadBuckets(p.items, MEMBERS));
      expect(ids(p.rows.overdue)).toEqual(ids(slippedItems(p.items, LOOKUP, NOW)));
      expect(p.metrics.total).toBe(p.rows.all.length);
      expect(p.metrics.completed).toBe(p.rows.completed.length);
      expect(p.metrics.inProgress).toBe(p.rows.inProgress.length);
      expect(p.metrics.overdue).toBe(p.rows.overdue.length);
    }
  });

  it("keeps exactly the bucket's items in the active interval as sprint items", () => {
    for (const p of panels) {
      expect(ids(p.sprintItems)).toEqual(ids(p.items.filter((i) => i.intervalId === "S")));
    }
    expect(teamPanels(splitByTeam(MIXED, TEAMS, BY_USER).buckets, input(null)).every((p) => p.sprintItems.length === 0)).toBe(true);
  });

  it("changes sprintSig when a sprint item's category or completedAt changes, and not otherwise", () => {
    const sig = (list: WorkItem[]) => teamPanels([{ key: "k", name: "K", items: list }], input())[0].sprintSig;
    const a = item({ id: "s1", intervalId: "S", columnKey: "todo" });
    const base = sig([a]);
    expect(sig([{ ...a, columnKey: "done" }])).not.toBe(base);
    expect(sig([{ ...a, completedAt: NOW.toISOString() }])).not.toBe(base);
    expect(sig([{ ...a, title: "renamed", priority: "HIGH", dueDate: PAST }])).toBe(base);
    // Same category, different status key: the series cannot change.
    const cats = new Map(CATEGORIES).set("todo2", "TODO");
    const sig2 = teamPanels([{ key: "k", name: "K", items: [{ ...a, columnKey: "todo2" }] }], { ...input(), categories: cats })[0].sprintSig;
    expect(sig2).toBe(base);
    // An item outside the sprint does not count.
    expect(sig([a, item({ intervalId: null, columnKey: "done" })])).toBe(base);
  });
});

describe("sharedMax", () => {
  it("is the largest workload bar and the largest sprint scope across panels", () => {
    const panels = teamPanels(splitByTeam(MIXED, TEAMS, BY_USER).buckets, input());
    const max = sharedMax(panels);
    expect(max.workload).toBe(Math.max(...panels.flatMap((p) => p.workload.map((w) => w.items))));
    expect(max.burndown).toBe(Math.max(...panels.map((p) => p.sprintItems.length)));
    expect(max.burndown).toBe(2); // Alpha: own-a, u1-free; Bravo: own-b, u1-free; No team: nobody
  });

  it("is 1 when every panel is empty", () => {
    expect(sharedMax(teamPanels(splitByTeam([], TEAMS, BY_USER).buckets, input()))).toEqual({
      workload: 1,
      burndown: 1,
    });
    expect(sharedMax([])).toEqual({ workload: 1, burndown: 1 });
  });

  it("no panel's burn-down point is above the shared maximum (random fixtures)", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const cols = ["todo", "doing", "done"];
    for (let round = 0; round < 20; round += 1) {
      const list = Array.from({ length: 40 }, () =>
        item({
          teamId: rand() < 0.3 ? (rand() < 0.5 ? "tA" : "tB") : null,
          assigneeId: rand() < 0.7 ? `u${1 + Math.floor(rand() * 3)}` : null,
          columnKey: cols[Math.floor(rand() * 3)],
          intervalId: rand() < 0.6 ? "S" : null,
          completedAt: rand() < 0.4 ? `2026-03-${String(9 + Math.floor(rand() * 4)).padStart(2, "0")}T10:00:00.000Z` : null,
        }),
      );
      const panels: TeamPanelData[] = teamPanels(splitByTeam(list, TEAMS, BY_USER).buckets, input());
      const { burndown } = sharedMax(panels);
      for (const p of panels) {
        for (const pt of activeBurndown(p.sprintItems, [SPRINT], CATEGORIES, NOW)) {
          expect(pt.ideal).toBeLessThanOrEqual(burndown);
          expect(pt.actual).toBeLessThanOrEqual(burndown);
        }
      }
    }
  });
});

describe("cost stays linear", () => {
  // Counted, not timed: a wall-clock bound flakes on a busy CI box, while a
  // lookup count catches the thing the bound was for (a quadratic loop, or a
  // per-panel pass over every item) on every machine.
  class CountingMap<K, V> extends Map<K, V> {
    gets = 0;
    override get(key: K) {
      this.gets += 1;
      return super.get(key);
    }
  }

  it("2,000 items, 30 teams, overlapping members, a 401-day sprint holding half", () => {
    const teams: TeamLike[] = Array.from({ length: 30 }, (_, t) => ({
      id: `t${t}`,
      name: `Team ${String(t).padStart(2, "0")}`,
      // Users u0..u59; each user is on two or three teams.
      members: Array.from({ length: 5 }, (_, k) => ({ userId: `u${(t * 2 + k) % 60}` })),
    }));
    const long = { ...SPRINT, endDate: "2027-04-14T00:00:00.000Z" } as Interval;
    const items = Array.from({ length: 2000 }, (_, k) =>
      item({
        teamId: k % 4 === 0 ? `t${k % 30}` : null,
        assigneeId: k % 5 === 0 ? null : `u${k % 60}`,
        columnKey: ["todo", "doing", "done"][k % 3],
        intervalId: k % 2 === 0 ? "S" : null,
        dueDate: k % 7 === 0 ? PAST : null,
      }),
    );
    const byUser = new CountingMap(teamsByUser(teams));
    const categories = new CountingMap(CATEGORIES);
    const lookup = new CountingMap(LOOKUP);
    const members = new CountingMap(MEMBERS);

    const split = splitByTeam(items, teams, byUser);
    const entries = split.buckets.reduce((s, b) => s + b.items.length, 0);
    const maxTeamsPerUser = Math.max(...[...byUser.values()].map((l) => l.length));
    teamPanels(split.buckets, { categories, lookup, active: long, memberMap: members, now: NOW });

    expect(byUser.gets).toBeLessThanOrEqual(items.length);
    expect(entries).toBeLessThanOrEqual(items.length * maxTeamsPerUser);
    // overviewRows twice (rows + metrics) and the sprint signature: ≤ 3 per entry.
    expect(categories.gets).toBeLessThanOrEqual(entries * 3);
    expect(lookup.gets).toBeLessThanOrEqual(entries * 2);
    expect(members.gets).toBeLessThanOrEqual(entries);
  });
});
