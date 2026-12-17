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
  const calls: {
    body: Record<string, unknown>;
    keepalive: boolean;
    resolve: (ok: boolean) => void;
    reject: (e: Error) => void;
  }[] = [];
  const fn = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((res, rej) => {
        calls.push({
          body: JSON.parse(init.body as string),
          keepalive: init.keepalive === true,
          resolve: (ok) => res({ ok, status: ok ? 200 : 500, json: async () => ({}), text: async () => "" } as Response),
          reject: rej,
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
    // A's PUT is running when B is picked (a B picked before A starts would
    // simply replace A in the queue, §16 fix 6).
    await act(async () => void ctxValue.setHeaderTeam(A));
    await act(async () => void ctxValue.setHeaderTeam(B));
    expect(f.calls).toHaveLength(1);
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

// §16 fixes 2 and 3: each More key is saved, tracked and reverted on its own.
describe("More saves", () => {
  it("a failed move puts the last saved order back", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ layoutMoreOrder: ["a", "b"] })));
    await act(async () => {
      ctxValue.setMoreLayout([], ["b", "a"]);
      void ctxValue.writeTabPrefs({ layoutMoreOrder: ["b", "a"] });
    });
    expect(text()).toBe("on|null|false||b,a");
    await act(async () => f.calls[0].resolve(false));
    expect(text()).toBe("on|null|false||a,b");
    expect(notifyError).toHaveBeenCalledTimes(1);
  });

  it("a failed move after a saved one goes back to the saved one, not the server's first value", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ layoutMoreOrder: ["a", "b", "c"] })));
    await act(async () => {
      ctxValue.setMoreLayout([], ["b", "a", "c"]);
      void ctxValue.writeTabPrefs({ layoutMoreOrder: ["b", "a", "c"] });
    });
    await act(async () => f.calls[0].resolve(true));
    await act(async () => {
      ctxValue.setMoreLayout([], ["b", "c", "a"]);
      void ctxValue.writeTabPrefs({ layoutMoreOrder: ["b", "c", "a"] });
    });
    await act(async () => f.calls[1].resolve(false));
    expect(text()).toBe("on|null|false||b,a,c");
  });

  it("hide X then hide Z, X's write failing and Z's succeeding: both stay hidden", async () => {
    const f = deferredFetch();
    render(ui(true, prefs()));
    await act(async () => {
      ctxValue.setMoreLayout(["x"], []);
      void ctxValue.writeTabPrefs({ layoutHiddenIds: ["x"] });
    });
    await act(async () => {
      ctxValue.setMoreLayout(["x", "z"], []);
      void ctxValue.writeTabPrefs({ layoutHiddenIds: ["x", "z"] });
    });
    await act(async () => f.calls[0].resolve(false));
    expect(text()).toBe("on|null|false|x,z|");
    await act(async () => f.calls[1].resolve(true));
    expect(text()).toBe("on|null|false|x,z|");
  });

  it("a reorder survives a refresh with the old order while its PUT runs; the hidden list still re-syncs; the flag clears once the server catches up", async () => {
    const f = deferredFetch();
    const { rerender } = render(ui(true, prefs({ layoutMoreOrder: ["a", "b"] })));
    await act(async () => {
      ctxValue.setMoreLayout([], ["b", "a"]);
      void ctxValue.writeTabPrefs({ layoutMoreOrder: ["b", "a"] });
    });
    // Refresh while the PUT is held: old order, new hidden list from the server.
    rerender(ui(true, prefs({ layoutMoreOrder: ["a", "b"], layoutHiddenIds: ["h"] })));
    await flush();
    expect(text()).toBe("on|null|false|h|b,a");
    await act(async () => f.calls[0].resolve(true));
    // The server now holds the new order: the flag clears ...
    rerender(ui(true, prefs({ layoutMoreOrder: ["b", "a"], layoutHiddenIds: ["h"] })));
    await flush();
    expect(text()).toBe("on|null|false|h|b,a");
    // ... so a later server order is shown.
    rerender(ui(true, prefs({ layoutMoreOrder: ["c", "b", "a"], layoutHiddenIds: ["h"] })));
    expect(text()).toBe("on|null|false|h|c,b,a");
  });

  it("a PUT that resolves, then a refresh started before it carrying the old order: the new order stays", async () => {
    const f = deferredFetch();
    const { rerender } = render(ui(true, prefs({ layoutMoreOrder: ["a", "b"] })));
    await act(async () => {
      ctxValue.setMoreLayout([], ["b", "a"]);
      void ctxValue.writeTabPrefs({ layoutMoreOrder: ["b", "a"] });
    });
    await act(async () => f.calls[0].resolve(true));
    rerender(ui(true, prefs({ layoutMoreOrder: ["a", "b"], standup: true })));
    await flush();
    expect(text()).toBe("on|null|true||b,a");
  });
});

