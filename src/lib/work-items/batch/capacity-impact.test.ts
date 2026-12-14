import { describe, expect, it } from "vitest";
import { capacityImpact, type CapacityImpactInput } from "./capacity-impact";

const S1 = "00000000-0000-4000-8000-000000000001";
const S2 = "00000000-0000-4000-8000-000000000002";
const PI = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const ANN = "00000000-0000-4000-8000-00000000a001";
const BOB = "00000000-0000-4000-8000-00000000a002";
const CAT = "00000000-0000-4000-8000-00000000a003";
const GONE = "00000000-0000-4000-8000-00000000a009";
const RED = "00000000-0000-4000-8000-00000000f001";
const BLUE = "00000000-0000-4000-8000-00000000f002";
const FOREIGN_TEAM = "00000000-0000-4000-8000-00000000f999";

function input(over: Partial<CapacityImpactInput> = {}): CapacityImpactInput {
  return {
    projectId: "00000000-0000-4000-8000-0000000000cc",
    unit: "points",
    hasTemplate: true,
    piId: PI,
    sprints: [
      { id: S1, name: "Sprint 1", capacity: [{ userId: ANN, capacity: 10 }, { userId: BOB, capacity: 8 }] },
      { id: S2, name: "Sprint 2", capacity: [] },
    ],
    roster: {
      members: [{ userId: ANN, name: "Ann" }, { userId: BOB, name: "Bob" }, { userId: CAT, name: "Cat" }],
      teams: [
        { id: RED, name: "Red", memberUserIds: [ANN, BOB] },
        { id: BLUE, name: "Blue", memberUserIds: [BOB, CAT] },
      ],
    },
    existing: [],
    rows: [],
    ...over,
  };
}

const sprint = (r: ReturnType<typeof capacityImpact>, id: string) => r.sprints.find((s) => s.intervalId === id)!;
const person = (r: ReturnType<typeof capacityImpact>, id: string, userId: string) => sprint(r, id).people!.find((p) => p.userId === userId)!;
const team = (r: ReturnType<typeof capacityImpact>, id: string, teamId: string) => sprint(r, id).teams!.find((t) => t.teamId === teamId)!;

