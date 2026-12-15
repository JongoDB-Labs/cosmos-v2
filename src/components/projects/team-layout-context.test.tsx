// @vitest-environment jsdom
//
// USMCPO-58 1b: Team layout context. Props are read every render; the four
// user-edited values are state that a refresh only overwrites when the user
// has not changed them this session; writes go one at a time; a failed team
// save puts the header back to what the server holds.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, cleanup } from "@testing-library/react";
import { useEffect } from "react";

const { notifyError } = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock("@/lib/errors/notify", () => ({ notifyError }));

import {
  LayoutBoardContext,
  TeamLayoutProvider,
  useEffectiveTeam,
  useTeamLayout,
  type TeamLayoutValue,
} from "./team-layout-context";
import { ALL_TEAMS } from "@/lib/teams/ceremony-team-scope";
import { EMPTY_TEAM_LAYOUT_PREFS, type TeamLayoutPrefs } from "@/lib/projects/team-layout";

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";
const TEAMS = [
  { id: A, name: "Alpha" },
  { id: B, name: "Bravo" },
  { id: C, name: "Charlie" },
];

let ctxValue: TeamLayoutValue;
function capture(v: TeamLayoutValue) {
  ctxValue = v;
}
function Probe() {
  const v = useTeamLayout();
  useEffect(() => capture(v));
  return (
    <div data-testid="probe">
      {v.teamLayout ? "on" : "off"}|{String(v.headerTeamId)}|{String(v.standup)}|
      {v.layoutHiddenIds.join(",")}|{v.layoutMoreOrder.join(",")}
    </div>
  );
}
const text = () => screen.getByTestId("probe").textContent;

function ui(teamLayout: boolean, initialPrefs: TeamLayoutPrefs, teams = TEAMS) {
  return (
    <TeamLayoutProvider teamLayout={teamLayout} orgId="org1" projectId="proj1" teams={teamLayout ? teams : []} initialPrefs={initialPrefs}>
      <Probe />
    </TeamLayoutProvider>
  );
}
const prefs = (over: Partial<TeamLayoutPrefs> = {}): TeamLayoutPrefs => ({ ...EMPTY_TEAM_LAYOUT_PREFS, ...over });

/** A fetch whose responses the test releases one at a time. */
function deferredFetch() {
  const calls: { body: Record<string, unknown>; resolve: (ok: boolean) => void }[] = [];
  const fn = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((res) => {
        calls.push({
          body: JSON.parse(init.body as string),
          resolve: (ok) => res({ ok, status: ok ? 200 : 500, json: async () => ({}), text: async () => "" } as Response),
        });
      }),
  );
  global.fetch = fn as unknown as typeof fetch;
  return { fn, calls };
}
const flush = () => act(async () => {});

beforeEach(() => {
  notifyError.mockClear();
});
afterEach(cleanup);

