// @vitest-environment jsdom
//
// USMCPO-58 1b-ii — the Sprint (SCRUM) Kanban with Team layout on (plan §12, §13).
//
// Active: the header's team replaces the FilterBar's team. `?team=` and a
// FilterBar team stay stored (and in the URL) but do nothing, the Team control
// is hidden, "More filters" does not count it, and switching off applies it
// again on the same mounted board. With the query language on, the team step
// runs after the query. The board also reports the team's sprint count.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";
import type { EffectiveTeam } from "@/lib/projects/team-layout";
import type { TeamCountReport } from "./kanban-board";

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
      if (url.endsWith("/boards/b1")) body = { id: "b1", name: "Sprint board", type: "SCRUM", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] };
      else if (url.endsWith("/work-items")) body = ITEMS;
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

function renderKanban(props: { onTeamCount?: (c: TeamCountReport) => void; initialIntervalId?: string } = {}) {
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

describe("KanbanBoard — team sprint count (onTeamCount)", () => {
  it("reports the team's items in the selected sprint from the full list", async () => {
    h.eff = teamA;
    installFetch();
    const onTeamCount = vi.fn();
    renderKanban({ onTeamCount, initialIntervalId: SPRINT });
    await waitFor(() =>
      expect(onTeamCount).toHaveBeenLastCalledWith({ boardId: "b1", intervalId: SPRINT, teamId: "tA", count: 2 }),
    );
  });

  it("reports null until the teams request lands, never a partial count", async () => {
    h.eff = teamA;
    const { release } = installFetch({ holdTeams: true });
    const onTeamCount = vi.fn();
    renderKanban({ onTeamCount, initialIntervalId: SPRINT });
    await new Promise((r) => setTimeout(r, 50));
    for (const [c] of onTeamCount.mock.calls) expect(c.count).toBeNull();
    release();
    await waitFor(() => expect(onTeamCount).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2 })));
  });

  it("does not report with All teams or when inactive", async () => {
    h.eff = { active: true, teamId: null, locked: false };
    installFetch();
    const onTeamCount = vi.fn();
    renderKanban({ onTeamCount, initialIntervalId: SPRINT });
    await screen.findByText("Alpha own item");
    await new Promise((r) => setTimeout(r, 50));
    expect(onTeamCount).not.toHaveBeenCalled();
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
