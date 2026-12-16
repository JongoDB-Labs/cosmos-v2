// @vitest-environment jsdom
//
// USMCPO-58 1b moved the board actions (rename, edit layout, edit my layout,
// delete) out of the old strip into a hook shared with the Team layout header.
// These pin the old strip's switch-off behaviour across that move: the full
// menu order per gate, the requests, and where deleting the current board goes.
// They pass on the code before the move too.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const nav = vi.hoisted(() => ({ pathname: "/acme/projects/PROJ/boards/team-dash", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push, refresh: nav.refresh }),
}));

import { ProjectBoardTabs } from "./board-tabs";

const boards = [
  { id: "d1", name: "Team Dash", type: "DASHBOARD", slug: "team-dash" },
  { id: "s1", name: "Sprint", type: "SCRUM", slug: "sprint" },
];
const base = {
  orgSlug: "acme",
  projectKey: "PROJ",
  orgId: "org1",
  projectId: "proj1",
  boards,
  enabledFeatures: ["okr"],
  canSetProjectDefault: true,
};

let fetchMock: ReturnType<typeof vi.fn>;
afterEach(cleanup);
beforeEach(() => {
  nav.pathname = "/acme/projects/PROJ/boards/team-dash";
  nav.push.mockClear();
  nav.refresh.mockClear();
  fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: async () => ({}) }));
  global.fetch = fetchMock as unknown as typeof fetch;
});

const open = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Tab actions for ${name}` }));
const labels = () => screen.queryAllByRole("menuitem").map((m) => m.textContent);

describe("old strip menus after the board-actions move (switch off)", () => {
  it("manager: full order on a dashboard board", () => {
    render(<ProjectBoardTabs {...base} canManageBoards />);
    open("Team Dash");
    expect(labels()).toEqual([
      "Rename board",
      "Edit layout: Team Dash",
      "Edit my layout: Team Dash",
      "Set as my default",
      "Set as default for everyone",
      "Move left",
      "Move right",
      "Hide tab",
      "Delete board",
    ]);
  });

  it("manager: full order on a scrum board", () => {
    render(<ProjectBoardTabs {...base} canManageBoards />);
    open("Sprint");
    expect(labels()).toEqual([
      "Rename board",
      "Set as my default",
      "Set as default for everyone",
      "Move left",
      "Move right",
      "Hide tab",
      "Delete board",
    ]);
  });

  it("board owner: their own dashboard gets the board items; another board does not", () => {
    render(<ProjectBoardTabs {...base} canSetProjectDefault={false} ownedBoardIds={["d1"]} />);
    open("Team Dash");
    expect(labels()).toEqual([
      "Rename board",
      "Edit layout: Team Dash",
      "Edit my layout: Team Dash",
      "Set as default",
      "Move left",
      "Move right",
      "Hide tab",
      "Delete board",
    ]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    cleanup();
    render(<ProjectBoardTabs {...base} canSetProjectDefault={false} ownedBoardIds={["d1"]} />);
    open("Sprint");
    expect(labels()).toEqual(["Set as default", "Move left", "Move right", "Hide tab"]);
  });

  it("plain member: only Edit my layout among the board items", () => {
    render(<ProjectBoardTabs {...base} canSetProjectDefault={false} />);
    open("Team Dash");
    expect(labels()).toEqual(["Edit my layout: Team Dash", "Set as default", "Move left", "Move right", "Hide tab"]);
  });

  it("board rename PUTs boards/{id} with { name }", async () => {
    render(<ProjectBoardTabs {...base} canManageBoards />);
    open("Sprint");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename board" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Rename board");
    const input = screen.getByPlaceholderText("Board name");
    fireEvent.change(input, { target: { value: "Sprint 2" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/orgs/org1/projects/proj1/boards/s1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Sprint 2" }),
    });
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("feature-tab rename PUTs tab-prefs with featureTabLabels only", async () => {
    render(<ProjectBoardTabs {...base} featureTabLabels={{ goal: "Aims" }} />);
    open("OKRs");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename tab" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Rename tab");
    expect(screen.getByRole("dialog")).toHaveTextContent("Give this tab a new label (just for you).");
    fireEvent.change(screen.getByPlaceholderText("Tab label"), { target: { value: "Key results" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    const call = fetchMock.mock.calls.at(-1)!;
    expect(call[0]).toBe("/api/v1/orgs/org1/projects/proj1/tab-prefs");
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ featureTabLabels: { goal: "Aims", okr: "Key results" } });
  });

  it("deleting the current board pushes to the first other board", async () => {
    render(<ProjectBoardTabs {...base} canManageBoards />);
    open("Team Dash");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete board" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Delete board$/ })));
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/orgs/org1/projects/proj1/boards/d1", { method: "DELETE" });
    expect(nav.push).toHaveBeenCalledWith("/acme/projects/PROJ/boards/sprint");
  });

  it("deleting the last board pushes to the project root; deleting another board does not push", async () => {
    render(<ProjectBoardTabs {...base} boards={[boards[0]]} canManageBoards />);
    open("Team Dash");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete board" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Delete board$/ })));
    expect(nav.push).toHaveBeenCalledWith("/acme/projects/PROJ");
    cleanup();
    nav.push.mockClear();
    render(<ProjectBoardTabs {...base} canManageBoards />);
    open("Sprint");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete board" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Delete board$/ })));
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.refresh).toHaveBeenCalled();
  });
});
