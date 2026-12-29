// @vitest-environment jsdom
//
// USMCPO-58 1b-ii — the Sprint (SCRUM) Kanban with Team layout on (plan §12, §13).
//
// Active: the header's team replaces the FilterBar's team. `?team=` and a
// FilterBar team stay stored (and in the URL) but do nothing, the Team control
// is hidden, "More filters" does not count it, and switching off applies it
// again on the same mounted board. With the query language on, the team step
// runs after the query. The board also reports the sprint's points (USMCPO-109 B3).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";
import type { EffectiveTeam } from "@/lib/projects/team-layout";
import type { PointsReport } from "./kanban-board";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!("EventSource" in globalThis)) {
  globalThis.EventSource = class {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  } as unknown as typeof EventSource;
}

const h = vi.hoisted(() => ({
  eff: { active: false } as EffectiveTeam,
  search: "",
  replace: vi.fn(),
  // Points tests: what the server answers.
  srv: {
    items: null as unknown[] | null,
    itemsStatus: 200,
    statuses: null as unknown[] | null,
    statusesStatus: 200,
    holdBoard: {} as Record<string, Promise<void> | undefined>,
  },
  realtime: null as null | (() => void),
}));
vi.mock("@/hooks/use-work-item-realtime", () => ({
  useWorkItemRealtime: (_o: string, _p: string, cb: () => void) => {
    h.realtime = cb;
  },
}));

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: h.replace, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => h.eff, useTeamLayout: () => ({ teamLayout: false }) }));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: (p: { initialTeamId?: string }) => (
    <button type="button" data-testid="new-item" data-team={p.initialTeamId ?? ""}>
      New work item
    </button>
  ),
}));

import { KanbanBoard } from "./kanban-board";

const SPRINT = "22222222-2222-4222-8222-222222222222";
const OTHER_SPRINT = "33333333-3333-4333-8333-333333333333";
const TEAMS = [
  { id: "tA", name: "Alpha", members: [{ userId: "uA" }] },
  { id: "tB", name: "Bravo", members: [{ userId: "uB" }] },
];
const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };

function item(id: string, title: string, extra: Record<string, unknown>) {
  return {
    id, orgId: "o1", projectId: "p1", workItemTypeId: "t1", title, description: "",
    columnKey: "todo", priority: "MEDIUM", assigneeId: null, assignees: [], parentId: null, intervalId: SPRINT,
    ticketNumber: Number(id.slice(1)), tags: [], customFields: {}, archivedAt: null, teamId: null,
    sortOrder: Number(id.slice(1)),
    ...extra,
  };
}
const ITEMS = [
  item("w1", "Alpha own item", { teamId: "tA" }),
  item("w2", "Alpha assignee item", { assigneeId: "uA" }),
  item("w3", "Bravo own item", { teamId: "tB" }),
  item("w4", "Alpha item, other sprint", { teamId: "tA", intervalId: OTHER_SPRINT }),
];

function installFetch(opts: { cql?: boolean; holdTeams?: boolean; failTeams?: boolean } = {}) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      let body: unknown = [];
      const boardMatch = url.match(/\/boards\/(b\d)$/);
      const heldBoard = boardMatch ? h.srv.holdBoard[boardMatch[1]] : undefined;
      if (heldBoard) await heldBoard;
      if (boardMatch && boardMatch[1] !== "b1") body = { id: boardMatch[1], name: "Other", type: "SCRUM", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] };
      else if (url.endsWith("/boards/b1")) body = { id: "b1", name: "Sprint board", type: "SCRUM", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] };
      else if (url.endsWith("/work-items")) {
        if (h.srv.itemsStatus !== 200) return new Response(JSON.stringify({ error: "no" }), { status: h.srv.itemsStatus });
        body = h.srv.items ?? ITEMS;
      } else if (url.endsWith("/statuses?archived=true")) {
        if (h.srv.statusesStatus !== 200) return new Response(JSON.stringify({ error: "no" }), { status: h.srv.statusesStatus });
        body = h.srv.statuses ?? [];
      }
      else if (url.endsWith("/teams")) {
        if (opts.holdTeams) await held;
        if (opts.failTeams) return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
        body = TEAMS;
      } else if (url.endsWith("/intervals")) body = [
        { id: SPRINT, orgId: "o1", projectId: "p1", intervalKind: "SPRINT", number: 1, name: "Sprint 1", goal: "", status: "ACTIVE", startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", parentId: null, report: null },
      ];
      else if (url.endsWith("/query-language")) body = { enabled: !!opts.cql, canManage: false };
      else if (url.endsWith("/cql/schema")) body = SCHEMA;
      else if (url.endsWith("/cql/validate")) body = { valid: true, diagnostics: [] };
      else if (url.endsWith("/cql/predicate")) body = { where: {} };
      return new Response(JSON.stringify({ data: body }), { status: 200 });
    }),
  );
  return { release };
}

