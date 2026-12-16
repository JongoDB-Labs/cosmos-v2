// @vitest-environment jsdom
//
// USMCPO-58 1b-ii — Backlog with Team layout on (plan §12, §15).
//
// With the effective team active the Backlog shows the picked team's work
// (`itemMatchesTeam`: an item's own team wins, else its assignee's teams),
// hides the FilterBar's Team control, hides done AND cancelled items by default
// (including a custom CANCELLED status, archived or not, on a board with no
// columns of its own) and starts new items in the picked team. Inactive: today.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EffectiveTeam } from "@/lib/projects/team-layout";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

const h = vi.hoisted(() => ({
  eff: { active: false } as EffectiveTeam,
  statusesFail: false,
  teams: "ok" as "ok" | "hold" | "fail",
  releaseTeams: () => {},
  items: [] as Record<string, unknown>[],
  onDragEnd: null as null | ((e: unknown) => void),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: (p: { initialTeamId?: string }) => (
    <button type="button" data-team={p.initialTeamId ?? ""}>
      New work item
    </button>
  ),
}));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => h.eff }));
// Keep dnd-kit real but capture the drop handler, so a reorder can be driven.
vi.mock("@dnd-kit/core", async (orig) => {
  const actual = (await orig()) as typeof import("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (p: Parameters<typeof actual.DndContext>[0]) => {
      h.onDragEnd = (p.onDragEnd as (e: unknown) => void) ?? null;
      return <actual.DndContext {...p} />;
    },
  };
});

// A slot-created BACKLOG board has no columns of its own.
const BOARD = { id: "b1", columns: [] };
const TEAMS = [
  { id: "tA", name: "Alpha", members: [{ userId: "uA" }] },
  { id: "tB", name: "Bravo", members: [{ userId: "uB" }] },
  { id: "tC", name: "Charlie", members: [] },
];
// Every status, archived included: "obe" is a custom CANCELLED status, "gone"
// an archived custom CANCELLED one.
const STATUSES = [
  { key: "todo", name: "To Do", category: "TODO" },
  { key: "done", name: "Done", category: "DONE" },
  { key: "obe", name: "OBE", category: "CANCELLED" },
  { key: "gone", name: "Gone", category: "CANCELLED", archivedAt: "2026-01-01T00:00:00Z" },
];
const row = (id: string, title: string, extra: Record<string, unknown>) => ({
  id,
  ticketNumber: Number(id.replace(/\D/g, "")) || 1,
  title,
  columnKey: "todo",
  priority: "MEDIUM",
  assigneeId: null,
  teamId: null,
  intervalId: null,
  sortOrder: 0,
  ...extra,
});
const DEFAULT_ITEMS = [
  row("w1", "Alpha own item", { teamId: "tA" }),
  row("w2", "Alpha assignee item", { assigneeId: "uA" }),
  row("w3", "Bravo own item", { teamId: "tB" }),
  row("w4", "Alpha done item", { teamId: "tA", columnKey: "done" }),
  row("w5", "Alpha OBE item", { teamId: "tA", columnKey: "obe" }),
  row("w6", "Alpha archived-status item", { teamId: "tA", columnKey: "gone" }),
];

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn((url: string) => {
    if (url === "/api/v1/me") return Promise.resolve({ id: "me", email: "me@x.com", displayName: "Me" });
    if (url.endsWith("/boards/b1")) return Promise.resolve(BOARD);
    if (url.endsWith("/work-items")) return Promise.resolve(h.items);
    if (url.endsWith("/teams")) {
      if (h.teams === "fail") return Promise.reject(new Error("teams down"));
      if (h.teams === "hold") return new Promise((r) => (h.releaseTeams = () => r(TEAMS)));
      return Promise.resolve(TEAMS);
    }
    if (url.endsWith("/statuses?archived=true")) {
      return h.statusesFail ? Promise.reject(new Error("boom")) : Promise.resolve(STATUSES);
    }
    return Promise.resolve([]);
  }),
}));

import { BacklogView } from "./backlog-view";

function renderBacklog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={qc}>
      <BacklogView orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />
    </QueryClientProvider>
  );
  const r = render(ui());
  return { ...r, rerenderSame: () => r.rerender(ui()) };
}

