import { describe, expect, it } from "vitest";
import {
  effectiveTeam,
  isPlainObject,
  isTeamLayout,
  layoutTabs,
  MAX_LAYOUT_TOKENS,
  moreHiddenAfter,
  moreOrderAfterMove,
  SLOT_BOARD_TYPE,
  SLOTS,
  slotBoard,
  type LayoutBoard,
  type LayoutTabsInput,
} from "./team-layout";

describe("isPlainObject", () => {
  it.each([
    [{}, true],
    [{ a: 1 }, true],
    [null, false],
    [[], false],
    ["x", false],
    [1, false],
    [undefined, false],
  ])("%j → %s", (v, want) => {
    expect(isPlainObject(v)).toBe(want);
  });
});

describe("isTeamLayout", () => {
  it.each([
    [null, false],
    [[], false],
    ["teamLayout", false],
    [{}, false],
    [{ teamLayout: false }, false],
    [{ teamLayout: "true" }, false],
    [{ teamLayout: 1 }, false],
    [{ teamLayout: true }, true],
  ])("settings %j → %s", (settings, want) => {
    expect(isTeamLayout({ settings })).toBe(want);
  });
});

// ── USMCPO-58 1b: the Team layout resolver ──────────────────────────────────

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";
const BASE = "/acme/projects/PROJ";

let n = 0;
function mk(type: string, teamId: string | null, over: Partial<LayoutBoard> = {}): LayoutBoard {
  n += 1;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return { id, name: `${type} ${teamId ?? "shared"} ${n}`, type, slug: `b-${n}`, teamId, sortOrder: n, ...over };
}
const href = (b: LayoutBoard) => `${BASE}/boards/${b.slug}`;

function input(over: Partial<LayoutTabsInput> = {}): LayoutTabsInput {
  return {
    base: BASE,
    boards: [],
    enabledFeatures: [],
    featureTabLabels: {},
    headerTeamId: null,
    layoutHiddenIds: [],
    layoutMoreOrder: [],
    defaults: { userDefaultTab: null, userDefaultBoardId: null, projectDefaultTab: null, projectDefaultBoardId: null },
    ...over,
  };
}

describe("slotBoard", () => {
  it.each(SLOTS)("%s: each header value picks its own board; All teams picks the shared one", (slot) => {
    const type = SLOT_BOARD_TYPE[slot];
    const a = mk(type, A);
    const b = mk(type, B);
    const shared = mk(type, null);
    const other = mk("KANBAN", null);
    const boards = [other, shared, b, a];
    expect(slotBoard(boards, slot, A)).toBe(a);
    expect(slotBoard(boards, slot, B)).toBe(b);
    expect(slotBoard(boards, slot, null)).toBe(shared);
    // A team with no board of its own gets the shared board.
    expect(slotBoard(boards, slot, C)).toBe(shared);
  });

  it("only a board locked to team A, header B: that board, as a fallback", () => {
    const a = mk("SCRUM", A);
    const lt = layoutTabs(input({ boards: [a], headerTeamId: B }));
    const sprint = lt.slots.find((s) => s.key === "sprint")!;
    expect(sprint.board).toBe(a);
    expect(sprint.fallback).toBe(true);
    expect(sprint.href).toBe(href(a));
    // The header's own board is not a fallback.
    expect(layoutTabs(input({ boards: [a], headerTeamId: A })).slots[1].fallback).toBe(false);
  });

  it("ties on sortOrder break by id", () => {
    const x = mk("SCRUM", null, { id: "00000000-0000-4000-8000-00000000000b", sortOrder: 5 });
    const y = mk("SCRUM", null, { id: "00000000-0000-4000-8000-00000000000a", sortOrder: 5 });
    const z = mk("SCRUM", null, { sortOrder: 9 });
    expect(slotBoard([z, x, y], "sprint", null)).toBe(y);
  });
});