function renderKanban(props: { onPointsChange?: (c: PointsReport) => void; initialIntervalId?: string } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={qc}>
      <KanbanBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" {...props} />
    </QueryClientProvider>
  );
  const r = render(ui());
  return { ...r, rerenderSame: () => r.rerender(ui()) };
}

const teamA: EffectiveTeam = { active: true, teamId: "tA", locked: false };
const moreFilters = () => screen.getByRole("button", { name: /More filters|Fewer filters/ });

beforeEach(() => {
  window.history.replaceState(null, "", "/acme/projects/P1/boards/b1"); // the mocked usePathname
  h.eff = { active: false };
  h.search = "";
  h.replace.mockClear();
  h.srv = { items: null, itemsStatus: 200, statuses: null, statusesStatus: 200, holdBoard: {} };
  h.realtime = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("KanbanBoard — Team layout team step", () => {
  it("shows the effective team's own and assignee items and ignores ?team= without clearing it", async () => {
    h.eff = teamA;
    h.search = "team=tB";
    installFetch();
    renderKanban();
    expect(await screen.findByText("Alpha own item")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Alpha assignee item")).toBeTruthy());
    expect(screen.queryByText("Bravo own item")).toBeNull();
    // A FilterBar change (search) runs the URL sync; it must keep `team=`.
    fireEvent.change(screen.getByPlaceholderText("Search tickets..."), { target: { value: "item" } });
    await waitFor(() => expect(h.replace).toHaveBeenCalled());
    for (const [url] of h.replace.mock.calls) {
      expect(String(url)).toContain("q=item");
      expect(String(url)).toContain("team=tB");
    }
  });

  it("hides the Team control and does not count the stored team in More filters", async () => {
    h.eff = teamA;
    h.search = "team=tB";
    installFetch();
    renderKanban();
    await screen.findByText("Alpha own item");
    expect(moreFilters().textContent).toBe("More filters");
    fireEvent.click(moreFilters());
    expect(screen.queryByLabelText("Filter by team")).toBeNull();
  });

  it("CONTROL: inactive, ?team= filters and is counted", async () => {
    h.search = "team=tB";
    installFetch();
    renderKanban();
    expect(await screen.findByText("Bravo own item")).toBeTruthy();
    expect(screen.queryByText("Alpha own item")).toBeNull();
    // The overflow is forced open while a long-tail filter is active.
    expect(moreFilters().textContent).toContain("1");
    expect(await screen.findByLabelText("Filter by team")).toBeTruthy();
  });

  it("switching off on the same mounted board applies ?team= again", async () => {
    h.eff = teamA;
    h.search = "team=tB";
    installFetch();
    const r = renderKanban();
    await screen.findByText("Alpha own item");
    h.eff = { active: false };
    r.rerenderSame();
    expect(await screen.findByText("Bravo own item")).toBeTruthy();
    expect(screen.queryByText("Alpha own item")).toBeNull();
  });

  it("with the query language on, the team step still applies after the query", async () => {
    h.eff = teamA;
    installFetch({ cql: true });
    renderKanban();
    expect(await screen.findByText("Alpha own item")).toBeTruthy();
    expect(screen.queryByText("Bravo own item")).toBeNull();
  });
});

describe("KanbanBoard — sprint points (onPointsChange, USMCPO-109 B3)", () => {
  // Every project status, archived ones included (shipped / dropped stand for
  // archived ones: present only in the ?archived=true answer). "obe" is a
  // custom cancelled status that is not a board column.
  const STATUSES = [
    { key: "todo", category: "TODO" },
    { key: "done", category: "DONE" },
    { key: "cancelled", category: "CANCELLED" },
    { key: "obe", category: "CANCELLED" },
    { key: "shipped", category: "DONE" },
    { key: "dropped", category: "CANCELLED" },
  ];
  const P = [
    item("w11", "P todo A", { teamId: "tA", storyPoints: 3 }),
    item("w12", "P done A", { teamId: "tA", columnKey: "done", storyPoints: 5 }),
    item("w13", "P cancelled B", { teamId: "tB", columnKey: "cancelled", storyPoints: 8 }),
    item("w14", "P obe", { columnKey: "obe", storyPoints: 2 }),
    item("w15", "P shipped A by assignee", { assigneeId: "uA", columnKey: "shipped", storyPoints: 1 }),
    item("w16", "P dropped B", { teamId: "tB", columnKey: "dropped", storyPoints: 4 }),
    item("w17", "P todo B", { teamId: "tB", storyPoints: 2 }),
    item("w18", "P todo B unestimated", { teamId: "tB", storyPoints: null }),
    item("w19", "P other sprint", { teamId: "tA", columnKey: "done", storyPoints: 13, intervalId: OTHER_SPRINT }),
  ];
  const ready = (r: Record<string, unknown>) => ({ boardId: "b1", intervalId: SPRINT, teamId: null, ...r });
  const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as PointsReport | undefined;
  const statusReads = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith("/statuses?archived=true"));
  const allTeams: EffectiveTeam = { active: true, teamId: null, locked: false };
  beforeEach(() => {
    h.srv.items = P;
    h.srv.statuses = STATUSES;
  });

  it("All teams: the whole sprint; cancelled (incl. a non-column and an archived status) out of both; archived done counts", async () => {
    h.eff = allTeams;
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    expect(String(statusReads()[0]?.[0])).toMatch(/\/statuses\?archived=true$/);
  });

  it("a picked team narrows it (own and assignee items); another team; no estimate counts 0", async () => {
    h.eff = teamA;
    installFetch();
    const onPointsChange = vi.fn();
    const r = renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ teamId: "tA", done: 6, total: 9, estimated: true })));
    h.eff = { active: true, teamId: "tB", locked: false };
    r.rerenderSame();
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ teamId: "tB", done: 0, total: 2, estimated: true })));
  });

  it("notReady first, until items, statuses and (with a team) the roster have landed", async () => {
    h.eff = teamA;
    const { release } = installFetch({ holdTeams: true });
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(onPointsChange).toHaveBeenCalled());
    expect(onPointsChange.mock.calls[0][0]).toEqual({ boardId: "b1", intervalId: SPRINT, teamId: "tA", notReady: true });
    await new Promise((res) => setTimeout(res, 50));
    expect(last(onPointsChange)?.notReady).toBe(true);
    release();
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ teamId: "tA", done: 6, total: 9, estimated: true })));
  });

  it("a failed statuses read: notReady", async () => {
    h.eff = allTeams;
    h.srv.statusesStatus = 500;
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await screen.findByText("P todo A");
    await new Promise((res) => setTimeout(res, 50));
    expect(last(onPointsChange)?.notReady).toBe(true);
  });

  it("estimated: false with only null estimates, with only a cancelled item's estimate, and with no items", async () => {
    h.eff = allTeams;
    for (const list of [
      [item("w21", "Null", { storyPoints: null })],
      [item("w22", "Cancelled est", { columnKey: "obe", storyPoints: 5 }), item("w23", "Null", { storyPoints: null })],
      [],
    ]) {
      h.srv.items = list;
      installFetch();
      const onPointsChange = vi.fn();
      renderKanban({ onPointsChange, initialIntervalId: SPRINT });
      await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 0, total: 0, estimated: false })));
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("estimated: true with a 0 estimate", async () => {
    h.eff = allTeams;
    h.srv.items = [item("w24", "Zero", { storyPoints: 0 }), item("w25", "Null", { storyPoints: null })];
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 0, total: 0, estimated: true })));
  });

  it("a search hides a card but does not change the points", async () => {
    h.eff = allTeams;
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    const n = onPointsChange.mock.calls.length;
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: "P done" } });
    await waitFor(() => expect(screen.queryByText("P todo A")).toBeNull());
    expect(onPointsChange.mock.calls.slice(n).every(([r]) => r.total === 11 && r.done === 6)).toBe(true);
  });

  it("a status change on refresh updates it; a recoverable 500 refresh keeps the last numbers", async () => {
    h.eff = allTeams;
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    h.srv.items = P.map((i) => ((i as { id: string }).id === "w11" ? { ...i, columnKey: "done" } : i));
    h.realtime!();
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 9, total: 11, estimated: true })), { timeout: 2000 });
    h.srv.itemsStatus = 500;
    const n = onPointsChange.mock.calls.length;
    h.realtime!();
    await new Promise((res) => setTimeout(res, 700));
    expect(onPointsChange.mock.calls.slice(n).some(([r]) => r.notReady)).toBe(false);
    expect(last(onPointsChange)).toEqual(ready({ done: 9, total: 11, estimated: true }));
  });

  it("a 403 on the items read after a success: notReady", async () => {
    h.eff = allTeams;
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange, initialIntervalId: SPRINT });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    h.srv.itemsStatus = 403;
    h.realtime!();
    await waitFor(() => expect(last(onPointsChange)?.notReady).toBe(true), { timeout: 2000 });
  });

  it("no sprint (All items): reports its scope with intervalId null", async () => {
    h.eff = allTeams;
    installFetch();
    const onPointsChange = vi.fn();
    renderKanban({ onPointsChange });
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ intervalId: null, done: 0, total: 0, estimated: false })));
  });

  it("board A → unresolved board B → A with A's read held: notReady until A's own read succeeds; a warm cache shows points at once", async () => {
    h.eff = allTeams;
    installFetch();
    const onPointsChange = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (boardId: string) => (
      <QueryClientProvider client={qc}>
        <KanbanBoard orgId="o1" projectId="p1" projectKey="P1" boardId={boardId} onPointsChange={onPointsChange} initialIntervalId={SPRINT} />
      </QueryClientProvider>
    );
    const r = render(ui("b1"));
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    let releaseB = () => {};
    h.srv.holdBoard.b2 = new Promise<void>((res) => (releaseB = res));
    r.rerender(ui("b2"));
    await waitFor(() => expect(last(onPointsChange)).toEqual({ boardId: "b2", intervalId: SPRINT, teamId: null, notReady: true }));
    // Back to A with its read held and its caches dropped (KanbanBoard passes
    // staleTime on each call, so only an invalidation forces a new read).
    let releaseA = () => {};
    h.srv.holdBoard.b1 = new Promise<void>((res) => (releaseA = res));
    await qc.invalidateQueries();
    qc.removeQueries();
    const before = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith("/boards/b1")).length;
    r.rerender(ui("b1"));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith("/boards/b1")).length).toBeGreaterThan(before));
    await waitFor(() => expect(last(onPointsChange)).toEqual({ boardId: "b1", intervalId: SPRINT, teamId: null, notReady: true }));
    await new Promise((res) => setTimeout(res, 50));
    expect(last(onPointsChange)?.notReady).toBe(true);
    releaseA();
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    releaseB();
    // Warm cache: B (now cached) and back to A again; A's points come straight
    // back from the cache. A fresh read of A would hang, so it cannot pass that way.
    delete h.srv.holdBoard.b1;
    r.rerender(ui("b2"));
    await waitFor(() => expect(last(onPointsChange)?.boardId).toBe("b2"));
    h.srv.holdBoard.b1 = new Promise<void>(() => {});
    const b1Reads = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith("/boards/b1")).length;
    r.rerender(ui("b1"));
    await waitFor(() => expect(last(onPointsChange)).toEqual(ready({ done: 6, total: 11, estimated: true })));
    expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith("/boards/b1")).length).toBe(b1Reads);
  });

  it("CONTROL: classic (no onPointsChange) makes no statuses?archived=true read", async () => {
    installFetch();
    renderKanban({ initialIntervalId: SPRINT });
    await screen.findByText("P todo A");
    await new Promise((res) => setTimeout(res, 50));
    expect(statusReads()).toHaveLength(0);
  });
});