describe("TeamLayoutContext", () => {
  it("no provider → off, with defaults that do nothing", async () => {
    render(<Probe />);
    expect(text()).toBe("off|null|false||");
    global.fetch = vi.fn() as unknown as typeof fetch;
    await ctxValue.writeTabPrefs({ standup: true });
    await ctxValue.setHeaderTeam(A);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("off, then refreshed on with a resolved team and saved prefs: the hook returns them, no remount", async () => {
    const { rerender } = render(ui(false, EMPTY_TEAM_LAYOUT_PREFS));
    const node = screen.getByTestId("probe");
    expect(text()).toBe("off|null|false||");
    rerender(ui(true, prefs({ teamId: A, standup: true, layoutHiddenIds: ["board:x"], layoutMoreOrder: ["feature:kpi"] })));
    expect(text()).toBe("on|" + A + "|true|board:x|feature:kpi");
    expect(screen.getByTestId("probe")).toBe(node);
    // Off again: the defaults at once.
    rerender(ui(false, EMPTY_TEAM_LAYOUT_PREFS));
    expect(text()).toBe("off|null|false||");
    expect(screen.getByTestId("probe")).toBe(node);
  });

  it("a refresh with an old server value does not undo a value changed this session", async () => {
    deferredFetch();
    const { rerender } = render(ui(true, prefs({ teamId: A })));
    await act(async () => {
      void ctxValue.setHeaderTeam(B);
      ctxValue.setStandup(true);
      ctxValue.setMoreLayout(["board:h"], ["board:o"]);
    });
    rerender(ui(true, prefs({ teamId: A, layoutHiddenIds: ["board:server"] })));
    expect(text()).toBe(`on|${B}|true|board:h|board:o`);
  });

  it("unchanged values follow a refresh", async () => {
    const { rerender } = render(ui(true, prefs({ teamId: A })));
    rerender(ui(true, prefs({ teamId: C, standup: true, layoutMoreOrder: ["x"] })));
    expect(text()).toBe(`on|${C}|true||x`);
  });

  it("explicit All teams chosen this session survives a refresh", async () => {
    const f = deferredFetch();
    const { rerender } = render(ui(true, prefs({ teamId: A })));
    await act(async () => void ctxValue.setHeaderTeam(null));
    expect(f.calls[0].body).toEqual({ teamId: ALL_TEAMS });
    rerender(ui(true, prefs({ teamId: A })));
    expect(text()).toBe("on|null|false||");
  });

  it("a chosen team that left the project is dropped on refresh", async () => {
    deferredFetch();
    const { rerender } = render(ui(true, prefs({ teamId: A })));
    await act(async () => void ctxValue.setHeaderTeam(C));
    rerender(ui(true, prefs({ teamId: A }), TEAMS.filter((t) => t.id !== C)));
    expect(text()).toBe(`on|${A}|false||`);
  });

  it("setStandup sets state only: no save", async () => {
    const f = deferredFetch();
    render(ui(true, prefs()));
    act(() => ctxValue.setStandup(true));
    expect(text()).toBe("on|null|true||");
    expect(f.fn).not.toHaveBeenCalled();
  });

  it("writeTabPrefs: one PUT at a time, each with only its own keys, each promise resolving after its own PUT", async () => {
    const f = deferredFetch();
    render(ui(true, prefs()));
    let first = false;
    let second = false;
    await act(async () => {
      void ctxValue.writeTabPrefs({ layoutHiddenIds: ["board:a"] }).then(() => (first = true));
      void ctxValue.writeTabPrefs({ layoutMoreOrder: ["board:b"] }).then(() => (second = true));
    });
    await flush();
    expect(f.calls).toHaveLength(1);
    expect(f.fn.mock.calls[0][0]).toBe("/api/v1/orgs/org1/projects/proj1/tab-prefs");
    expect(f.calls[0].body).toEqual({ layoutHiddenIds: ["board:a"] });
    await act(async () => f.calls[0].resolve(true));
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].body).toEqual({ layoutMoreOrder: ["board:b"] });
    await act(async () => f.calls[1].resolve(false));
    // Resolves on failure too, after one toast.
    expect(second).toBe(true);
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0][1]).toBe("Couldn't save your view.");
  });

  it("a failed team save shows the toast and goes back to the saved team", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: A })));
    await act(async () => void ctxValue.setHeaderTeam(B));
    expect(text()).toBe(`on|${B}|false||`);
    await act(async () => f.calls[0].resolve(false));
    expect(text()).toBe(`on|${A}|false||`);
    expect(notifyError).toHaveBeenCalledTimes(1);
  });

  it("A then B quickly, A's save failing and B's succeeding, keeps B", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: C })));
    await act(async () => {
      void ctxValue.setHeaderTeam(A);
      void ctxValue.setHeaderTeam(B);
    });
    await act(async () => f.calls[0].resolve(false));
    expect(text()).toBe(`on|${B}|false||`);
    await act(async () => f.calls[1].resolve(true));
    expect(text()).toBe(`on|${B}|false||`);
  });

  it("A saved, then B failing, goes back to A", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: C })));
    await act(async () => void ctxValue.setHeaderTeam(A));
    await act(async () => f.calls[0].resolve(true));
    await act(async () => void ctxValue.setHeaderTeam(B));
    await act(async () => f.calls[1].resolve(false));
    expect(text()).toBe(`on|${A}|false||`);
  });

  it("off, then refreshed on with server team A: a failed write reverts to A, not null", async () => {
    const f = deferredFetch();
    const { rerender } = render(ui(false, EMPTY_TEAM_LAYOUT_PREFS));
    rerender(ui(true, prefs({ teamId: A })));
    await flush();
    await act(async () => void ctxValue.setHeaderTeam(B));
    await act(async () => f.calls[0].resolve(false));
    expect(text()).toBe(`on|${A}|false||`);
  });
});

describe("useEffectiveTeam", () => {
  let eff: ReturnType<typeof useEffectiveTeam>;
  const keep = (e: ReturnType<typeof useEffectiveTeam>) => {
    eff = e;
  };
  function EffProbe() {
    const e = useEffectiveTeam();
    useEffect(() => keep(e));
    return null;
  }
  const tree = (teamLayout: boolean, boardType: string | null, boardTeamId: string | null) => (
    <TeamLayoutProvider teamLayout={teamLayout} orgId="o" projectId="p" teams={TEAMS} initialPrefs={prefs({ teamId: A })}>
      <LayoutBoardContext.Provider value={{ boardType, boardTeamId }}>
        <EffProbe />
      </LayoutBoardContext.Provider>
    </TeamLayoutProvider>
  );

  it("reads both contexts", async () => {
    const { rerender } = render(tree(true, "SCRUM", null));
    expect(eff).toEqual({ active: true, teamId: A, locked: false });
    rerender(tree(true, "BACKLOG", B));
    expect(eff).toEqual({ active: true, teamId: B, locked: true });
    rerender(tree(true, "KANBAN", null));
    expect(eff).toEqual({ active: false });
    rerender(tree(false, "SCRUM", null));
    expect(eff).toEqual({ active: false });
  });

  it("no providers → inactive", async () => {
    render(<EffProbe />);
    expect(eff).toEqual({ active: false });
  });
});