describe("capacityImpact", () => {
  it("each sprint's before and after count only its own items, for the same assignee in both", () => {
    const r = capacityImpact(input({
      existing: [
        { intervalId: S1, assigneeId: ANN, teamId: null, size: 3 },
        { intervalId: S2, assigneeId: ANN, teamId: null, size: 7 },
      ],
      rows: [
        { tempId: "a", intervalId: S1, assigneeIds: [ANN], storyPoints: 2 },
        { tempId: "b", intervalId: S2, assigneeIds: [ANN], storyPoints: 1 },
      ],
    }));
    expect(person(r, S1, ANN)).toMatchObject({ before: 3, added: 2, after: 5, capacity: 10, over: false });
    expect(person(r, S2, ANN)).toMatchObject({ before: 7, added: 1, after: 8, capacity: null, over: null });
    expect(sprint(r, S1).total).toMatchObject({ before: 3, added: 2, after: 5, capacity: 18 });
  });

  it("hours: a draft row's hours are sized as seconds, the way a commit writes them", () => {
    const r = capacityImpact(input({
      unit: "hours",
      existing: [{ intervalId: S1, assigneeId: ANN, teamId: null, size: 1.5 }],
      rows: [{ tempId: "a", intervalId: S1, assigneeIds: [ANN], estimateHours: 2.25, storyPoints: 99 }],
    }));
    expect(person(r, S1, ANN)).toMatchObject({ before: 1.5, added: 2.3, after: 3.8 });
  });

  it("capacity 0 with load is over; capacity not set is never over", () => {
    const r = capacityImpact(input({
      sprints: [{ id: S1, name: "Sprint 1", capacity: [{ userId: ANN, capacity: 0 }] }],
      rows: [
        { tempId: "a", intervalId: S1, assigneeIds: [ANN], storyPoints: 1 },
        { tempId: "b", intervalId: S1, assigneeIds: [BOB], storyPoints: 50 },
      ],
    }));
    expect(person(r, S1, ANN)).toMatchObject({ capacity: 0, over: true });
    expect(person(r, S1, BOB)).toMatchObject({ capacity: null, over: null });
  });

  it("totals are rounded before the over check", () => {
    const r = capacityImpact(input({
      unit: "hours",
      sprints: [{ id: S1, name: "Sprint 1", capacity: [{ userId: ANN, capacity: 1 }] }],
      existing: [{ intervalId: S1, assigneeId: ANN, teamId: null, size: 0.04 }, { intervalId: S1, assigneeId: ANN, teamId: null, size: 0.98 }],
    }));
    // 1.02 rounds to 1.0, which is not over 1.
    expect(person(r, S1, ANN)).toMatchObject({ before: 1, over: false });
  });

  it("teams: own team first, a shared assignee counts in both, a team from another project is no own team", () => {
    const r = capacityImpact(input({
      rows: [
        { tempId: "own", intervalId: S1, assigneeIds: [BOB], teamId: RED, storyPoints: 5 },
        { tempId: "both", intervalId: S1, assigneeIds: [BOB], storyPoints: 3 },
        { tempId: "foreign", intervalId: S1, assigneeIds: [CAT], teamId: FOREIGN_TEAM, storyPoints: 2 },
        { tempId: "none", intervalId: S1, storyPoints: 1 },
      ],
    }));
    expect(team(r, S1, RED)).toMatchObject({ added: 8, shared: true });
    expect(team(r, S1, BLUE)).toMatchObject({ added: 5, shared: true });
    expect(team(r, S1, "no_team")).toMatchObject({ added: 1 });
    expect(sprint(r, S1).teams!.map((t) => t.teamId)).not.toContain(FOREIGN_TEAM);
  });

  it("team capacity: all set, some set (k of n, no over), none set", () => {
    const r = capacityImpact(input({
      sprints: [{ id: S1, name: "Sprint 1", capacity: [{ userId: ANN, capacity: 4 }, { userId: BOB, capacity: 3 }] }],
      rows: [{ tempId: "a", intervalId: S1, assigneeIds: [CAT], storyPoints: 9 }],
    }));
    expect(team(r, S1, RED)).toMatchObject({ capacitySet: "all", setCount: 2, memberCount: 2, capacity: 7, over: false });
    // Blue: Bob set, Cat not. 9 > 3, but over can't be told.
    expect(team(r, S1, BLUE)).toMatchObject({ capacitySet: "some", setCount: 1, memberCount: 2, capacity: 3, over: null });
    const none = capacityImpact(input({ sprints: [{ id: S1, name: "Sprint 1", capacity: [] }] }));
    expect(team(none, S1, RED)).toMatchObject({ capacitySet: "none", capacity: null, over: null });
  });

  it("Not in this project and Unassigned buckets; people rows add up to the total", () => {
    const r = capacityImpact(input({
      sprints: [{ id: S1, name: "Sprint 1", capacity: [{ userId: ANN, capacity: 10 }, { userId: GONE, capacity: 6 }] }],
      existing: [
        { intervalId: S1, assigneeId: GONE, teamId: null, size: 4 },
        { intervalId: S1, assigneeId: null, teamId: null, size: 2 },
        { intervalId: S1, assigneeId: ANN, teamId: null, size: 1 },
      ],
    }));
    const outside = person(r, S1, "not_in_project");
    expect(outside).toMatchObject({ name: "Not in this project", before: 4, capacity: 6 });
    expect(person(r, S1, "unassigned")).toMatchObject({ before: 2, capacity: null, over: null });
    const people = sprint(r, S1).people!;
    expect(people.reduce((t, p) => t + p.before!, 0)).toBe(sprint(r, S1).total.before);
    expect(people.reduce((t, p) => t + (p.capacity ?? 0), 0)).toBe(sprint(r, S1).total.capacity);
    // A person outside the project is in no team.
    expect(team(r, S1, "no_team").before).toBe(6);
  });

  it("no template: no over or under anywhere", () => {
    const r = capacityImpact(input({ hasTemplate: false, rows: [{ tempId: "a", intervalId: S1, assigneeIds: [ANN], storyPoints: 50 }] }));
    expect(sprint(r, S1).total.over).toBeNull();
    expect(person(r, S1, ANN).over).toBeNull();
    expect(team(r, S1, RED).over).toBeNull();
    expect(r.hasTemplate).toBe(false);
  });

  it("not counted: on the PI itself, on an interval not kept, and a bad estimate", () => {
    const r = capacityImpact(input({
      rows: [
        { tempId: "pi", intervalId: PI, storyPoints: 3 },
        { tempId: "other", intervalId: OTHER, storyPoints: 3 },
        { tempId: "nosprint", storyPoints: 3 },
        { tempId: "neg", intervalId: S1, storyPoints: -1 },
        { tempId: "frac", intervalId: S1, storyPoints: 1.5 },
        { tempId: "big", intervalId: S1, storyPoints: 1001 },
        // Only the other unit's field: adds 0, in neither count.
        { tempId: "hours", intervalId: S1, estimateHours: 4 },
        { tempId: "ok", intervalId: S1, storyPoints: 2 },
      ],
    }));
    expect(r.notCountedOnPi).toBe(1);
    expect(r.notCounted).toBe(5);
    expect(sprint(r, S1).total.added).toBe(2);
  });

  it("existing load unavailable: before, after and over are null, never zero", () => {
    const r = capacityImpact(input({ existing: null, rows: [{ tempId: "a", intervalId: S1, assigneeIds: [ANN], storyPoints: 2 }] }));
    expect(r.loadUnavailable).toBe(true);
    expect(sprint(r, S1).total).toEqual({ before: null, added: 2, after: null, capacity: 18, over: null });
    expect(person(r, S1, ANN)).toMatchObject({ before: null, added: 2, after: null, over: null });
  });

  it("without project read access: one totals line per sprint, no people or teams", () => {
    const r = capacityImpact(input({
      roster: null,
      existing: [{ intervalId: S1, assigneeId: ANN, teamId: RED, size: 3 }],
      rows: [{ tempId: "a", intervalId: S1, assigneeIds: [ANN], teamId: RED, storyPoints: 2 }],
    }));
    expect(r.peopleUnavailable).toBe(true);
    expect(r.sprints).toHaveLength(2);
    for (const s of r.sprints) {
      expect(s.people).toBeUndefined();
      expect(s.teams).toBeUndefined();
    }
    expect(JSON.stringify(r)).not.toContain(ANN);
    expect(JSON.stringify(r)).not.toContain(RED);
    expect(sprint(r, S1).total).toMatchObject({ before: 3, added: 2, after: 5, capacity: 18 });
  });
});
