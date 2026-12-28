// @vitest-environment jsdom
//
// USMCPO-58 1b: the Team layout team picker. A change on a slot's board (or a
// slot page) opens that slot's board for the new team at once; anywhere else
// the page stays. The header lock and fallback notes describe the board shown.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// --- base-ui needs these in jsdom ---
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
  // @ts-expect-error — no-op pointer-capture stubs for jsdom
  if (!Element.prototype[m]) Element.prototype[m] = () => {};
}

const nav = vi.hoisted(() => ({ pathname: "/", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push, refresh: vi.fn() }),
}));
const { notifyError } = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock("@/lib/errors/notify", () => ({ notifyError }));

import { TeamPicker } from "./team-picker";
import { TeamLayoutProvider } from "./team-layout-context";
import { LONG_NAME_LIST, LONG_NAME_TEXT } from "@/components/ui/long-name";
import { EMPTY_TEAM_LAYOUT_PREFS, SLOT_BOARD_TYPE, SLOTS, type LayoutBoard } from "@/lib/projects/team-layout";

const BASE = "/acme/projects/PROJ";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";
const TEAMS = [
  { id: A, name: "Alpha" },
  { id: B, name: "Bravo" },
  { id: C, name: "Charlie" },
];
let n = 0;
const mk = (type: string, teamId: string | null, slug: string | null = null): LayoutBoard => {
  n += 1;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return { id, name: slug ?? id, type, slug, teamId, sortOrder: n };
};
const at = (b: LayoutBoard) => `${BASE}/boards/${b.slug ?? b.id}`;

// One board per team per slot, plus a shared SCRUM board and a second team-A SCRUM board.
const perSlot = Object.fromEntries(
  SLOTS.map((s) => [s, { a: mk(SLOT_BOARD_TYPE[s], A, `${s}-a`), b: mk(SLOT_BOARD_TYPE[s], B, `${s}-b`) }]),
) as Record<(typeof SLOTS)[number], { a: LayoutBoard; b: LayoutBoard }>;
const sprintShared = mk("SCRUM", null, "sprint-shared");
const secondA = mk("SCRUM", A, "sprint-a-2");
const kanban = mk("KANBAN", null, "kanban");
const BOARDS = [...SLOTS.flatMap((s) => [perSlot[s].a, perSlot[s].b]), sprintShared, secondA, kanban];

/** Fetch whose responses the test releases. */
let calls: { body: Record<string, unknown>; resolve: (ok: boolean) => void }[] = [];
function deferFetch() {
  calls = [];
  global.fetch = vi.fn(
    (_u: string, init: RequestInit) =>
      new Promise<Response>((res) =>
        calls.push({
          body: JSON.parse(init.body as string),
          resolve: (ok) => res({ ok, status: ok ? 200 : 500, json: async () => ({}), text: async () => "" } as Response),
        }),
      ),
  ) as unknown as typeof fetch;
}

function tree(headerTeamId: string | null, boards = BOARDS, teams = TEAMS) {
  return (
    <TeamLayoutProvider teamLayout orgId="org1" projectId="proj1" teams={teams} initialPrefs={{ ...EMPTY_TEAM_LAYOUT_PREFS, teamId: headerTeamId }}>
      <TeamPicker base={BASE} boards={boards} />
    </TeamLayoutProvider>
  );
}

let rerender: (ui: React.ReactElement) => void;
function setup(pathname: string, headerTeamId: string | null = A, boards = BOARDS, teams = TEAMS) {
  nav.pathname = pathname;
  const r = render(tree(headerTeamId, boards, teams));
  rerender = r.rerender;
  return { headerTeamId, boards };
}
/** The URL moves (Next would re-render the header). */
function navigate(pathname: string, headerTeamId: string | null = A) {
  nav.pathname = pathname;
  rerender(tree(headerTeamId));
}
async function pick(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "Team" }));
  await user.click(await screen.findByRole("option", { name }));
}
const trigger = () => screen.getByRole("combobox", { name: "Team" });

beforeEach(() => {
  nav.push.mockClear();
  notifyError.mockClear();
  deferFetch();
});
afterEach(cleanup);