/** The Team control lives behind "More filters". */
const openMoreFilters = () => fireEvent.click(screen.getByRole("button", { name: /More filters/ }));

const teamA: EffectiveTeam = { active: true, teamId: "tA", locked: false };

beforeEach(() => {
  h.eff = { active: false };
  h.statusesFail = false;
  h.teams = "ok";
  h.onDragEnd = null;
  h.items = DEFAULT_ITEMS;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BacklogView — Team layout active", () => {
  it("shows the team's own and assignee items, not another team's, and hides done and cancelled", async () => {
    h.eff = teamA;
    renderBacklog();
    await screen.findByText("Alpha own item");
    expect(screen.getByText("Alpha assignee item")).toBeTruthy();
    expect(screen.queryByText("Bravo own item")).toBeNull();
    await waitFor(() => expect(screen.queryByText("Alpha done item")).toBeNull());
    expect(screen.queryByText("Alpha OBE item")).toBeNull();
    expect(screen.queryByText("Alpha archived-status item")).toBeNull();
  });

  it("the toggle shows done and cancelled items again", async () => {
    h.eff = teamA;
    renderBacklog();
    await screen.findByText("Alpha own item");
    await waitFor(() => expect(screen.queryByText("Alpha OBE item")).toBeNull());
    fireEvent.click(screen.getByLabelText("Show done and cancelled"));
    expect(screen.getByText("Alpha done item")).toBeTruthy();
    expect(screen.getByText("Alpha OBE item")).toBeTruthy();
    expect(screen.getByText("Alpha archived-status item")).toBeTruthy();
    expect(screen.queryByText("Hide done")).toBeNull();
  });

  it("fails open: with the statuses request failing nothing is hidden", async () => {
    h.eff = teamA;
    h.statusesFail = true;
    renderBacklog();
    await screen.findByText("Alpha own item");
    expect(screen.getByText("Alpha done item")).toBeTruthy();
    expect(screen.getByText("Alpha OBE item")).toBeTruthy();
  });

  it("All teams keeps every team's items", async () => {
    h.eff = { active: true, teamId: null, locked: false };
    renderBacklog();
    await screen.findByText("Alpha own item");
    expect(screen.getByText("Bravo own item")).toBeTruthy();
  });

  it("hides the FilterBar Team control and starts new items in the team", async () => {
    h.eff = teamA;
    renderBacklog();
    await screen.findByText("Alpha own item");
    openMoreFilters();
    expect(screen.getByRole("button", { name: /Fewer filters/ })).toBeTruthy();
    expect(screen.queryByLabelText("Filter by team")).toBeNull();
    expect(screen.getByText("New work item").getAttribute("data-team")).toBe("tA");
  });

  it("empty: the team step leaves nothing → names the team", async () => {
    h.eff = { active: true, teamId: "tC", locked: false };
    renderBacklog();
    expect(await screen.findByText("No items for Charlie in this backlog.")).toBeTruthy();
  });

  it("empty: only done or cancelled remain → says so and offers the toggle", async () => {
    h.eff = teamA;
    h.items = [row("w4", "Alpha done item", { teamId: "tA", columnKey: "done" })];
    renderBacklog();
    expect(await screen.findByText("Everything here is done or cancelled.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show done and cancelled" }));
    expect(screen.getByText("Alpha done item")).toBeTruthy();
  });
});

describe("BacklogView — Team layout inactive (today)", () => {
  it("no team step, today's Hide done, the Team control and a blank new-item team", async () => {
    renderBacklog();
    await screen.findByText("Alpha own item");
    expect(screen.getByText("Bravo own item")).toBeTruthy();
    expect(screen.getByText("Alpha OBE item")).toBeTruthy();
    expect(screen.getByText("Hide done")).toBeTruthy();
    expect(screen.queryByLabelText("Show done and cancelled")).toBeNull();
    openMoreFilters();
    expect(await screen.findByLabelText("Filter by team")).toBeTruthy();
    expect(screen.getByText("New work item").getAttribute("data-team")).toBe("");
  });

  it("switching on swaps the toggle without a remount", async () => {
    const r = renderBacklog();
    await screen.findByText("Alpha own item");
    const node = screen.getByText("Alpha own item");
    h.eff = teamA;
    r.rerenderSame();
    await screen.findByLabelText("Show done and cancelled");
    expect(screen.getByText("Alpha own item")).toBe(node);
    expect(screen.queryByText("Bravo own item")).toBeNull();
  });
});

