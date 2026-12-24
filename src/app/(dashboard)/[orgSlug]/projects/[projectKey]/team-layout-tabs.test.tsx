// @vitest-environment jsdom
//
// USMCPO-58 1b: the Team layout header. Seven tabs (five slots, Roadmap &
// Goals, More) then Members; slot and More board actions under today's gates;
// More's hide/move write only the two new keys.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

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

const nav = vi.hoisted(() => ({ pathname: "/", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push, refresh: nav.refresh }),
}));

import { TeamLayoutTabs, type TeamLayoutTabsProps } from "./team-layout-tabs";
import { TeamLayoutProvider, useTeamLayout } from "@/components/projects/team-layout-context";
import { EMPTY_TEAM_LAYOUT_PREFS, type LayoutBoard, type TeamLayoutPrefs } from "@/lib/projects/team-layout";
import { FX_BASE, FX_BOARDS, FX_SPRINT_HREF, fxLoad } from "@/lib/projects/__tests__/team-layout-fixture";
import { useCrumbTail } from "@/lib/navigation/crumb-tail-store";

const BASE = "/acme/projects/PROJ";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const TEAMS = [
  { id: A, name: "Alpha" },
  { id: B, name: "Bravo" },
];
const b = (id: number, name: string, type: string, teamId: string | null = null): LayoutBoard => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  name,
  type,
  slug: name.toLowerCase().replace(/\W+/g, "-"),
  teamId,
  sortOrder: id,
});
const sprint = b(1, "Main Sprint", "SCRUM");
const dash = b(2, "Team Dash", "DASHBOARD");
const kanban = b(3, "Ops Kanban", "KANBAN");
const table = b(4, "Risk Table", "TABLE");
const sprintA = b(5, "Alpha Sprint", "SCRUM", A);
const sprintB = b(6, "Bravo Sprint", "SCRUM", B);

const tok = (x: LayoutBoard) => `board:${x.id}`;

let bodies: Record<string, unknown>[] = [];
let switchTeam: (id: string | null) => Promise<void>;
const keepSwitch = (f: typeof switchTeam) => {
  switchTeam = f;
};
function TeamSwitch() {
  const set = useTeamLayout().setHeaderTeam;
  useEffect(() => keepSwitch(set));
  return null;
}

function tree(props: Partial<TeamLayoutTabsProps> = {}, prefs: Partial<TeamLayoutPrefs> = {}) {
  return (
    <TeamLayoutProvider teamLayout orgId="org1" projectId="proj1" teams={TEAMS} initialPrefs={{ ...EMPTY_TEAM_LAYOUT_PREFS, ...prefs }}>
      <TeamSwitch />
      <TeamLayoutTabs
        base={BASE}
        orgId="org1"
        projectId="proj1"
        boards={[sprint, dash, kanban, table]}
        enabledFeatures={["goal", "roadmap", "kpi", "files"]}
        featureTabLabels={{}}
        canManageBoards={false}
        canCreateBoards={false}
        ownedBoardIds={[]}
        {...props}
      />
    </TeamLayoutProvider>
  );
}
const menuLabels = () => screen.queryAllByRole("menuitem").map((m) => m.textContent);
const openMore = () => fireEvent.click(screen.getByRole("button", { name: /^More/ }));
const putBodies = () => bodies;

