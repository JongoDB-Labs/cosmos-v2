// @vitest-environment jsdom
//
// USMCPO-58 1b: the Team layout header. Seven tabs (five slots, Roadmap &
// Goals, More) then Members; slot and More board actions under today's gates;
// More's hide/move write only the two new keys.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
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
    const names = [...container.querySelectorAll("a, button")]
      .map((el) => el.textContent?.trim())
      .filter((t) => ["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Roadmap & Goals", "More", "Members"].includes(t ?? ""));
    expect(names).toEqual(["Backlog", "Sprint", "Planning", "Review & Retro", "Dashboard", "Roadmap & Goals", "More", "Members"]);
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

describe("TeamLayoutTabs: board actions under today's gates", () => {
  const slotMenu = (label: string) => {
    fireEvent.click(screen.getByRole("button", { name: `Tab actions for ${label}` }));
    return menuLabels();
  };

  it("manager: SCRUM slot gets Rename and Delete; DASHBOARD slot also the two layout items", () => {
    render(tree({ canManageBoards: true }));
    expect(slotMenu("Sprint")).toEqual(["Rename board", "Delete board"]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    cleanup();
    render(tree({ canManageBoards: true }));
    expect(slotMenu("Dashboard")).toEqual(["Rename board", "Edit layout: Team Dash", "Edit my layout: Team Dash", "Delete board"]);
  });

  it("the board's owner gets the same on their own board", () => {
    render(tree({ ownedBoardIds: [dash.id] }));
    expect(slotMenu("Dashboard")).toEqual(["Rename board", "Edit layout: Team Dash", "Edit my layout: Team Dash", "Delete board"]);
  });

  it("a plain member: Edit my layout on a DASHBOARD slot, no menu on a SCRUM slot; never Hide, Move or Set default", () => {
    render(tree());
    expect(screen.queryByRole("button", { name: "Tab actions for Sprint" })).toBeNull();
    const labels = slotMenu("Dashboard");
    expect(labels).toEqual(["Edit my layout: Team Dash"]);
    expect(labels.join()).not.toMatch(/Hide|Move|default/);
  });

  it("the rename box shows the board's name, not the slot label", () => {
    render(tree({ canManageBoards: true }));
    slotMenu("Sprint");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename board" }));
    expect((screen.getByPlaceholderText("Board name") as HTMLInputElement).value).toBe("Main Sprint");
  });

  it("deleting the current board pushes to the project root", async () => {
    render(tree({ canManageBoards: true }));
    slotMenu("Sprint");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete board" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Delete board$/ })));
    expect(global.fetch).toHaveBeenCalledWith(`/api/v1/orgs/org1/projects/proj1/boards/${sprint.id}`, { method: "DELETE" });
    expect(nav.push).toHaveBeenCalledWith(BASE);
  });

  it("a More board shows its '<name> actions' submenu with today's items per gate; none without items", () => {
    render(tree({ canManageBoards: true }));
    openMore();
    expect(screen.getByRole("menuitem", { name: "Ops Kanban actions" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Ops Kanban actions" }));
    expect(menuLabels()).toEqual(expect.arrayContaining(["Rename board", "Delete board"]));
    cleanup();
    // Plain member: a KANBAN board has no items, so no submenu.
    render(tree());
    openMore();
    expect(screen.queryByRole("menuitem", { name: "Ops Kanban actions" })).toBeNull();
    cleanup();
    // Owner of a widget board in More.
    const ownDash = b(7, "My Dash", "DASHBOARD");
    render(tree({ boards: [sprint, dash, kanban, ownDash], ownedBoardIds: [ownDash.id] }));
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "My Dash actions" }));
    expect(menuLabels()).toEqual(expect.arrayContaining(["Rename board", "Edit layout: My Dash", "Edit my layout: My Dash", "Delete board"]));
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