describe("KanbanBoard — team roster (Team layout)", () => {
  it("with a team picked, shows no items until the roster lands, then the assignee item too", async () => {
    h.eff = teamA;
    const { release } = installFetch({ holdTeams: true });
    renderKanban();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Alpha own item")).toBeNull();
    release();
    expect(await screen.findByText("Alpha assignee item")).toBeTruthy();
    expect(screen.getByText("Alpha own item")).toBeTruthy();
  });

  it("a failed roster read shows an error, not a silently short board", async () => {
    h.eff = teamA;
    installFetch({ failTeams: true });
    renderKanban();
    expect(await screen.findByText("Failed to load teams")).toBeTruthy();
    expect(screen.queryByText("Alpha own item")).toBeNull();
  });

  it("CONTROL: All teams and inactive do not wait for the roster", async () => {
    for (const eff of [{ active: true, teamId: null, locked: false }, { active: false }] as EffectiveTeam[]) {
      h.eff = eff;
      installFetch({ failTeams: true });
      renderKanban();
      expect(await screen.findByText("Bravo own item")).toBeTruthy();
      cleanup();
    }
  });
});

describe("KanbanBoard — new item team seed (Team layout)", () => {
  it("passes the picked team to New work item", async () => {
    h.eff = teamA;
    installFetch();
    renderKanban();
    expect((await screen.findByTestId("new-item")).getAttribute("data-team")).toBe("tA");
  });

  it("CONTROL: inactive and All teams pass no team", async () => {
    for (const eff of [{ active: false }, { active: true, teamId: null, locked: false }] as EffectiveTeam[]) {
      h.eff = eff;
      installFetch();
      renderKanban();
      expect((await screen.findByTestId("new-item")).getAttribute("data-team")).toBe("");
      cleanup();
    }
  });
});