describe("BacklogView — team roster (Team layout)", () => {
  it("with a team picked, shows no items until the roster lands, then the assignee item too", async () => {
    h.eff = teamA;
    h.teams = "hold";
    renderBacklog();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Alpha own item")).toBeNull();
    h.releaseTeams();
    expect(await screen.findByText("Alpha assignee item")).toBeTruthy();
  });

  it("a failed roster read shows an error, not a silently short list", async () => {
    h.eff = teamA;
    h.teams = "fail";
    renderBacklog();
    expect(await screen.findByText("Failed to load teams")).toBeTruthy();
    expect(screen.queryByText("Alpha own item")).toBeNull();
  });

  it("CONTROL: inactive does not wait for the roster", async () => {
    h.teams = "fail";
    renderBacklog();
    expect(await screen.findByText("Bravo own item")).toBeTruthy();
  });
});

describe("BacklogView — reorder with a team picked", () => {
  const sortPuts = async () => {
    const { jsonFetch } = await import("@/lib/query/json-fetcher");
    return vi
      .mocked(jsonFetch)
      .mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")
      .map(([url, init]) => [String(url).split("/").pop(), JSON.parse(String((init as RequestInit).body)).sortOrder]);
  };

  it("keeps hidden rows in place: only the shown rows move, with unique ranks", async () => {
    // Full order: w1 (Alpha) 0, w3 (Bravo, hidden) 1, w2 (Alpha) 2.
    h.items = [
      row("w1", "Alpha own item", { teamId: "tA", sortOrder: 0 }),
      row("w3", "Bravo own item", { teamId: "tB", sortOrder: 1 }),
      row("w2", "Alpha assignee item", { assigneeId: "uA", sortOrder: 2 }),
    ];
    h.eff = teamA;
    renderBacklog();
    await screen.findByText("Alpha assignee item");
    // Drop w2 onto w1: shown order becomes w2, w1.
    act(() => h.onDragEnd?.({ active: { id: "w2" }, over: { id: "w1" } }));
    await waitFor(async () => expect((await sortPuts()).length).toBeGreaterThan(0));
    expect(Object.fromEntries(await sortPuts())).toEqual({ w2: 0, w1: 2 });
  });

  it("CONTROL: inactive, nothing hidden, is plain 0..n", async () => {
    h.items = [
      row("w1", "Alpha own item", { teamId: "tA", sortOrder: 0 }),
      row("w3", "Bravo own item", { teamId: "tB", sortOrder: 1 }),
      row("w2", "Alpha assignee item", { assigneeId: "uA", sortOrder: 2 }),
    ];
    renderBacklog();
    await screen.findByText("Alpha assignee item");
    act(() => h.onDragEnd?.({ active: { id: "w2" }, over: { id: "w1" } }));
    await waitFor(async () => expect((await sortPuts()).length).toBeGreaterThan(0));
    expect(Object.fromEntries(await sortPuts())).toEqual({ w2: 0, w1: 1, w3: 2 });
  });

  it("CONTROL: inactive with a hidden row keeps today's plain 0..n of the shown rows", async () => {
    // Switch off: no change. Hide done hides w4; the reorder still numbers only
    // the shown rows 0..n, as before this phase.
    h.items = [
      row("w1", "Alpha own item", { teamId: "tA", sortOrder: 0 }),
      row("w4", "Alpha done item", { teamId: "tA", columnKey: "done", sortOrder: 1 }),
      row("w2", "Alpha assignee item", { assigneeId: "uA", sortOrder: 2 }),
    ];
    renderBacklog();
    await screen.findByText("Alpha done item");
    act(() => screen.getByRole("checkbox", { name: /hide done/i }).click());
    await waitFor(() => expect(screen.queryByText("Alpha done item")).toBeNull());
    act(() => h.onDragEnd?.({ active: { id: "w2" }, over: { id: "w1" } }));
    await waitFor(async () => expect((await sortPuts()).length).toBeGreaterThan(0));
    expect(Object.fromEntries(await sortPuts())).toEqual({ w2: 0, w1: 1 });
  });
});