beforeEach(() => {
  useCrumbTail.setState({ tail: null });
  nav.pathname = `${BASE}/boards/main-sprint`;
  nav.push.mockClear();
  nav.refresh.mockClear();
  bodies = [];
  global.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(init.body as string));
    return { ok: true, status: 200, json: async () => ({}), text: async () => "" } as Response;
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

describe("TeamLayoutTabs: the tabs", () => {
  it("shows the five slots, Roadmap & Goals, More, then Members, in that order", () => {
    const { container } = render(tree());
    // Members shows only its icon (USMCPO-98), so names come from aria-label first.
    const names = [...container.querySelectorAll("a, button")]
      .map((el) => (el.getAttribute("aria-label") ?? el.textContent)?.trim())
      .filter((t) => ["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Roadmap & Goals", "More", "Members"].includes(t ?? ""));
    expect(names).toEqual(["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Roadmap & Goals", "More", "Members"]);
    expect(screen.getByRole("link", { name: "Members" })).toHaveAttribute("title", "Members");
  });

  it("leaves out Roadmap & Goals when none of roadmap, OKRs, goals, milestones is enabled", () => {
    render(tree({ enabledFeatures: ["kpi"] }));
    expect(screen.queryByRole("button", { name: /Roadmap & Goals/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^More/ })).toBeInTheDocument();
  });

  it("slot tabs link to the slot's board, else the slot page", () => {
    render(tree());
    expect(screen.getByRole("link", { name: "Sprint" })).toHaveAttribute("href", `${BASE}/boards/main-sprint`);
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", `${BASE}/boards/team-dash`);
    expect(screen.getByRole("link", { name: "Backlog" })).toHaveAttribute("href", `${BASE}/slot/backlog`);
  });

  it("the shared fixture: the Sprint tab links to the same board as the root and the slot page", () => {
    const fx = fxLoad();
    render(
      <TeamLayoutProvider teamLayout orgId="o" projectId="p" teams={fx.teams} initialPrefs={fx.initialPrefs}>
        <TeamLayoutTabs
          base={FX_BASE}
          orgId="o"
          projectId="p"
          boards={fx.tabsInput.boards}
          enabledFeatures={fx.tabsInput.enabledFeatures}
          featureTabLabels={{}}
          canManageBoards={false}
          canCreateBoards={false}
          ownedBoardIds={[]}
        />
      </TeamLayoutProvider>,
    );
    expect(screen.getByRole("link", { name: "Sprint" })).toHaveAttribute("href", FX_SPRINT_HREF);
    expect(FX_BOARDS.sprintB.slug).toBe("sprint-b");
  });

  it("after a re-render with a new board (slot Create, then router.refresh()), the slot tab links to it", () => {
    const { rerender } = render(tree());
    expect(screen.getByRole("link", { name: "Backlog" })).toHaveAttribute("href", `${BASE}/slot/backlog`);
    const created = b(9, "Backlog", "BACKLOG");
    rerender(tree({ boards: [sprint, dash, kanban, table, created] }));
    expect(screen.getByRole("link", { name: "Backlog" })).toHaveAttribute("href", `${BASE}/boards/backlog`);
  });

  it("Roadmap & Goals and More are visible buttons that open by click; entries are links", () => {
    render(tree());
    fireEvent.click(screen.getByRole("button", { name: /Roadmap & Goals/ }));
    const rg = screen.getAllByRole("menuitem");
    expect(rg.map((m) => [m.textContent, m.getAttribute("href")])).toEqual([
      ["Roadmap", `${BASE}/roadmap`],
      ["Goals / Objectives", `${BASE}/goals`],
    ]);
    expect(rg.every((m) => m.tagName === "A")).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    cleanup();
    render(tree());
    openMore();
    const more = screen.getAllByRole("menuitem").filter((m) => m.tagName === "A");
    expect(more.map((m) => [m.textContent, m.getAttribute("href")])).toEqual([
      ["Ops Kanban", `${BASE}/boards/ops-kanban`],
      ["Risk Table", `${BASE}/boards/risk-table`],
      ["KPIs", `${BASE}/kpis`],
      ["Files", `${BASE}/files`],
    ]);
  });

  it("opens by keyboard, and Enter on a focused entry follows its link", async () => {
    const user = userEvent.setup();
    render(tree());
    screen.getByRole("button", { name: /^More/ }).focus();
    await user.keyboard("{Enter}");
    const entry = await screen.findByRole("menuitem", { name: "Ops Kanban" });
    const clicked: string[] = [];
    document.addEventListener("click", (e) => clicked.push((e.target as HTMLElement).closest("a")?.getAttribute("href") ?? ""), {
      capture: true,
      once: true,
    });
    entry.focus();
    await user.keyboard("{Enter}");
    expect(clicked).toEqual([`${BASE}/boards/ops-kanban`]);
  });

  it("clicking a More entry closes the menu", () => {
    render(tree());
    openMore();
    const entry = screen.getByRole("menuitem", { name: "Ops Kanban" });
    entry.addEventListener("click", (e) => e.preventDefault()); // jsdom does not navigate
    fireEvent.click(entry);
    expect(screen.queryByRole("menuitem", { name: "Ops Kanban" })).toBeNull();
  });

  it("+ New board only with canCreateBoards", () => {
    render(tree());
    openMore();
    expect(screen.queryByRole("menuitem", { name: /New board/ })).toBeNull();
    cleanup();
    render(tree({ canCreateBoards: true }));
    openMore();
    expect(screen.getByRole("menuitem", { name: /New board/ })).toHaveAttribute("href", `${BASE}/boards/new`);
  });
});

describe("TeamLayoutTabs: one fixed \"⋯\" for the open slot board (USMCPO-98 item 3)", () => {
  const spot = () => screen.getByTestId("slot-actions");
  const spotMenu = (label: string) => {
    fireEvent.click(screen.getByRole("button", { name: `Board actions for ${label}` }));
    return menuLabels();
  };
  const focusables = (el: HTMLElement) => el.querySelectorAll("button, a, [tabindex]");

  it("manager on the Sprint board: one actions button, for Sprint, with Rename and Delete; no per-tab kebabs", () => {
    render(tree({ canManageBoards: true }));
    expect(screen.getAllByRole("button", { name: /^Board actions for / })).toHaveLength(1);
    expect(spotMenu("Sprint")).toEqual(["Rename board", "Delete board"]);
    expect(screen.queryByRole("button", { name: /Tab actions for/ })).toBeNull();
  });

  it("manager on the Dashboard board: Rename, both layout items, Delete", () => {
    nav.pathname = `${BASE}/boards/team-dash`;
    render(tree({ canManageBoards: true }));
    expect(spotMenu("Dashboard")).toEqual(["Rename board", "Edit layout: Team Dash", "Edit my layout: Team Dash", "Delete board"]);
  });

  it("the board's owner gets the same on their own board", () => {
    nav.pathname = `${BASE}/boards/team-dash`;
    render(tree({ ownedBoardIds: [dash.id] }));
    expect(spotMenu("Dashboard")).toEqual(["Rename board", "Edit layout: Team Dash", "Edit my layout: Team Dash", "Delete board"]);
  });

  it("a plain member on the Dashboard board: only Edit my layout; never Hide, Move or Set default", () => {
    nav.pathname = `${BASE}/boards/team-dash`;
    render(tree());
    const labels = spotMenu("Dashboard");
    expect(labels).toEqual(["Edit my layout: Team Dash"]);
    expect(labels.join()).not.toMatch(/Hide|Move|default/);
  });

  it("a plain member on the Sprint board: no actions button; the spot is there and empty", () => {
    render(tree());
    expect(screen.queryByRole("button", { name: "Board actions for Sprint" })).toBeNull();
    expect(focusables(spot())).toHaveLength(0);
    // An empty spot keeps its fixed width (36px on touch), so the tabs after it never move.
    expect(spot()).toHaveClass("w-7", "shrink-0", "[@media(pointer:coarse)]:w-9");
  });

  it("on Members, and under a board (its builder), the spot is there and empty", () => {
    nav.pathname = `${BASE}/members`;
    render(tree({ canManageBoards: true }));
    expect(focusables(spot())).toHaveLength(0);
    cleanup();
    nav.pathname = `${BASE}/boards/main-sprint/builder`;
    render(tree({ canManageBoards: true }));
    expect(focusables(spot())).toHaveLength(0);
  });

  it("follows the open slot: Sprint, then Dashboard", () => {
    const { rerender } = render(tree({ canManageBoards: true }));
    expect(screen.getByRole("button", { name: "Board actions for Sprint" })).toBeInTheDocument();
    nav.pathname = `${BASE}/boards/team-dash`;
    rerender(tree({ canManageBoards: true }));
    expect(screen.getByRole("button", { name: "Board actions for Dashboard" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Board actions for Sprint" })).toBeNull();
  });

  it("the rename box shows the board's name, not the slot label", () => {
    render(tree({ canManageBoards: true }));
    spotMenu("Sprint");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename board" }));
    expect((screen.getByPlaceholderText("Board name") as HTMLInputElement).value).toBe("Main Sprint");
  });

  it("deleting the current board pushes to the project root and puts focus on More", async () => {
    render(tree({ canManageBoards: true }));
    spotMenu("Sprint");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete board" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Delete board$/ })));
    expect(global.fetch).toHaveBeenCalledWith(`/api/v1/orgs/org1/projects/proj1/boards/${sprint.id}`, { method: "DELETE" });
    expect(nav.push).toHaveBeenCalledWith(BASE);
    // The router is mocked, so the old "⋯" stays on the page: focus must still go to More.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^More/ })));
  });
});

describe("TeamLayoutTabs: More is just links (USMCPO-98 item 5)", () => {
  it("a manager's More lists the boards with no '… actions' rows", () => {
    render(tree({ canManageBoards: true }));
    openMore();
    expect(screen.getByRole("menuitem", { name: "Ops Kanban" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Risk Table" })).toBeInTheDocument();
    expect(screen.queryAllByRole("menuitem", { name: / actions$/ })).toEqual([]);
  });

  it("an owner's widget board in More has no '… actions' row either", () => {
    const ownDash = b(7, "My Dash", "DASHBOARD");
    render(tree({ boards: [sprint, dash, kanban, ownDash], ownedBoardIds: [ownDash.id] }));
    openMore();
    expect(screen.getByRole("menuitem", { name: "My Dash" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "My Dash actions" })).toBeNull();
  });
});

describe("TeamLayoutTabs: More arranging", () => {
  const arrange = () => {
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Arrange More…" }));
    return screen.getByRole("dialog");
  };
  const moreOrder = () => {
    openMore();
    const labels = screen.getAllByRole("menuitem").filter((m) => m.tagName === "A").map((m) => m.textContent);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    return labels;
  };

  it("the first move from empty prefs moves the entry, writing only layoutMoreOrder", async () => {
    render(tree());
    const dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Move Risk Table up" })));
    expect(putBodies()).toEqual([{ layoutMoreOrder: [tok(table), tok(kanban), "feature:kpi", "feature:files"] }]);
  });

  it("hide and show write only layoutHiddenIds, and the Hidden submenu shows it", async () => {
    render(tree());
    const dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Hide Ops Kanban" })));
    expect(putBodies()).toEqual([{ layoutHiddenIds: [tok(kanban)] }]);
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Show Ops Kanban" })));
    expect(putBodies()[1]).toEqual({ layoutHiddenIds: [] });
    for (const body of putBodies()) {
      expect(Object.keys(body).every((k) => k === "layoutHiddenIds" || k === "layoutMoreOrder")).toBe(true);
    }
  });

  it("Show from the Hidden submenu", async () => {
    render(tree({}, { layoutHiddenIds: [tok(kanban)] }));
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: /Hidden \(1\)/ }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Show Ops Kanban" })));
    expect(putBodies()).toEqual([{ layoutHiddenIds: [] }]);
  });

  it("no PUT body ever carries an old strip key", async () => {
    render(tree());
    let dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Move Risk Table up" })));
    dlg = screen.getByRole("dialog");
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Hide KPIs" })));
    const OLD = ["hiddenBoardIds", "hiddenFeatureTabs", "tabOrder", "featureTabLabels", "defaultTab", "settings"];
    expect(putBodies().length).toBe(2);
    for (const body of putBodies()) for (const k of OLD) expect(body).not.toHaveProperty(k);
  });

  it("hide → move → team change (a More board now fills a slot) → change back keeps that board's saved position", async () => {
    render(tree({ boards: [sprintA, sprintB, kanban, table] }, { teamId: A }));
    // On A: Bravo Sprint is in More (boards by sortOrder, then features).
    expect(moreOrder()).toEqual(["Ops Kanban", "Risk Table", "Bravo Sprint", "KPIs", "Files"]);
    let dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Hide KPIs" })));
    dlg = screen.getByRole("dialog");
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Move Bravo Sprint up" })));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(moreOrder()).toEqual(["Ops Kanban", "Bravo Sprint", "Risk Table", "Files"]);
    // Switch to B: Bravo Sprint fills the slot; Alpha Sprint is in More. Move again.
    await act(async () => void switchTeam(B));
    expect(moreOrder()).toEqual(["Ops Kanban", "Risk Table", "Files", "Alpha Sprint"]);
    dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Move Files up" })));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(putBodies().at(-1)).toEqual({
      layoutMoreOrder: [tok(kanban), tok(sprintB), "feature:files", "feature:kpi", tok(table), tok(sprintA)],
    });
    // Back to A: Bravo Sprint is back in More at its saved place (second).
    await act(async () => void switchTeam(A));
    expect(moreOrder()).toEqual(["Ops Kanban", "Bravo Sprint", "Files", "Risk Table"]);
  });

  it("a hidden board stays hidden across team changes: hide A's board on B, go to A, hide another, back to B", async () => {
    render(tree({ boards: [sprintA, sprintB, kanban, table] }, { teamId: B }));
    let dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Hide Alpha Sprint" })));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await act(async () => void switchTeam(A));
    // Alpha Sprint fills the Sprint slot now (hiding never touches slots).
    expect(screen.getByRole("link", { name: "Sprint" })).toHaveAttribute("href", `${BASE}/boards/alpha-sprint`);
    dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Hide Risk Table" })));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await act(async () => void switchTeam(B));
    expect(moreOrder()).not.toContain("Alpha Sprint");
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: /Hidden \(2\)/ }));
    expect(screen.getByRole("menuitem", { name: "Show Alpha Sprint" })).toBeInTheDocument();
  });

  it("two quick writes keep both keys: the second PUT starts after the first resolves", async () => {
    let release!: () => void;
    const order: string[] = [];
    global.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(init!.body as string);
      order.push(`start:${Object.keys(body)[0]}`);
      if (order.length === 1) await new Promise<void>((r) => (release = r));
      order.push(`end:${Object.keys(body)[0]}`);
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    render(tree());
    const dlg = arrange();
    await act(async () => {
      fireEvent.click(within(dlg).getByRole("button", { name: "Hide Ops Kanban" }));
    });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Move Files up" }));
    });
    expect(order).toEqual(["start:layoutHiddenIds"]);
    await act(async () => release());
    expect(order).toEqual(["start:layoutHiddenIds", "end:layoutHiddenIds", "start:layoutMoreOrder", "end:layoutMoreOrder"]);
  });

  it("a row kebab in Arrange More carries the board's actions", () => {
    render(tree({ canManageBoards: true }));
    const dlg = arrange();
    fireEvent.click(within(dlg).getByRole("button", { name: "Board actions for Ops Kanban" }));
    expect(menuLabels()).toEqual(["Rename board", "Delete board"]);
  });
});

