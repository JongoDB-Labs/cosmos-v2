// @vitest-environment jsdom
//
// USMCPO-58 1b-ii — Dashboard (Combined) with Team layout on (plan §12).
//
// Active: every widget and drill-down reads the team-stepped list, an open
// drill-down closes when the effective team changes, and Scope change and
// Carry-over read the list before the team step (1c labels them). Inactive and
// non-DASHBOARD boards (the hook is inactive for PORTFOLIO/PROGRAM): today.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EffectiveTeam } from "@/lib/projects/team-layout";

const h = vi.hoisted(() => ({ eff: { active: false } as EffectiveTeam }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "acme" }),
  usePathname: () => "/acme/projects/ACME/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("react-grid-layout", () => ({
  GridLayout: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  verticalCompactor: () => [],
}));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => h.eff, useTeamLayout: () => ({ teamLayout: true }) }));
// Record what the two panels are given; the rest of the module stays real.
vi.mock("./delivery-panels", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  ScopeChangePanel: ({ items }: { items: unknown[] }) => <div data-testid="scope-change">{items.length}</div>,
  CarryoverPanel: ({ items }: { items: unknown[] }) => <div data-testid="carryover">{items.length}</div>,
}));

import { DashboardView } from "./dashboard-view";
import { addDays, localDayKey } from "./widgets/widget-parts";

const BOARD = {
  id: "b1",
  name: "Sprint Health",
  type: "DASHBOARD",
  columns: [
    { id: "c1", key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
    { id: "c2", key: "done", name: "Done", category: "DONE", sortOrder: 1 },
  ],
};
const TEAMS = [
  { id: "tA", name: "Alpha", members: [{ userId: "uA" }] },
  { id: "tB", name: "Bravo", members: [{ userId: "uB" }] },
];
const YESTERDAY = `${addDays(localDayKey(new Date()), -1)}T00:00:00.000Z`;
const mkItem = (over: Record<string, unknown>) => ({
  id: String(over.id),
  title: String(over.title ?? "Item"),
  ticketNumber: Number(over.ticketNumber ?? 1),
  columnKey: "todo",
  priority: "MEDIUM",
  storyPoints: null,
  completedAt: null,
  dueDate: null,
  intervalId: null,
  assigneeId: null,
  teamId: null,
  createdById: "u1",
  workCategory: "BUSINESS",
  tags: [],
  customFields: {},
  ...over,
});
// Two overdue items, one per team, plus an on-time Alpha item by assignee.
const ITEMS = [
  mkItem({ id: "w1", ticketNumber: 1, title: "Alpha late", teamId: "tA", dueDate: YESTERDAY }),
  mkItem({ id: "w2", ticketNumber: 2, title: "Bravo late", teamId: "tB", dueDate: YESTERDAY }),
  mkItem({ id: "w3", ticketNumber: 3, title: "Alpha by assignee", assigneeId: "uA" }),
];

beforeEach(() => {
  h.eff = { active: false };
  vi.restoreAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      const body = u.includes("/work-item-links") || u.includes("/objectives")
        ? []
        : u.includes("/interval-changes")
        ? { changes: [], truncated: false }
        : u.endsWith("/teams")
        ? TEAMS
        : u.includes("/boards/")
        ? BOARD
        : u.includes("/work-items") && !u.includes("work-item-types")
        ? ITEMS
        : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});

function renderBoard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={qc}>
      <DashboardView orgId="o1" projectId="p1" projectKey="ACME" boardId="b1" />
    </QueryClientProvider>
  );
  const r = render(ui());
  return { ...r, rerenderSame: () => r.rerender(ui()) };
}

const slippage = async (n: string) =>
  waitFor(() =>
    screen.getAllByTestId("metric-schedule-slippage").forEach((m) => expect(m).toHaveTextContent(n)),
  );

describe("DashboardView — Team layout", () => {
  it("CONTROL: inactive counts every team's late items", async () => {
    renderBoard();
    await slippage("2");
  });

  it("active: widgets count only the effective team's items", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    renderBoard();
    await slippage("1");
  });

  it("an open drill-down closes when the effective team changes", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    const r = renderBoard();
    await slippage("1");
    fireEvent.click(screen.getAllByRole("button", { name: /Schedule Slippage/ })[0]);
    expect(await screen.findByRole("button", { name: /ACME-1/ })).toBeTruthy();
    h.eff = { active: true, teamId: "tB", locked: false };
    r.rerenderSame();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("CONTROL: the drill-down stays open across a rerender with the same team", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    const r = renderBoard();
    await slippage("1");
    fireEvent.click(screen.getAllByRole("button", { name: /Schedule Slippage/ })[0]);
    expect(await screen.findByRole("button", { name: /ACME-1/ })).toBeTruthy();
    h.eff = { active: true, teamId: "tA", locked: false };
    r.rerenderSame();
    await new Promise((res) => setTimeout(res, 30));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Scope change and Carry-over get the list before the team step", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    renderBoard();
    await slippage("1");
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    await waitFor(() => expect(screen.getByTestId("scope-change")).toHaveTextContent("3"));
    expect(screen.getByTestId("carryover")).toHaveTextContent("3");
  });
});

describe("DashboardView — team roster (Team layout)", () => {
  const withTeams = (teams: () => Promise<Response>) => {
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url).endsWith("/teams") ? teams() : base(url, init),
    );
  };

  it("with a team picked, waits for the roster instead of painting a short board", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    let release = () => {};
    withTeams(() => new Promise((r) => (release = () => r(new Response(JSON.stringify(TEAMS), { status: 200 })))));
    renderBoard();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryAllByTestId("metric-schedule-slippage")).toHaveLength(0);
    release();
    await slippage("1");
  });

  it("a failed roster read shows an error", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    withTeams(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    renderBoard();
    expect(await screen.findByText("Failed to load teams")).toBeTruthy();
  });

  it("CONTROL: inactive does not wait for the roster", async () => {
    withTeams(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    renderBoard();
    await slippage("2");
  });
});