// §16 fix 6: waiting team writes collapse; on page leave one keepalive PUT
// carries the latest waiting values.
describe("Team writes: collapse and flush on leave", () => {
  let visibility: DocumentVisibilityState = "visible";
  beforeEach(() => {
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  });
  const leave = (event: "visibilitychange" | "pagehide") =>
    act(async () => {
      if (event === "visibilitychange") {
        visibility = "hidden";
        document.dispatchEvent(new Event("visibilitychange"));
      } else {
        window.dispatchEvent(new Event("pagehide"));
      }
    });
  const comeBack = () =>
    act(async () => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });

  it("A, B, C picked fast while A runs: two PUTs (A, then C), header C; a failed C reverts to A", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: null })));
    await act(async () => void ctxValue.setHeaderTeam(A));
    await act(async () => {
      void ctxValue.setHeaderTeam(B);
      void ctxValue.setHeaderTeam(C);
    });
    expect(text()).toBe(`on|${C}|false||`);
    await act(async () => f.calls[0].resolve(true));
    expect(f.calls).toHaveLength(2);
    expect(f.calls.map((c) => c.body)).toEqual([{ teamId: A }, { teamId: C }]);
    await act(async () => f.calls[1].resolve(false));
    expect(f.calls).toHaveLength(2);
    expect(text()).toBe(`on|${A}|false||`);
  });

  it("A, B, C fast with C saved: lastSavedTeamId is C (a later failure goes back to C)", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: null })));
    await act(async () => void ctxValue.setHeaderTeam(A));
    await act(async () => {
      void ctxValue.setHeaderTeam(B);
      void ctxValue.setHeaderTeam(C);
    });
    await act(async () => f.calls[0].resolve(true));
    await act(async () => f.calls[1].resolve(true));
    expect(text()).toBe(`on|${C}|false||`);
    await act(async () => void ctxValue.setHeaderTeam(B));
    await act(async () => f.calls[2].resolve(false));
    expect(text()).toBe(`on|${C}|false||`);
  });

  it("visibilitychange hidden then pagehide with a waiting team write: exactly one keepalive PUT with the latest team", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: null })));
    await act(async () => void ctxValue.setHeaderTeam(A));
    await act(async () => {
      void ctxValue.setHeaderTeam(B);
      void ctxValue.setHeaderTeam(C);
    });
    await leave("visibilitychange");
    await leave("pagehide");
    const flushes = f.calls.filter((c) => c.keepalive);
    expect(flushes).toHaveLength(1);
    expect(flushes[0].body).toEqual({ teamId: C });
    // Ordinary queued writes never use keepalive.
    expect(f.calls[0].keepalive).toBe(false);
  });

  it("nothing pending: no PUT on leave", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: A })));
    await leave("visibilitychange");
    await leave("pagehide");
    expect(f.fn).not.toHaveBeenCalled();
  });

  it("a flush whose More lists pass 60,000 bytes sends the team only", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: A })));
    const big = Array.from({ length: 2000 }, (_, i) => `board:${"x".repeat(30)}${i}`);
    await act(async () => void ctxValue.writeTabPrefs({ layoutMoreOrder: big }));
    await act(async () => void ctxValue.setHeaderTeam(B));
    await leave("pagehide");
    const flushes = f.calls.filter((c) => c.keepalive);
    expect(flushes).toHaveLength(1);
    expect(flushes[0].body).toEqual({ teamId: B });
  });

  it("a small More list rides along in the flush", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: A })));
    await act(async () => void ctxValue.writeTabPrefs({ layoutMoreOrder: ["b", "a"] }));
    await act(async () => void ctxValue.setHeaderTeam(B));
    await leave("pagehide");
    expect(f.calls.filter((c) => c.keepalive)[0].body).toEqual({ layoutMoreOrder: ["b", "a"], teamId: B });
  });

  it("a rejected flush shows no toast", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: A })));
    await act(async () => void ctxValue.setHeaderTeam(B));
    await leave("pagehide");
    const flush0 = f.calls.find((c) => c.keepalive)!;
    await act(async () => flush0.reject(new TypeError("Failed to fetch")));
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("a value already flushed is flushed again when a later write brings it back (B flushed, then C, then B)", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: null })));
    await act(async () => void ctxValue.setHeaderTeam(A)); // running, held
    await act(async () => void ctxValue.setHeaderTeam(B)); // waiting
    await leave("visibilitychange"); // flush {B}
    await comeBack();
    await act(async () => void ctxValue.setHeaderTeam(C)); // a new write
    await act(async () => void ctxValue.setHeaderTeam(B)); // collapses into it: waiting {B}
    await leave("pagehide");
    const flushes = f.calls.filter((c) => c.keepalive);
    expect(flushes).toHaveLength(2);
    expect(flushes[1].body).toMatchObject({ teamId: B });
  });

  it("hidden (flush held), visible, pick C: C's PUT starts only after the flush settles", async () => {
    const f = deferredFetch();
    render(ui(true, prefs({ teamId: null })));
    await act(async () => void ctxValue.setHeaderTeam(A)); // running, held
    await act(async () => void ctxValue.setHeaderTeam(B)); // waiting
    await leave("visibilitychange");
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1]).toMatchObject({ keepalive: true, body: { teamId: B } });
    await comeBack();
    await act(async () => void ctxValue.setHeaderTeam(C)); // must not ride B's write
    await act(async () => f.calls[0].resolve(true)); // A ends: B's queued PUT starts
    expect(f.calls).toHaveLength(3);
    expect(f.calls[2]).toMatchObject({ keepalive: false, body: { teamId: B } });
    await act(async () => f.calls[2].resolve(true)); // B ends; the flush is still held
    expect(f.calls).toHaveLength(3);
    await act(async () => f.calls[1].resolve(true)); // the flush settles
    expect(f.calls).toHaveLength(4);
    expect(f.calls[3]).toMatchObject({ keepalive: false, body: { teamId: C } });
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