describe("layoutTabs", () => {
  it("always gives five slots in order; a slot with no board opens its slot page", () => {
    const lt = layoutTabs(input());
    expect(lt.slots.map((s) => s.label)).toEqual(["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard"]);
    expect(lt.slots.map((s) => s.href)).toEqual(SLOTS.map((s) => `${BASE}/slot/${s}`));
  });

  it("no BOARD_READ (boards: []): five slot pages and the default is /slot/sprint", () => {
    const lt = layoutTabs(input({ boards: [], defaults: { userDefaultTab: "board:x", userDefaultBoardId: "y", projectDefaultTab: null, projectDefaultBoardId: null } }));
    expect(lt.slots.every((s) => s.board === null)).toBe(true);
    expect(lt.more).toEqual([]);
    expect(lt.defaultHref).toBe(`${BASE}/slot/sprint`);
  });

  it("a board hidden from the viewer (not in boards), named by the project default, appears nowhere", () => {
    const sprint = mk("SCRUM", null);
    const hiddenKanban = mk("KANBAN", C);
    const lt = layoutTabs(
      input({
        boards: [sprint],
        defaults: { userDefaultTab: null, userDefaultBoardId: null, projectDefaultTab: `board:${hiddenKanban.id}`, projectDefaultBoardId: null },
      }),
    );
    const everywhere = JSON.stringify(lt);
    expect(everywhere).not.toContain(hiddenKanban.id);
    expect(lt.defaultHref).toBe(href(sprint));
  });

  it("a board in layoutHiddenIds still fills its slot and is not in hidden", () => {
    const sprint = mk("SCRUM", null);
    const kanban = mk("KANBAN", null);
    const lt = layoutTabs(input({ boards: [sprint, kanban], layoutHiddenIds: [`board:${sprint.id}`, `board:${kanban.id}`] }));
    expect(lt.slots[1].board).toBe(sprint);
    expect(lt.hidden.map((e) => e.token)).toEqual([`board:${kanban.id}`]);
    expect(lt.more).toEqual([]);
  });

  it("More: boards not in a slot by sortOrder, then features in build order; saved order first; stale tokens ignored", () => {
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const sprint = mk("SCRUM", null);
    const lt = layoutTabs(
      input({
        boards: [k2, sprint, k1],
        enabledFeatures: ["files", "pm-dashboard", "kpi", "goal"],
        layoutMoreOrder: ["feature:kpi", "board:gone", `board:${k2.id}`, "feature:okr"],
      }),
    );
    expect(lt.more.map((e) => e.token)).toEqual([
      "feature:kpi",
      `board:${k2.id}`,
      `board:${k1.id}`,
      "feature:pm-dashboard",
      "feature:files",
    ]);
    expect(lt.more.find((e) => e.token === "feature:files")!.href).toBe(`${BASE}/files`);
  });

  it("moreSequence from empty prefs with one hidden entry lists visible and hidden in build order", () => {
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const lt = layoutTabs(input({ boards: [k1, k2], enabledFeatures: ["kpi"], layoutHiddenIds: [`board:${k1.id}`] }));
    expect(lt.moreSequence).toEqual([`board:${k1.id}`, `board:${k2.id}`, "feature:kpi"]);
    expect(lt.more.map((e) => e.token)).toEqual([`board:${k2.id}`, "feature:kpi"]);
  });

  it("Roadmap & Goals: present in order with labels from featureTabLabels; first link is its href; absent when none enabled", () => {
    const lt = layoutTabs(input({ enabledFeatures: ["milestone", "goal", "okr", "roadmap"], featureTabLabels: { goal: "Objectives" } }));
    expect(lt.roadmapGoals!.links.map((l) => l.label)).toEqual(["Roadmap", "OKRs", "Objectives", "Milestones"]);
    expect(lt.roadmapGoals!.href).toBe(`${BASE}/roadmap`);
    expect(layoutTabs(input({ enabledFeatures: ["kpi", "files"] })).roadmapGoals).toBeNull();
    // None of them is in More.
    expect(lt.more).toEqual([]);
  });

  it("Filters is in More only with the synthetic \"filters\" feature", () => {
    expect(layoutTabs(input({ enabledFeatures: [] })).more.map((e) => e.label)).not.toContain("Filters");
    expect(layoutTabs(input({ enabledFeatures: ["filters"] })).more.map((e) => e.label)).toEqual(["Filters"]);
  });

  describe("default href", () => {
    const sprintA = mk("SCRUM", A);
    const sprintB = mk("SCRUM", B);
    const kanban = mk("KANBAN", null);
    const boards = [sprintA, sprintB, kanban];
    const none = { userDefaultTab: null, userDefaultBoardId: null, projectDefaultTab: null, projectDefaultBoardId: null };
    const land = (defaults: Partial<LayoutTabsInput["defaults"]>, over: Partial<LayoutTabsInput> = {}) =>
      layoutTabs(input({ boards, headerTeamId: B, enabledFeatures: ["goal"], defaults: { ...none, ...defaults }, ...over })).defaultHref;

    it("a slot-type board default opens that slot's board for the header team, at each step", () => {
      expect(land({ userDefaultTab: `board:${sprintA.id}` })).toBe(href(sprintB));
      expect(land({ userDefaultBoardId: sprintA.id })).toBe(href(sprintB));
      expect(land({ projectDefaultTab: `board:${sprintA.id}` })).toBe(href(sprintB));
      expect(land({ projectDefaultBoardId: sprintA.id })).toBe(href(sprintB));
    });

    it("steps run in order: user tab, user board, project tab, project board", () => {
      expect(land({ userDefaultTab: "feature:goal", userDefaultBoardId: kanban.id })).toBe(`${BASE}/goals`);
      expect(land({ userDefaultBoardId: kanban.id, projectDefaultTab: "feature:goal" })).toBe(href(kanban));
      expect(land({ projectDefaultTab: "feature:goal", projectDefaultBoardId: kanban.id })).toBe(`${BASE}/goals`);
    });

    it("a KANBAN default opens that board", () => {
      expect(land({ projectDefaultTab: `board:${kanban.id}` })).toBe(href(kanban));
    });

    it("feature:interval goes to intervals", () => {
      expect(land({ userDefaultTab: "feature:interval" }, { enabledFeatures: ["interval"] })).toBe(`${BASE}/intervals`);
    });

    it("a disabled feature and stale ids fall through to the Sprint slot", () => {
      expect(
        land({ userDefaultTab: "feature:okr", userDefaultBoardId: "gone", projectDefaultTab: "board:gone", projectDefaultBoardId: "gone" }),
      ).toBe(href(sprintB));
      expect(land({ userDefaultTab: "nonsense" })).toBe(href(sprintB));
    });

    it("hiding does not invalidate a default", () => {
      expect(land({ userDefaultTab: `board:${kanban.id}` }, { layoutHiddenIds: [`board:${kanban.id}`] })).toBe(href(kanban));
    });
  });
});