// USMCPO-98 item 5: board actions live in Arrange More; focus after their dialogs.
describe("TeamLayoutTabs: board actions in Arrange More", () => {
  const ownDash = b(7, "My Dash", "DASHBOARD");
  const plan = b(8, "Release Plan", "ROADMAP");
  const arrange = () => {
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Arrange More…" }));
    return screen.getByRole("dialog");
  };
  const rowMenu = (dlg: HTMLElement, name: string) => {
    fireEvent.click(within(dlg).getByRole("button", { name: `Board actions for ${name}` }));
    return menuLabels();
  };
  const moreButton = () => screen.getByRole("button", { name: /^More/ });

  it("permissions as before: manager Rename + Delete; plain member none; owner of a widget board all four", () => {
    render(tree({ canManageBoards: true }));
    expect(rowMenu(arrange(), "Ops Kanban")).toEqual(["Rename board", "Delete board"]);
    cleanup();
    render(tree());
    expect(within(arrange()).queryByRole("button", { name: "Board actions for Ops Kanban" })).toBeNull();
    cleanup();
    render(tree({ boards: [sprint, dash, kanban, ownDash], ownedBoardIds: [ownDash.id] }));
    expect(rowMenu(arrange(), "My Dash")).toEqual(["Rename board", "Edit layout: My Dash", "Edit my layout: My Dash", "Delete board"]);
  });

  it("the same manager actions on a Hidden row and on a roadmap row", () => {
    render(tree({ canManageBoards: true }, { layoutHiddenIds: [tok(kanban)] }));
    expect(rowMenu(arrange(), "Ops Kanban")).toEqual(["Rename board", "Delete board"]);
    cleanup();
    render(tree({ canManageBoards: true, boards: [sprint, dash, kanban, table, plan] }));
    expect(rowMenu(arrange(), "Release Plan")).toEqual(["Rename board", "Delete board"]);
  });

  it("Rename from a row closes Arrange, opens the rename box for that board, and Escape puts focus on More", async () => {
    const user = userEvent.setup();
    render(tree({ canManageBoards: true }));
    const dlg = arrange();
    await user.click(within(dlg).getByRole("button", { name: "Board actions for Ops Kanban" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename board" }));
    expect(screen.queryByRole("dialog", { name: "Arrange More" })).toBeNull();
    const input = screen.getByPlaceholderText("Board name") as HTMLInputElement;
    expect(input.value).toBe("Ops Kanban");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
  });

  it("Delete from a row names that board, and Cancel puts focus on More", async () => {
    const user = userEvent.setup();
    render(tree({ canManageBoards: true }));
    await user.click(within(arrange()).getByRole("button", { name: "Board actions for Ops Kanban" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete board" }));
    expect(screen.queryByRole("dialog", { name: "Arrange More" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Delete board?" })).toHaveTextContent('"Ops Kanban"');
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
  });

  it("from the slot \"⋯\" (opened by keyboard), Rename then Escape puts focus back on that \"⋯\"; same for Delete", async () => {
    const user = userEvent.setup();
    render(tree({ canManageBoards: true }));
    for (const item of ["Rename board", "Delete board"]) {
      screen.getByRole("link", { name: "Members" }).focus();
      const trigger = screen.getByRole("button", { name: "Board actions for Sprint" });
      trigger.focus();
      await user.keyboard("{Enter}");
      await user.click(await screen.findByRole("menuitem", { name: item }));
      if (item === "Rename board") await user.keyboard("{Escape}");
      else await user.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Board actions for Sprint" })));
    }
  });

  it("an Arrange action that only navigates leaves no stale target for a later \"⋯\" dialog", async () => {
    const user = userEvent.setup();
    render(tree({ canManageBoards: true, boards: [sprint, dash, kanban, ownDash] }));
    await user.click(within(arrange()).getByRole("button", { name: "Board actions for My Dash" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit my layout: My Dash" }));
    expect(nav.push).toHaveBeenCalledWith(`${BASE}/boards/${ownDash.id}/builder?view=mine`);
    expect(screen.queryByRole("dialog", { name: "Arrange More" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Board actions for Sprint" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename board" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Board actions for Sprint" })));
  });

  it("if the \"⋯\" is gone when the dialog closes, focus goes to More", async () => {
    const user = userEvent.setup();
    const { rerender } = render(tree({ canManageBoards: true }));
    await user.click(screen.getByRole("button", { name: "Board actions for Sprint" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename board" }));
    rerender(tree({ canManageBoards: true, boards: [dash, kanban, table] }));
    expect(screen.queryByRole("button", { name: "Board actions for Sprint" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
  });
});

// USMCPO-98 item 4: roadmap boards sit in Roadmap & Goals while the feature is on.
describe("TeamLayoutTabs: roadmap boards", () => {
  const plan = b(8, "Release Plan", "ROADMAP");
  const boards = [sprint, dash, kanban, table, plan];
  const planHref = `${BASE}/boards/release-plan`;
  const arrange = () => {
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Arrange More…" }));
    return screen.getByRole("dialog");
  };
  const rgButton = () => screen.getByRole("button", { name: /Roadmap & Goals/ });

  it("Roadmap & Goals lists it under a Boards label; More does not", () => {
    render(tree({ boards }));
    fireEvent.click(rgButton());
    const group = screen.getByRole("group");
    expect(within(group).getByText("Boards")).toBeInTheDocument();
    expect(within(group).getByRole("menuitem", { name: "Release Plan" })).toHaveAttribute("href", planHref);
    expect(screen.getByRole("menuitem", { name: "Roadmap" })).toHaveAttribute("href", `${BASE}/roadmap`);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    cleanup();
    render(tree({ boards }));
    openMore();
    expect(screen.queryByRole("menuitem", { name: "Release Plan" })).toBeNull();
  });

  it("on its page Roadmap & Goals is active and More is not; hidden, More is active instead", () => {
    nav.pathname = planHref;
    render(tree({ boards }));
    expect(rgButton()).toHaveClass("text-foreground");
    expect(screen.getByRole("button", { name: /^More/ })).not.toHaveClass("text-foreground");
    cleanup();
    render(tree({ boards }, { layoutHiddenIds: [tok(plan)] }));
    expect(rgButton()).not.toHaveClass("text-foreground");
    expect(screen.getByRole("button", { name: /^More/ })).toHaveClass("text-foreground");
  });

  it("Arrange shows it under 'In Roadmap & Goals': actions for a manager, none for a plain member", () => {
    render(tree({ boards, canManageBoards: true }));
    const dlg = arrange();
    expect(within(dlg).getByText("In Roadmap & Goals")).toBeInTheDocument();
    expect(within(dlg).getByText(/Roadmap boards sit in Roadmap & Goals/)).toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Board actions for Release Plan" })).toBeInTheDocument();
    cleanup();
    render(tree({ boards }));
    expect(within(arrange()).queryByRole("button", { name: "Board actions for Release Plan" })).toBeNull();
  });

  it("with no roadmap board, the Arrange text is today's", () => {
    render(tree());
    expect(within(arrange()).getByText("Order and hide the entries in your More menu. Only you see this.")).toBeInTheDocument();
  });

  it("Hide moves it to Hidden; Show brings it back to Roadmap & Goals", async () => {
    const { rerender } = render(tree({ boards }));
    const dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Hide Release Plan" })));
    expect(putBodies()).toEqual([{ layoutHiddenIds: [tok(plan)] }]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    rerender(tree({ boards }));
    fireEvent.click(rgButton());
    expect(screen.queryByRole("menuitem", { name: "Release Plan" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: /Hidden \(1\)/ }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Show Release Plan" })));
    expect(putBodies()[1]).toEqual({ layoutHiddenIds: [] });
    fireEvent.click(rgButton());
    expect(screen.getByRole("menuitem", { name: "Release Plan" })).toHaveAttribute("href", planHref);
  });

  it("moving a More entry keeps the roadmap board's token in its place", async () => {
    render(tree({ boards }));
    const dlg = arrange();
    await act(async () => fireEvent.click(within(dlg).getByRole("button", { name: "Move Risk Table up" })));
    expect(putBodies()).toEqual([{ layoutMoreOrder: [tok(table), tok(kanban), tok(plan), "feature:kpi", "feature:files"] }]);
  });
});

// USMCPO-98 item 1: the header publishes exact href → tab name for the breadcrumb.
describe("TeamLayoutTabs: breadcrumb tab names", () => {
  const plan = b(8, "Release Plan", "ROADMAP");
  const labels = () => useCrumbTail.getState().tail?.labels ?? null;

  it("holds the five slots, visible and hidden More boards and roadmap boards, and no feature pages", () => {
    render(tree({ boards: [sprint, dash, kanban, table, plan] }, { layoutHiddenIds: [tok(table)] }));
    expect(labels()).toEqual({
      [`${BASE}/slot/backlog`]: "Backlog",
      [`${BASE}/boards/main-sprint`]: "Sprint",
      [`${BASE}/slot/planning`]: "Planning",
      [`${BASE}/slot/review`]: "Review & Retro",
      [`${BASE}/boards/team-dash`]: "Dashboard",
      [`${BASE}/boards/ops-kanban`]: "Ops Kanban",
      [`${BASE}/boards/risk-table`]: "Risk Table",
      [`${BASE}/boards/release-plan`]: "Release Plan",
    });
  });

  it("a team switch moves the Sprint name to that team's board", async () => {
    render(tree({ boards: [sprintA, sprintB, kanban] }, { teamId: B }));
    expect(labels()![`${BASE}/boards/bravo-sprint`]).toBe("Sprint");
    expect(labels()![`${BASE}/boards/alpha-sprint`]).toBe("Alpha Sprint");
    await act(async () => void switchTeam(A));
    expect(labels()![`${BASE}/boards/alpha-sprint`]).toBe("Sprint");
    expect(labels()![`${BASE}/boards/bravo-sprint`]).toBe("Bravo Sprint");
  });

  it("a renamed board (same slug) republishes its new name; unmount clears", () => {
    const { rerender, unmount } = render(tree());
    expect(labels()![`${BASE}/boards/ops-kanban`]).toBe("Ops Kanban");
    rerender(tree({ boards: [sprint, dash, { ...kanban, name: "Ops Board" }, table] }));
    expect(labels()![`${BASE}/boards/ops-kanban`]).toBe("Ops Board");
    unmount();
    expect(useCrumbTail.getState().tail).toBeNull();
  });
});