describe("TeamPicker", () => {
  it("lists All teams, then the project's teams", async () => {
    setup(`${BASE}/goals`);
    const user = userEvent.setup();
    await user.click(trigger());
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["All teams", "Alpha", "Bravo", "Charlie"]);
  });

  it.each(SLOTS)("on the %s slot's board, a change opens that slot's board for the new team", async (slot) => {
    setup(at(perSlot[slot].a));
    await pick("Bravo");
    expect(nav.push).toHaveBeenCalledWith(at(perSlot[slot].b));
  });

  it("on a slot page, a change opens the slot's board", async () => {
    setup(`${BASE}/slot/sprint`, C);
    await pick("Bravo");
    expect(nav.push).toHaveBeenCalledWith(at(perSlot.sprint.b));
  });

  it("on a non-slot page the page stays", async () => {
    setup(`${BASE}/goals`);
    await pick("Bravo");
    expect(nav.push).not.toHaveBeenCalled();
    expect(calls[0].body).toEqual({ teamId: B });
  });

  it("a KANBAN board and a second team-A SCRUM board no team value would pick: the page stays", async () => {
    setup(at(kanban));
    await pick("Bravo");
    expect(nav.push).not.toHaveBeenCalled();
    cleanup();
    setup(at(secondA));
    await pick("Bravo");
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("team A's SCRUM board opened from More while the header is B is moved on a change", async () => {
    setup(at(perSlot.sprint.a), B);
    await pick("Charlie");
    expect(nav.push).toHaveBeenCalledWith(at(sprintShared));
  });

  it("detects the board by slug and by UUID", async () => {
    setup(`${BASE}/boards/${perSlot.backlog.a.id}`);
    await pick("Bravo");
    expect(nav.push).toHaveBeenCalledWith(at(perSlot.backlog.b));
    cleanup();
    nav.push.mockClear();
    setup(at(perSlot.backlog.a));
    await pick("Bravo");
    expect(nav.push).toHaveBeenCalledWith(at(perSlot.backlog.b));
  });

  it("pushes at once, before the save resolves", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Bravo");
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1); // the PUT is still open
  });

  it("two quick changes before the URL moves: the second push goes to the last choice's board", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Bravo");
    await pick("Charlie");
    expect(nav.push.mock.calls.map((c) => c[0])).toEqual([at(perSlot.sprint.b), at(sprintShared)]);
  });

  it("A → B → A before the URL moves ends on A's board", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Bravo");
    await act(async () => calls[0].resolve(true));
    await pick("Alpha");
    expect(nav.push.mock.calls.map((c) => c[0])).toEqual([at(perSlot.sprint.b), at(perSlot.sprint.a)]);
  });

  it("navigating to another tab while the save is pending: no later push", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Bravo");
    navigate(`${BASE}/goals`, B);
    await act(async () => calls[0].resolve(true));
    expect(nav.push).toHaveBeenCalledTimes(1);
  });

  it("a failed save shows the toast and the picker goes back to the saved value", async () => {
    setup(`${BASE}/goals`);
    await pick("Bravo");
    expect(trigger()).toHaveTextContent("Bravo");
    await act(async () => calls[0].resolve(false));
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(trigger()).toHaveTextContent("Alpha");
  });

  // The plan accepted "re-picking does nothing" on the belief that the Select
  // fires no change for its current value. base-ui 1.9 does fire it, so the
  // page follows the header back: better than planned, pinned here.
  it("re-picking the value the header reverted to moves the page back to that team's board", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Bravo");
    navigate(at(perSlot.sprint.b));
    await act(async () => calls[0].resolve(false));
    nav.push.mockClear();
    await pick("Alpha");
    expect(nav.push.mock.calls.map((c) => c[0])).toEqual([at(perSlot.sprint.a)]);
  });

  it("re-picking the current value on its own board does not push", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Alpha");
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("on A's Sprint board pick B, B's save fails (back to A), then pick C: the page moves to C's Sprint board", async () => {
    setup(at(perSlot.sprint.a));
    await pick("Bravo");
    navigate(at(perSlot.sprint.b));
    await act(async () => calls[0].resolve(false));
    expect(trigger()).toHaveTextContent("Alpha");
    nav.push.mockClear();
    await pick("Charlie");
    expect(nav.push).toHaveBeenCalledWith(at(sprintShared));
  });

  // USMCPO-98: the lock and the notes are one fixed button whose name is the text.
  it("a locked board of the header team: a lock button with no fallback text", () => {
    setup(at(perSlot.review.b), B);
    expect(screen.getByRole("button", { name: "This board belongs to Bravo" })).toBeInTheDocument();
  });

  it("a board opened by direct URL that is not in the list shows no lock", () => {
    setup(`${BASE}/boards/not-in-the-list`, B);
    expect(screen.queryByRole("button", { name: /This board belongs to/ })).toBeNull();
    expect(screen.queryByText("Team filter not used on this page")).toBeNull();
  });

  it("fallback note: no board for the header team", () => {
    const boards = [perSlot.backlog.a];
    setup(at(perSlot.backlog.a), B, boards);
    expect(
      screen.getByRole("button", { name: "This board belongs to Alpha. No board for Bravo; showing Alpha's board" }),
    ).toBeInTheDocument();
  });

  it("fallback note: All teams with no shared board", () => {
    const boards = [perSlot.backlog.a, perSlot.backlog.b];
    setup(at(perSlot.backlog.a), null, boards);
    expect(screen.getByRole("button", { name: "This board belongs to Alpha. No shared board; showing Alpha's board" })).toBeInTheDocument();
  });

  it("no fallback note on the header team's own board", () => {
    setup(at(perSlot.backlog.a), A);
    expect(screen.queryByRole("button", { name: /No board for|No shared board/ })).toBeNull();
  });

  it("on a feature page the picker is muted with a note, and still works", async () => {
    setup(`${BASE}/goals`);
    expect(screen.getByText("Team filter not used on this page")).toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-describedby");
    expect(screen.queryByText("Team filter not used on this page", { selector: "[id]" })).not.toBeNull();
  });

  // #1511 review fix 1. jsdom has no layout, so this pins the classes that let
  // a long team name shrink instead of pushing the tabs out of the header.
  it("long team names truncate: capped root and trigger; the status spot has a fixed size", () => {
    const boards = [perSlot.backlog.a];
    setup(at(perSlot.backlog.a), B, boards);
    const root = screen.getByTestId("team-picker");
    // Shrinks for a long name, but never below a readable trigger plus the status spot.
    expect(root).toHaveClass("min-w-35", "max-w-sm");
    expect(root).not.toHaveClass("shrink-0");
    expect(root).not.toHaveAttribute("title");
    expect(trigger()).toHaveClass("min-w-24", "max-w-40");
    expect(trigger().querySelector(".truncate")).toHaveTextContent("Bravo");
    expect(screen.getByTestId("team-picker-status")).toHaveClass("size-6", "shrink-0");
  });

  it("the muted note is a screen-reader description; the Info button sits in the status spot", () => {
    setup(`${BASE}/goals`);
    expect(screen.getByText("Team filter not used on this page")).toHaveClass("sr-only");
    const spot = screen.getByTestId("team-picker-status");
    expect(within(spot).getByRole("button", { name: "Team filter not used on this page" })).toBeInTheDocument();
  });

  it("a shared board and a slot page: the status spot is there and empty", () => {
    setup(at(sprintShared));
    expect(screen.getByTestId("team-picker-status").querySelectorAll("button, [tabindex]")).toHaveLength(0);
    cleanup();
    setup(`${BASE}/slot/backlog`);
    expect(screen.getByTestId("team-picker-status").querySelectorAll("button, [tabindex]")).toHaveLength(0);
  });

  describe("the status popup", () => {
    const lockName = "This board belongs to Bravo";
    it("click opens a dialog named 'Board team' with the text; Escape closes it and focus is back on the button", async () => {
      const user = userEvent.setup();
      setup(at(perSlot.review.b), B);
      const btn = screen.getByRole("button", { name: lockName });
      await user.click(btn);
      const dlg = await screen.findByRole("dialog", { name: "Board team" });
      expect(dlg).toHaveAccessibleDescription(lockName);
      expect(dlg).toHaveClass("break-words");
      expect(dlg.querySelector("h2")).toBeNull();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Board team" })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(btn));
    });

    it("an outside click closes it", async () => {
      const user = userEvent.setup();
      setup(at(perSlot.review.b), B);
      await user.click(screen.getByRole("button", { name: lockName }));
      await screen.findByRole("dialog", { name: "Board team" });
      await user.click(document.body);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Board team" })).toBeNull());
    });

    it("keyboard: Enter opens it; Space opens it again", async () => {
      const user = userEvent.setup();
      setup(`${BASE}/goals`);
      const btn = screen.getByRole("button", { name: "Team filter not used on this page" });
      btn.focus();
      await user.keyboard("{Enter}");
      expect(await screen.findByRole("dialog", { name: "Team filter" })).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Team filter" })).toBeNull());
      await user.keyboard(" ");
      expect(await screen.findByRole("dialog", { name: "Team filter" })).toBeInTheDocument();
    });

    it("a mouse hover opens it, and leaving closes it", async () => {
      const user = userEvent.setup();
      setup(at(perSlot.review.b), B);
      const btn = screen.getByRole("button", { name: lockName });
      await user.hover(btn);
      expect(await screen.findByRole("dialog", { name: "Board team" }, { timeout: 2000 })).toBeInTheDocument();
      await user.unhover(btn);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Board team" })).toBeNull(), { timeout: 2000 });
    });

    it("an open popup closes when the page changes to one with other text", async () => {
      const user = userEvent.setup();
      setup(at(perSlot.review.b), B);
      await user.click(screen.getByRole("button", { name: lockName }));
      await screen.findByRole("dialog", { name: "Board team" });
      act(() => navigate(`${BASE}/goals`, B));
      expect(screen.getByRole("button", { name: "Team filter not used on this page" })).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("no muted note on a slot board", () => {
    setup(at(perSlot.sprint.a));
    expect(screen.queryByText("Team filter not used on this page")).toBeNull();
  });

  // USMCPO-88: a long name can be read in full. The closed picker keeps its
  // truncation (one-row header) and shows the name in a tooltip; the list
  // wraps. jsdom has no layout, so these pin the attributes and classes; the
  // e2e (team-layout.spec.ts) measures the real boxes.
  describe("long team names (USMCPO-88)", () => {
    const L = "dddddddd-0000-4000-8000-00000000000d";
    const LONG = "W".repeat(80); // 80 is the team-name limit
    const HELP = "Filters the five board tabs. It does not change who can see what.";
    const LONG_TEAMS = [...TEAMS, { id: L, name: LONG }];

    it("the closed picker shows the full name and the help in its tooltip", () => {
      setup(`${BASE}/goals`, L, BOARDS, LONG_TEAMS);
      expect(trigger()).toHaveTextContent(LONG);
      const value = trigger().querySelector(".truncate");
      expect(value).toHaveTextContent(LONG);
      expect(value).toHaveAttribute("title", `${LONG}\n${HELP}`);
    });

    it("the list is wider than the picker, below it, and its names wrap", async () => {
      setup(`${BASE}/goals`, L, BOARDS, LONG_TEAMS);
      const user = userEvent.setup();
      await user.click(trigger());
      const option = await screen.findByRole("option", { name: LONG });
      const text = option.querySelector("span.whitespace-normal");
      expect(text).not.toBeNull();
      expect(text).toHaveClass("min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]");
      expect(text).toHaveTextContent(LONG);
      const popup = document.querySelector("[data-slot=select-content]");
      expect(popup).toHaveClass("w-max", "min-w-(--anchor-width)", "max-w-[min(20rem,calc(100vw-2rem))]");
      // Whole-class checks: "min-w-(--anchor-width)" contains "w-(--anchor-width)".
      expect(popup).not.toHaveClass("w-(--anchor-width)");
      expect(popup).not.toHaveClass("min-w-36");
      expect(popup).toHaveAttribute("data-align-trigger", "false");
      // USMCPO-108: a class added to a shared string must reach this picker too.
      expect(popup).toHaveClass(...LONG_NAME_LIST.split(" "));
      const all = screen.getByRole("option", { name: "All teams" }).querySelector("span");
      expect(all).toHaveTextContent("All teams");
      expect(all).toHaveClass(...LONG_NAME_TEXT.split(" "));
      expect(text).toHaveClass(...LONG_NAME_TEXT.split(" "));
    });
  });
});