describe("Arrange More writes", () => {
  it("the first move from empty prefs moves the entry", () => {
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const i = input({ boards: [k1, k2], enabledFeatures: ["kpi"] });
    expect(moreOrderAfterMove(i, `board:${k2.id}`, "up")).toEqual([`board:${k2.id}`, `board:${k1.id}`, "feature:kpi"]);
    expect(moreOrderAfterMove(i, `board:${k1.id}`, "up")).toBeNull();
    expect(moreOrderAfterMove(i, "feature:kpi", "down")).toBeNull();
  });

  it("a move swaps with the VISIBLE neighbour, keeping hidden tokens in place", () => {
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const k3 = mk("CALENDAR", null);
    const i = input({ boards: [k1, k2, k3], layoutHiddenIds: [`board:${k2.id}`] });
    expect(moreOrderAfterMove(i, `board:${k3.id}`, "up")).toEqual([`board:${k3.id}`, `board:${k2.id}`, `board:${k1.id}`]);
  });

  it("a move next to a board created since the last write works", () => {
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const fresh = mk("CALENDAR", null);
    const i = input({ boards: [k1, k2, fresh], layoutMoreOrder: [`board:${k2.id}`, `board:${k1.id}`] });
    expect(moreOrderAfterMove(i, `board:${fresh.id}`, "up")).toEqual([`board:${k2.id}`, `board:${fresh.id}`, `board:${k1.id}`]);
  });

  it("a saved token whose board fills a slot now keeps its saved index", () => {
    const sprintA = mk("SCRUM", A);
    const sprintB = mk("SCRUM", B);
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const saved = [`board:${k1.id}`, `board:${sprintB.id}`, `board:${k2.id}`, `board:${sprintA.id}`];
    // Header B: sprintB fills the slot, so it is not in More.
    const onB = input({ boards: [sprintA, sprintB, k1, k2], headerTeamId: B, layoutMoreOrder: saved });
    const written = moreOrderAfterMove(onB, `board:${k2.id}`, "up")!;
    expect(written).toEqual([`board:${k2.id}`, `board:${sprintB.id}`, `board:${k1.id}`, `board:${sprintA.id}`]);
    // Back on A: sprintB is in More at its saved place.
    const onA = layoutTabs({ ...onB, headerTeamId: A, layoutMoreOrder: written });
    expect(onA.more.map((e) => e.token)).toEqual([`board:${k2.id}`, `board:${sprintB.id}`, `board:${k1.id}`]);
  });

  it("drops dead tokens and caps the write at 2000", () => {
    const k1 = mk("KANBAN", null);
    const k2 = mk("TABLE", null);
    const stale = Array.from({ length: 2000 }, (_, x) => `board:stale-${x}`);
    const i = input({ boards: [k1, k2], layoutMoreOrder: stale });
    const written = moreOrderAfterMove(i, `board:${k2.id}`, "up")!;
    expect(written).toEqual([`board:${k2.id}`, `board:${k1.id}`]);

    const many = Array.from({ length: MAX_LAYOUT_TOKENS }, () => mk("KANBAN", null));
    const big = input({ boards: [...many, mk("TABLE", null)], layoutMoreOrder: many.map((b) => `board:${b.id}`) });
    const last = layoutTabs(big).more.at(-1)!.token;
    expect(moreOrderAfterMove(big, last, "up")!.length).toBeLessThanOrEqual(MAX_LAYOUT_TOKENS);
  });

  it("hide/show compacts: keeps a hidden board that fills a slot, drops tokens naming nothing", () => {
    const sprintA = mk("SCRUM", A);
    const sprintB = mk("SCRUM", B);
    const k1 = mk("KANBAN", null);
    // Hidden A's board while on B; now on A it fills the slot.
    const onA = input({ boards: [sprintA, sprintB, k1], headerTeamId: A, enabledFeatures: ["kpi"], layoutHiddenIds: [`board:${sprintA.id}`, "board:gone", "feature:okr"] });
    expect(moreHiddenAfter(onA, `board:${k1.id}`, true)).toEqual([`board:${sprintA.id}`, `board:${k1.id}`]);
    expect(moreHiddenAfter(onA, "feature:kpi", true)).toEqual([`board:${sprintA.id}`, "feature:kpi"]);
    expect(moreHiddenAfter({ ...onA, layoutHiddenIds: [`board:${sprintA.id}`, `board:${k1.id}`] }, `board:${k1.id}`, false)).toEqual([
      `board:${sprintA.id}`,
    ]);
  });
});

// USMCPO-98 item 4: roadmap boards sit in Roadmap & Goals while the feature is on.
describe("roadmap boards", () => {
  it("feature on: a ROADMAP board is in roadmapBoards, not in more, and keeps its place in moreSequence", () => {
    const k1 = mk("KANBAN", null);
    const rm = mk("ROADMAP", null);
    const k2 = mk("TABLE", null);
    const lt = layoutTabs(input({ boards: [k1, rm, k2], enabledFeatures: ["roadmap"] }));
    expect(lt.roadmapBoards.map((e) => [e.token, e.label, e.href])).toEqual([[`board:${rm.id}`, rm.name, href(rm)]]);
    expect(lt.more.map((e) => e.token)).toEqual([`board:${k1.id}`, `board:${k2.id}`]);
    expect(lt.moreSequence).toEqual([`board:${k1.id}`, `board:${rm.id}`, `board:${k2.id}`]);
  });

  it("feature off: the ROADMAP board stays in more and roadmapBoards is empty", () => {
    const k1 = mk("KANBAN", null);
    const rm = mk("ROADMAP", null);
    const lt = layoutTabs(input({ boards: [k1, rm] }));
    expect(lt.more.map((e) => e.token)).toEqual([`board:${k1.id}`, `board:${rm.id}`]);
    expect(lt.roadmapBoards).toEqual([]);
  });

  it("a hidden ROADMAP board is in hidden, not in roadmapBoards", () => {
    const rm = mk("ROADMAP", null);
    const lt = layoutTabs(input({ boards: [rm], enabledFeatures: ["roadmap"], layoutHiddenIds: [`board:${rm.id}`] }));
    expect(lt.hidden.map((e) => e.token)).toEqual([`board:${rm.id}`]);
    expect(lt.roadmapBoards).toEqual([]);
    expect(lt.more).toEqual([]);
  });

  it("round trip: a move with the feature on keeps the roadmap board's place when the feature goes off", () => {
    const a = mk("KANBAN", null);
    const rm = mk("ROADMAP", null);
    const b = mk("TABLE", null);
    const saved = [`board:${a.id}`, `board:${rm.id}`, `board:${b.id}`];
    const on = input({ boards: [a, rm, b], enabledFeatures: ["roadmap"], layoutMoreOrder: saved });
    expect(layoutTabs(on).more.map((e) => e.token)).toEqual([`board:${a.id}`, `board:${b.id}`]);
    const written = moreOrderAfterMove(on, `board:${b.id}`, "up")!;
    expect(written).toEqual([`board:${b.id}`, `board:${rm.id}`, `board:${a.id}`]);
    expect(layoutTabs({ ...on, layoutMoreOrder: written }).more.map((e) => e.token)).toEqual([`board:${b.id}`, `board:${a.id}`]);
    const off = layoutTabs({ ...on, enabledFeatures: [], layoutMoreOrder: written });
    expect(off.more.map((e) => e.token)).toEqual([`board:${b.id}`, `board:${rm.id}`, `board:${a.id}`]);
  });
});

describe("effectiveTeam", () => {
  const on = { teamLayout: true, boardType: "SCRUM", boardTeamId: null, headerTeamId: A };
  it.each([
    ["switch off", { ...on, teamLayout: false }],
    ["no board type", { ...on, boardType: null }],
    ["KANBAN", { ...on, boardType: "KANBAN" }],
    ["PORTFOLIO", { ...on, boardType: "PORTFOLIO" }],
    ["PROGRAM", { ...on, boardType: "PROGRAM" }],
  ])("%s → inactive", (_l, a) => {
    expect(effectiveTeam(a)).toEqual({ active: false });
  });
  it("a locked board uses its own team", () => {
    expect(effectiveTeam({ ...on, boardTeamId: B })).toEqual({ active: true, teamId: B, locked: true });
  });
  it("a shared board uses the header value", () => {
    expect(effectiveTeam(on)).toEqual({ active: true, teamId: A, locked: false });
  });
  it("All teams", () => {
    expect(effectiveTeam({ ...on, headerTeamId: null, boardType: "DASHBOARD" })).toEqual({ active: true, teamId: null, locked: false });
  });
});
