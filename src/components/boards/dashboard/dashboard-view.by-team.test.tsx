// @vitest-environment jsdom
//
// USMCPO-58 1c — Dashboard "Combined / By team" and the scope tags, rendered
// inside the REAL TeamLayoutProvider and LayoutBoardProvider (1b-ii's
// team-layout test mocks useEffectiveTeam; this one does not).
//
// The fixture (./__tests__/by-team-fixture.ts) is built so every panel number
// differs. The Current sprint tab shows sprint S only (USMCPO-64, F1), so i2
// and i6 (no interval) and i8 (in C) are out of scope: Alpha 4 items, Bravo 3,
// No team 1; workload peaks 2 / 1 / 0; burn-down scopes 4 / 3 / 1. UTC and a
// frozen Date, so nothing depends on the machine.
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { render, screen, waitFor, fireEvent, within, act, createEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

const tz = vi.hoisted(() => {
  const was = process.env.TZ;
  process.env.TZ = "UTC";
  return was;
});
afterAll(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "acme" }),
  usePathname: () => "/acme/projects/ACME/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("react-grid-layout", () => ({
  GridLayout: ({ children, layout }: { children?: ReactNode; layout?: unknown }) => (
    <div data-testid="grid" data-layout={JSON.stringify(layout ?? null)}>
      {children}
    </div>
  ),
  verticalCompactor: () => [],
  noCompactor: () => [],
}));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
// The delivery panels' charts sit in a next/dynamic ResponsiveContainer, which
// resolves on its own schedule; a static stand-in keeps every render settled.
vi.mock("@/components/charts/lazy-recharts", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  ResponsiveContainer: () => <div data-testid="responsive-container" />,
}));

const { chartMock, io } = vi.hoisted(() => {
  type Stub = {
    cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
    targets: Element[];
    root: Element | Document | null;
    rootMargin: string;
  };
  const io = { mode: "all" as "all" | "none", live: new Set<Stub>() };
  class StubIO {
    cb: Stub["cb"];
    targets: Element[] = [];
    root: Stub["root"];
    rootMargin: string;
    constructor(cb: Stub["cb"], options?: IntersectionObserverInit) {
      this.cb = cb;
      this.root = options?.root ?? null;
      this.rootMargin = options?.rootMargin ?? "0px";
      io.live.add(this);
    }
    observe(el: Element) {
      this.targets.push(el);
      const visible = io.mode === "all";
      setTimeout(() => io.live.has(this) && this.cb([{ target: el, isIntersecting: visible }]));
    }
    unobserve() {}
    disconnect() {
      io.live.delete(this);
    }
    takeRecords() {
      return [];
    }
  }
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = StubIO;
  const chartMock = (name: string, focusable = false) => {
    const Chart = ({
      data,
      max,
      animate,
      onSliceClick,
    }: {
      data: unknown;
      max?: number;
      animate?: boolean;
      onSliceClick?: unknown;
    }) => (
      <div
        data-testid={`chart-${name}`}
        data-chart={JSON.stringify(data)}
        data-max={max ?? ""}
        data-animate={animate === undefined ? "" : String(animate)}
        data-slice={onSliceClick ? "yes" : "no"}
        tabIndex={focusable ? 0 : undefined}
      />
    );
    Chart.displayName = `Chart(${name})`;
    return Chart;
  };
  return { chartMock, io };
});
vi.mock("./widgets/status-chart", () => ({ StatusChart: chartMock("status") }));
vi.mock("./widgets/priority-chart", () => ({ PriorityChart: chartMock("priority") }));
vi.mock("./widgets/workload-chart", () => ({ WorkloadChart: chartMock("workload", true) }));
vi.mock("./widgets/burndown-chart", () => ({ BurndownChart: chartMock("burndown", true) }));
// USMCPO-87: count the split's builds. The real functions run; only the calls
// are counted, so a test can tell "rebuilt" from "reused".
const spy = vi.hoisted(() => ({ split: 0, panels: 0, burndown: [] as Array<{ unit?: string; today: Date }> }));
vi.mock("./team-split", async (orig) => {
  const m = (await orig()) as typeof import("./team-split");
  return {
    ...m,
    splitByTeam: (...a: Parameters<typeof m.splitByTeam>) => {
      spy.split += 1;
      return m.splitByTeam(...a);
    },
    teamPanels: (...a: Parameters<typeof m.teamPanels>) => {
      spy.panels += 1;
      return m.teamPanels(...a);
    },
  };
});
vi.mock("@/lib/intervals/burndown", async (orig) => {
  const m = (await orig()) as typeof import("@/lib/intervals/burndown");
  return {
    ...m,
    burndown: (...a: Parameters<typeof m.burndown>) => {
      spy.burndown.push({ unit: a[0].unit, today: a[0].today });
      return m.burndown(...a);
    },
  };
});

import { DashboardView } from "./dashboard-view";
import { LayoutBoardProvider, TeamLayoutProvider } from "@/components/projects/team-layout-context";
import { EMPTY_TEAM_LAYOUT_PREFS } from "@/lib/projects/team-layout";
import { orgQueryKey } from "@/lib/query/keys";
import { fromWorkItemFilter } from "@/lib/query/adapters";
import { normalize } from "@/lib/query/normalize";
import type { CqlQuery } from "@/lib/query/ast";
import {
  COLUMNS,
  FROZEN_NOW,
  INTERVALS,
  ITEMS,
  MEMBERS,
  TEAMS,
  defaultReplies,
  mkBoard,
  mkItem,
  replyFor,
  type FixtureReplies,
} from "./__tests__/by-team-fixture";
import { activeBurndown, categoryMapOf } from "./dashboard-derive";
import { localDayKey } from "./widgets/widget-parts";
import type { Interval, WorkItem } from "@/types/models";

// ── Harness ───────────────────────────────────────────────────────────────

let replies: FixtureReplies;
let log: string[] = [];
/** Per-URL forced failures: path suffix → status. */
let fail: Record<string, number> = {};
/**
 * The predicate stub. `query` is the resolved query it returns; by default it
 * echoes the sent query, normalized as the server's `validateAst` does.
 */
let cql: { on: boolean; where: unknown; query?: CqlQuery } = { on: false, where: {} };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROZEN_NOW);
  io.mode = "all";
  replies = defaultReplies();
  log = [];
  fail = {};
  cql = { on: false, where: {} };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      log.push(u);
      const path = u.split("?")[0];
      for (const [suffix, status] of Object.entries(fail)) {
        if (path.endsWith(suffix)) return new Response(JSON.stringify({ error: "nope" }), { status });
      }
      if (path.endsWith("/query-language")) return json({ enabled: cql.on, canManage: false });
      if (path.endsWith("/cql/schema")) return cql.on ? json(await cqlSchema()) : json({ error: "Not found" }, 404);
      if (path.endsWith("/cql/predicate")) {
        const sent = JSON.parse(String(init?.body ?? "{}")) as { query: CqlQuery };
        return json({ where: cql.where, query: cql.query ?? normalize(sent.query) });
      }
      if (path.endsWith("/cql/validate")) return json({ valid: true, diagnostics: [] });
      return json(replyFor(u, replies));
    }),
  );
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function cqlSchema() {
  const { FIELDS } = await import("@/lib/query/fields");
  const { FUNCTIONS } = await import("@/lib/query/functions");
  return {
    version: 1,
    fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })),
    customFields: [],
    functions: FUNCTIONS,
  };
}

interface Opts {
  teamLayout?: boolean;
  provider?: boolean;
  boardType?: string;
  boardTeamId?: string | null;
  headerTeamId?: string | null;
  boardId?: string;
  teams?: Array<{ id: string; name: string }>;
}

function setup(first: Opts = {}) {
  // `retryDelay: 0`: DV's intervals query retries a non-403 failure once, and
  // the default 1 s delay equals the default `findBy` timeout.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const ui = (o: Opts) => {
    const {
      teamLayout = true,
      provider = true,
      boardType = "DASHBOARD",
      boardTeamId = null,
      headerTeamId = "tA",
      boardId = "b1",
      teams = TEAMS.map(({ id, name }) => ({ id, name })),
    } = o;
    const view = <DashboardView orgId="o1" projectId="p1" projectKey="ACME" boardId={boardId} />;
    return (
      <QueryClientProvider client={qc}>
        {provider ? (
          <TeamLayoutProvider
            teamLayout={teamLayout}
            orgId="o1"
            projectId="p1"
            teams={teams}
            initialPrefs={{ ...EMPTY_TEAM_LAYOUT_PREFS, teamId: headerTeamId }}
          >
            <LayoutBoardProvider boardType={boardType} boardTeamId={boardTeamId}>
              {view}
            </LayoutBoardProvider>
          </TeamLayoutProvider>
        ) : (
          view
        )}
      </QueryClientProvider>
    );
  };
  let current = first;
  const r = render(ui(first));
  return {
    qc,
    ...r,
    update: (o: Opts) => {
      current = { ...current, ...o };
      r.rerender(ui(current));
    },
  };
}

const settle = async (qc: QueryClient) => waitFor(() => expect(qc.isFetching()).toBe(0));
const ready = async (qc: QueryClient) => {
  await screen.findAllByText(/Overview|Open work|Status Distribution/);
  await settle(qc);
};
const invalidate = async (qc: QueryClient, ...key: string[]) => {
  await act(async () => {
    await qc.invalidateQueries({ queryKey: orgQueryKey("acme", ...key) });
  });
  await settle(qc);
};

const teamGroup = () => screen.queryByRole("group", { name: "Team view" });
const byTeamButton = () => screen.getByRole("button", { name: "By team" });
const chooseByTeam = async () => {
  fireEvent.click(byTeamButton());
  await screen.findByText("An item can count in more than one team.");
};
const panelRegions = () => screen.queryAllByTestId(/^team-panel-/);
const region = (name: string) => screen.getByRole("region", { name });
const metric = (scope: HTMLElement, label: string) =>
  within(scope).getByTestId(`metric-${label.toLowerCase().replace(/\s+/g, "-")}`).textContent;
const counts = (scope: HTMLElement) =>
  ["Total Items", "Completed", "In Progress", "Schedule Slippage"].map((l) => metric(scope, l));
/** A chart marker inside `scope`; asserts it exists first. */
const chart = async (scope: HTMLElement, name: string) => {
  const el = await within(scope).findByTestId(`chart-${name}`);
  return el;
};
const chartData = async (scope: HTMLElement, name: string) => JSON.parse((await chart(scope, name)).getAttribute("data-chart")!);
/** Combined copies: the mobile stack first; the desktop grid must agree. */
const combinedChart = (name: string) => {
  const all = screen.getAllByTestId(`chart-${name}`).filter((el) => !el.closest("[data-testid^='team-panel-']"));
  expect(all.length).toBe(2);
  expect(all[1].getAttribute("data-chart")).toBe(all[0].getAttribute("data-chart"));
  return JSON.parse(all[0].getAttribute("data-chart")!);
};
const combinedCounts = () =>
  ["total-items", "completed", "in-progress", "schedule-slippage"].map((k) => {
    const all = screen.getAllByTestId(`metric-${k}`).filter((el) => !el.closest("[data-testid^='team-panel-']"));
    expect(all.length).toBe(2);
    expect(all[1].textContent).toBe(all[0].textContent);
    return all[0].textContent;
  });
const caption = () => screen.queryByText(/^Item charts below show/)?.textContent;
const dialogTitle = () => within(screen.getByRole("dialog")).getAllByRole("heading")[0].textContent;
const dialogRows = () =>
  within(screen.getByRole("dialog"))
    .queryAllByRole("button", { name: /^ACME-\d+/ })
    .map((b) => b.textContent!.match(/ACME-(\d+)/)![1])
    .map((n) => `i${n}`);

/** Pick a FilterBar priority through the real menu. */
async function pickPriority(label: string) {
  fireEvent.click(screen.getAllByRole("button", { name: /^Priority/ })[0]);
  const option = await screen.findByRole("menuitemcheckbox", { name: label });
  fireEvent.click(option);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("where the switch shows (pass/fail 1, 2)", () => {
  const noSwitch = async (o: Opts) => {
    const { qc } = setup(o);
    await ready(qc);
    expect(teamGroup()).toBeNull();
    expect(screen.queryAllByTestId("scope-tag")).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    await screen.findByRole("heading", { name: "Commitment and scope change" });
    expect(screen.queryAllByTestId("scope-tag")).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: "By increment" }));
    await screen.findByRole("heading", { name: "PI One objectives" });
    expect(screen.queryAllByTestId("scope-tag")).toHaveLength(0);
    expect(teamGroup()).toBeNull();
  };

  it("switch off: no switch, no tags", () => noSwitch({ teamLayout: false }));
  it("no provider: no switch, no tags", () => noSwitch({ provider: false }));
  it("PORTFOLIO board: no switch, no tags", () => noSwitch({ boardType: "PORTFOLIO" }));
  it("PROGRAM board: no switch, no tags", () => noSwitch({ boardType: "PROGRAM" }));

  it("CONTROL: an unlocked Dashboard board with teams shows it", async () => {
    const { qc } = setup();
    await ready(qc);
    const group = teamGroup()!;
    expect(within(group).getByRole("button", { name: "Combined" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "By team" })).toHaveAttribute("aria-pressed", "false");
  });

  it("a board locked to a team never shows it", async () => {
    const { qc } = setup({ boardTeamId: "tA" });
    await ready(qc);
    expect(teamGroup()).toBeNull();
  });

  it("a project with no teams does not show it", async () => {
    replies.teams = [];
    const { qc } = setup({ headerTeamId: null, teams: [] });
    await ready(qc);
    expect(teamGroup()).toBeNull();
  });

  it("a failed first teams read on All teams: the board renders with no switch", async () => {
    fail["/teams"] = 500;
    const { qc } = setup({ headerTeamId: null });
    await ready(qc);
    expect(screen.getAllByText("Overview").length).toBeGreaterThan(0);
    expect(teamGroup()).toBeNull();
  });

  it("a failed teams refresh hides the switch and the panels, and says so", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    expect(panelRegions()).toHaveLength(3);
    fail["/teams"] = 500;
    await invalidate(qc, "project-teams", "p1");
    expect(log.filter((u) => u.endsWith("/teams"))).toHaveLength(2);
    await waitFor(() => expect(teamGroup()).toBeNull());
    expect(panelRegions()).toHaveLength(0);
    expect(screen.getByText("Team list could not be refreshed; showing Combined.")).toHaveAttribute("role", "status");
    expect(screen.getAllByText("Overview").length).toBeGreaterThan(0);
  });

  it("the Burndown and Across time views have no switch", async () => {
    const { qc } = setup();
    await ready(qc);
    fireEvent.click(screen.getByRole("tab", { name: "Burndown" }));
    expect(teamGroup()).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    expect(teamGroup()).toBeNull();
  });
});

describe("By team panels (pass/fail 3-6)", () => {
  it("one region per team in name order, then No team, with the overlap note", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    expect(panelRegions().map((r) => within(r).getByRole("heading", { level: 3 }).textContent)).toEqual([
      "Alpha",
      "Bravo",
      "No team",
    ]);
    expect(byTeamButton()).toHaveAttribute("aria-pressed", "true");
    // i4 (u1, no team) counts in both teams. Sprint S only: i2, i6, i8 are out.
    expect(metric(region("Alpha"), "Total Items")).toBe("4");
    expect(metric(region("Bravo"), "Total Items")).toBe("3");
    expect(metric(region("No team"), "Total Items")).toBe("1");
    for (const name of ["Alpha", "Bravo", "No team"]) {
      expect(within(region(name)).getByRole("heading", { level: 4, name: "Assignee Workload" })).toBeTruthy();
      expect(within(region(name)).getByRole("heading", { level: 4, name: "Interval Burndown" })).toBeTruthy();
    }
  });

  it("each team's panel equals Combined with that team in the header", async () => {
    for (const [id, name] of [
      ["tA", "Alpha"],
      ["tB", "Bravo"],
    ] as const) {
      const { qc, unmount } = setup({ headerTeamId: id });
      await ready(qc);
      const want = {
        counts: combinedCounts(),
        workload: combinedChart("workload"),
        burndown: combinedChart("burndown"),
      };
      await chooseByTeam();
      const r = region(name);
      expect(counts(r)).toEqual(want.counts);
      expect(await chartData(r, "workload")).toEqual(want.workload);
      expect(await chartData(r, "burndown")).toEqual(want.burndown);
      expect(want.burndown.length).toBeGreaterThan(0);
      unmount();
    }
  });

  it("charts share one maximum per kind, the largest across panels", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const markers = async (name: string) =>
      Promise.all(panelRegions().map(async (r) => (await chart(r, name)).getAttribute("data-max")));
    expect(await markers("workload")).toEqual(["2", "2", "2"]);
    expect(await markers("burndown")).toEqual(["4", "4", "4"]);
    const bravoPeak = Math.max(...(await chartData(region("Bravo"), "workload")).map((w: { items: number }) => w.items));
    expect(bravoPeak).toBe(1);
    expect(Math.max(...(await chartData(region("Bravo"), "burndown")).map((p: { actual: number }) => p.actual))).toBe(3);
  });

  it("panels pass max and animate={false} and no bar drill; Combined passes none of those", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const w = await chart(region("Alpha"), "workload");
    expect(w.getAttribute("data-animate")).toBe("false");
    expect(w.getAttribute("data-slice")).toBe("no");
    expect((await chart(region("Alpha"), "burndown")).getAttribute("data-animate")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Combined" }));
    await waitFor(() => expect(panelRegions()).toHaveLength(0));
    const cw = screen.getAllByTestId("chart-workload")[0];
    expect(cw.getAttribute("data-slice")).toBe("yes");
    expect(cw.getAttribute("data-max")).toBe("");
    expect(cw.getAttribute("data-animate")).toBe("");
  });

  it("By team drops the three split widgets from both copies and swaps the grid layout", async () => {
    const { qc } = setup();
    await ready(qc);
    const before = screen.getByTestId("grid").getAttribute("data-layout");
    await chooseByTeam();
    expect(screen.queryAllByText("Overview")).toHaveLength(0);
    const layout = JSON.parse(screen.getByTestId("grid").getAttribute("data-layout")!);
    expect(layout.map((c: { i: string }) => c.i)).toEqual(["status", "priority", "worktype", "activity", "impediments"]);
    fireEvent.click(screen.getByRole("button", { name: "Combined" }));
    await screen.findAllByText("Overview");
    expect(screen.getByTestId("grid").getAttribute("data-layout")).toBe(before);
  });
});

describe("the header team (pass/fail 7) and drills (pass/fail 9, D8)", () => {
  const otherWidgets = async () => ({
    status: combinedChart("status"),
    priority: combinedChart("priority"),
    activity: screen.getAllByRole("heading", { name: "Recent Activity" })[0].parentElement!.textContent,
    blocked: screen.getAllByRole("heading", { name: "Blocked Work" })[0].parentElement!.textContent,
    worktype: screen.getAllByRole("heading", { name: "Work Type Mix" })[0].parentElement!.textContent,
  });

  it("a header change leaves every panel alone and moves the caption and the other widgets", async () => {
    const { qc, update } = setup({ headerTeamId: "tA" });
    await ready(qc);
    const combinedA = await otherWidgets();
    await chooseByTeam();
    const byTeamA = await otherWidgets();
    expect(byTeamA).toEqual(combinedA);
    const panelsA = await Promise.all(
      panelRegions().map(async (r) => [counts(r), await chartData(r, "workload"), await chartData(r, "burndown")]),
    );
    expect(caption()).toBe("Item charts below show Alpha only.");

    update({ headerTeamId: "tB" });
    await waitFor(() => expect(caption()).toBe("Item charts below show Bravo only."));
    const panelsB = await Promise.all(
      panelRegions().map(async (r) => [counts(r), await chartData(r, "workload"), await chartData(r, "burndown")]),
    );
    expect(panelsB).toEqual(panelsA);
    const byTeamB = await otherWidgets();
    for (const k of ["status", "priority", "activity", "blocked", "worktype"] as const) {
      expect(byTeamB[k], k).not.toEqual(byTeamA[k]);
    }
    expect(byTeamA.blocked).toContain("Alpha added");
    expect(byTeamB.blocked).not.toContain("Alpha added");
    fireEvent.click(screen.getByRole("button", { name: "Combined" }));
    await screen.findAllByText("Overview");
    expect(await otherWidgets()).toEqual(byTeamB);

    update({ headerTeamId: null });
    fireEvent.click(byTeamButton());
    await waitFor(() => expect(caption()).toBe("Item charts below show all teams."));
  });

  it("a header team missing from the teams reply gets the neutral caption", async () => {
    const { qc } = setup({ headerTeamId: "tZ" });
    await ready(qc);
    await chooseByTeam();
    expect(caption()).toBe("Item charts below show the team picked in the header only.");
  });

  it("a panel drill stays open across a header change; Combined's lists close", async () => {
    const { qc, update } = setup({ headerTeamId: "tA" });
    await ready(qc);
    await chooseByTeam();
    fireEvent.click(within(region("Bravo")).getByRole("button", { name: "Bravo: Completed 1" }));
    await screen.findByRole("dialog");
    expect(dialogRows()).toEqual(["i5"]);
    update({ headerTeamId: "tB" });
    await waitFor(() => expect(caption()).toBe("Item charts below show Bravo only."));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(dialogRows()).toEqual(["i5"]);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Combined" }));
    await screen.findAllByText("Overview");
    fireEvent.click(screen.getAllByRole("button", { name: /^Completed/ })[0]);
    await screen.findByRole("dialog");
    update({ headerTeamId: "tA" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getAllByRole("button", { name: /^Schedule Slippage/ })[0]);
    await screen.findByRole("dialog");
    update({ headerTeamId: "tB" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("drills by keyboard list exactly the panel's rows, slippage grouped by status", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const completed = within(region("Bravo")).getByRole("button", { name: "Bravo: Completed 1" });
    completed.focus();
    fireEvent.keyDown(completed, { key: "Enter" });
    await screen.findByRole("dialog");
    expect(dialogTitle()).toBe("Bravo: Completed · 1 item");
    expect(dialogRows()).toEqual(["i5"]);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(
      within(region("Bravo")).getByRole("button", { name: /^Bravo: Schedule Slippage 1\s*Action needed$/ }),
    );
    await screen.findByRole("dialog");
    expect(dialogTitle()).toBe("Bravo: Schedule Slippage · 1 item");
    const groups = within(screen.getByRole("dialog")).getAllByRole("heading", { level: 3 });
    expect(groups.map((g) => g.textContent)).toEqual(["To Do · 1"]);
    expect(dialogRows()).toEqual(["i3"]);
  });

  it("an open panel list shows the current rows: i5 moving to Alpha empties Bravo's Completed", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    fireEvent.click(within(region("Bravo")).getByRole("button", { name: "Bravo: Completed 1" }));
    await screen.findByRole("dialog");
    replies.items = ITEMS.map((i) => (i.id === "i5" ? { ...i, teamId: "tA" } : i));
    await invalidate(qc, "work-items", "p1");
    await waitFor(() => expect(dialogTitle()).toBe("Bravo: Completed · 0 items"));
    expect(within(screen.getByRole("dialog")).getByText("No matching items.")).toBeTruthy();
  });
});

describe("board changes", () => {
  it("a board id change returns to Combined; A → B → A also comes back Combined", async () => {
    const { qc, update } = setup();
    await ready(qc);
    await chooseByTeam();
    update({ boardId: "b2" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Combined" })).toHaveAttribute("aria-pressed", "true"));
    expect(panelRegions()).toHaveLength(0);
    update({ boardId: "b1" });
    await settle(qc);
    expect(screen.getByRole("button", { name: "Combined" })).toHaveAttribute("aria-pressed", "true");
    expect(panelRegions()).toHaveLength(0);
  });

  it("By team chosen on the new board drills from the new board's panels", async () => {
    const { qc, update } = setup();
    await ready(qc);
    update({ boardId: "b2" });
    await ready(qc);
    await chooseByTeam();
    fireEvent.click(within(region("Alpha")).getByRole("button", { name: "Alpha: Total Items 4" }));
    await screen.findByRole("dialog");
    expect(dialogTitle()).toBe("Alpha: All items · 4 items");
    expect(log.some((u) => u.endsWith("/boards/b2"))).toBe(true);
  });

  it("a board refetch that gives the open board a team hides the switch and panels", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    replies.board = mkBoard({ teamId: "tA" });
    await invalidate(qc, "board", "b1");
    await waitFor(() => expect(teamGroup()).toBeNull());
    expect(panelRegions()).toHaveLength(0);
  });

  it("a panel drill closes on a team-locked board, a teams failure and a fatal items error, and stays closed", async () => {
    const open = async () => {
      fireEvent.click(within(region("Bravo")).getByRole("button", { name: "Bravo: Completed 1" }));
      await screen.findByRole("dialog");
    };
    // 1. The board changes to a team-locked Dashboard.
    let s = setup();
    await ready(s.qc);
    await chooseByTeam();
    await open();
    s.update({ boardId: "b2", boardTeamId: "tA" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    s.unmount();

    // 2. The teams query fails on refetch.
    s = setup();
    await ready(s.qc);
    await chooseByTeam();
    await open();
    fail["/teams"] = 500;
    await invalidate(s.qc, "project-teams", "p1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    delete fail["/teams"];
    await invalidate(s.qc, "project-teams", "p1");
    await waitFor(() => expect(panelRegions()).toHaveLength(3));
    expect(screen.queryByRole("dialog")).toBeNull();
    s.unmount();

    // 3. The items query fails with a 403 (fatal).
    s = setup();
    await ready(s.qc);
    await chooseByTeam();
    await open();
    fail["/work-items"] = 403;
    await invalidate(s.qc, "work-items", "p1");
    await screen.findByText("Failed to load board");
    expect(screen.queryByRole("dialog")).toBeNull();
    delete fail["/work-items"];
    await invalidate(s.qc, "work-items", "p1");
    await waitFor(() => expect(panelRegions()).toHaveLength(3));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("board filters (pass/fail 8)", () => {
  const workload = async (name: string) =>
    (await chartData(region(name), "workload")).map((w: { name: string; items: number }) => `${w.name}: ${w.items}`);
  const scope = async (name: string) => {
    const data = await chartData(region(name), "burndown");
    return data.length === 0 ? 0 : data[0].actual;
  };

  it("a FilterBar priority narrows every panel", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    expect(["Alpha", "Bravo", "No team"].map((n) => metric(region(n), "Total Items"))).toEqual(["4", "3", "1"]);
    expect(await workload("Alpha")).toEqual(["Uma One: 2"]);
    expect(await workload("Bravo")).toEqual(["Uma One: 1", "Ugo Two: 1"]);
    // No team's only S item (i7) is unassigned; i6 (Ula Three) is not in S.
    expect(await workload("No team")).toEqual([]);
    expect([await scope("Alpha"), await scope("Bravo"), await scope("No team")]).toEqual([4, 3, 1]);

    await pickPriority("High");
    await waitFor(() => expect(metric(region("Alpha"), "Total Items")).toBe("1"));
    expect(["Alpha", "Bravo", "No team"].map((n) => metric(region(n), "Total Items"))).toEqual(["1", "0", "1"]);
    expect(await workload("Alpha")).toEqual(["Uma One: 1"]);
    expect(await workload("Bravo")).toEqual([]);
    expect(await workload("No team")).toEqual([]);
    expect([await scope("Alpha"), await scope("Bravo"), await scope("No team")]).toEqual([1, 0, 1]);
    expect(await chartData(region("Bravo"), "burndown")).toEqual([]);
  });

  it("a saved CQL board query narrows every panel", async () => {
    cql = { on: true, where: { priority: { in: ["HIGH", "CRITICAL"] } } };
    // A saved board query, as the "save as board" flow writes it.
    replies.board = mkBoard({ config: { query: fromWorkItemFilter({ priorities: ["HIGH", "CRITICAL"] }) } });
    const { qc } = setup();
    await ready(qc);
    await screen.findByRole("group", { name: "How to filter" });
    await waitFor(() => expect(log.some((u) => u.endsWith("/cql/predicate"))).toBe(true));
    await chooseByTeam();
    const totals = () => ["Alpha", "Bravo", "No team"].map((n) => metric(region(n), "Total Items"));
    // HIGH/CRITICAL in S: i1 (Alpha), i3 (Bravo), i7 (No team). i8 is in C.
    await waitFor(() => expect(totals()).toEqual(["1", "1", "1"]));
    fireEvent.click(within(region("Alpha")).getByRole("button", { name: "Alpha: Total Items 1" }));
    await screen.findByRole("dialog");
    expect(dialogRows().sort()).toEqual(["i1"]);
  });
});

describe("panel memo compares what it renders", () => {
  it("a renamed member reaches Bravo's workload chart", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    replies.members = MEMBERS.map((m) =>
      m.userId === "u2" ? { ...m, user: { ...m.user, displayName: "Ugo Renamed" } } : m,
    );
    await invalidate(qc, "members");
    await waitFor(async () =>
      expect((await chartData(region("Bravo"), "workload")).map((w: { name: string }) => w.name)).toContain(
        "Ugo Renamed",
      ),
    );
  });

  // USMCPO-76: `active` is in PanelBurndown's memo keys. The panel re-renders
  // (`sameActive` compares startDate), but only the key rebuilds the series.
  it("an earlier sprint start redraws the panel burn-downs", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const before = await chartData(region("Bravo"), "burndown");
    expect(before.length).toBeGreaterThan(0);
    // 03-09 → 03-05 (a Thursday): four more days before today, one point each.
    replies.intervals = INTERVALS.map((iv) =>
      (iv as { id?: string }).id === "S" ? { ...iv, startDate: "2026-03-05T00:00:00.000Z" } : iv,
    );
    await invalidate(qc, "intervals", "p1");
    await waitFor(async () =>
      expect((await chartData(region("Bravo"), "burndown")).length).toBe(before.length + 4),
    );
  });

  it("a new completedAt inside S reaches Bravo's burn-down chart", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const before = await chartData(region("Bravo"), "burndown");
    replies.items = ITEMS.map((i) => (i.id === "i5" ? { ...i, completedAt: "2026-03-10T10:00:00.000Z" } : i));
    await invalidate(qc, "work-items", "p1");
    await waitFor(async () => expect(await chartData(region("Bravo"), "burndown")).not.toEqual(before));
    expect(counts(region("Bravo"))).toEqual(["3", "1", "1", "1"]);
  });
});

describe("teams the page has not loaded, and name clashes (pass/fail 5)", () => {
  it("an item naming an unknown team shows the reload line and Combined, with no request", async () => {
    // i7 is in S (the tab's scope); an out-of-scope item does not count (below).
    replies.items = ITEMS.map((i) => (i.id === "i7" ? { ...i, teamId: "tX" } : i));
    const { qc } = setup();
    await ready(qc);
    const before = log.length;
    fireEvent.click(byTeamButton());
    await screen.findByText("Some items name a team this page has not loaded. Reload the page to see By team.");
    expect(byTeamButton()).toHaveAttribute("aria-pressed", "true");
    expect(panelRegions()).toHaveLength(0);
    expect(screen.getAllByText("Overview").length).toBe(2);
    await settle(qc);
    expect(log.length).toBe(before);

    replies.teams = [...TEAMS, { id: "tX", name: "Xray", members: [] }];
    await invalidate(qc, "project-teams", "p1");
    await waitFor(() => expect(panelRegions()).toHaveLength(4));
    expect(metric(region("Xray"), "Total Items")).toBe("1");
  });

  it("an out-of-sprint item naming an unknown team does not block By team", async () => {
    // i6 has no interval, so it is not in the tab's scope (sprint S).
    replies.items = ITEMS.map((i) => (i.id === "i6" ? { ...i, teamId: "tX" } : i));
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    expect(panelRegions()).toHaveLength(3);
    expect(
      screen.queryByText("Some items name a team this page has not loaded. Reload the page to see By team."),
    ).toBeNull();
    expect(metric(region("No team"), "Total Items")).toBe("1");
  });

  it("a real team named No team gets a distinct name", async () => {
    replies.teams = [
      { ...TEAMS[0], name: "No team" },
      { ...TEAMS[1], name: "No team (team)" },
    ];
    const { qc } = setup({
      teams: [
        { id: "tA", name: "No team" },
        { id: "tB", name: "No team (team)" },
      ],
    });
    await ready(qc);
    await chooseByTeam();
    const names = panelRegions().map((r) => within(r).getByRole("heading", { level: 3 }).textContent);
    expect(names).toEqual(["No team (team 2)", "No team (team)", "No team"]);
    expect(new Set(names).size).toBe(3);
  });
});

describe("charts mount only near the screen", () => {
  const ioFire = (scope: Element, kind: "mount" | "keep", visible: boolean) =>
    act(() => {
      for (const o of io.live) {
        const ob = o as unknown as { cb: (e: unknown[]) => void; targets: Element[] };
        for (const t of ob.targets) {
          if (scope.contains(t) && (t as HTMLElement).dataset.lazy === kind) ob.cb([{ target: t, isIntersecting: visible }]);
        }
      }
    });

  /** Each live observer watching a `data-lazy` element inside `scope`, by kind. */
  const observersIn = (scope: Element) =>
    [...io.live].flatMap((o) =>
      o.targets
        .filter((t) => scope.contains(t))
        .map((t) => ({ kind: (t as HTMLElement).dataset.lazy, root: o.root, rootMargin: o.rootMargin })),
    );

  it("observes the nearest scrolling box: mount at 300px, keep at one screen of that box", async () => {
    const { qc, container } = setup();
    await ready(qc);
    // jsdom has no Tailwind, so make the scrolling box explicit.
    container.style.overflowY = "auto";
    Object.defineProperty(container, "clientHeight", { configurable: true, value: 900 });
    await chooseByTeam();
    const obs = observersIn(region("Alpha"));
    expect(obs).toEqual(
      expect.arrayContaining([
        { kind: "mount", root: container, rootMargin: "300px" },
        { kind: "keep", root: container, rootMargin: "900px" },
      ]),
    );
    expect(obs).toHaveLength(2);
  });

  it("with no scrolling box: the viewport, and keep at one window height", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const obs = observersIn(region("Bravo"));
    expect(obs).toEqual(
      expect.arrayContaining([
        { kind: "mount", root: null, rootMargin: "300px" },
        { kind: "keep", root: null, rootMargin: `${window.innerHeight}px` },
      ]),
    );
    expect(obs).toHaveLength(2);
    expect(window.innerHeight).toBeGreaterThan(300);
  });

  it("focus keeps a panel's charts mounted out of range; leaving the panel unmounts them", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const alpha = region("Alpha");
    const surface = await chart(alpha, "workload");
    surface.focus();
    ioFire(alpha, "mount", false);
    ioFire(alpha, "keep", false);
    expect(within(alpha).getByTestId("chart-workload")).toBe(surface);
    expect(document.activeElement).toBe(surface);

    // Out of range, focus moves from one chart to the other: both stay.
    const burn = within(alpha).getByTestId("chart-burndown");
    burn.focus();
    expect(within(alpha).queryByTestId("chart-workload")).not.toBeNull();
    expect(document.activeElement).toBe(within(alpha).getByTestId("chart-burndown"));

    // Focus leaves the panel's charts: they unmount.
    within(alpha).getByRole("button", { name: "Alpha: Total Items 4" }).focus();
    await waitFor(() => expect(within(alpha).queryByTestId("chart-workload")).toBeNull());
    expect(within(alpha).queryByTestId("chart-burndown")).toBeNull();
    // Headings and counts always render.
    expect(within(alpha).getByRole("heading", { level: 4, name: "Assignee Workload" })).toBeTruthy();

    // Back in the mount box: they return.
    ioFire(alpha, "mount", true);
    expect(await within(alpha).findByTestId("chart-workload")).toBeTruthy();
  });

  it("decides on focusout by where focus goes, not by activeElement (browsers report <body> then)", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const alpha = region("Alpha");
    const surface = await chart(alpha, "workload");
    const burn = within(alpha).getByTestId("chart-burndown");
    surface.focus();
    ioFire(alpha, "mount", false);
    ioFire(alpha, "keep", false);
    // The browser's order: during focusout, activeElement is already <body>.
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
    try {
      fireEvent.focusOut(surface, { relatedTarget: burn });
      expect(within(alpha).queryByTestId("chart-workload")).not.toBeNull();
      fireEvent.focusOut(burn, { relatedTarget: null });
      await waitFor(() => expect(within(alpha).queryByTestId("chart-workload")).toBeNull());
    } finally {
      active.mockRestore();
    }
  });

  it("a window blur (focusout with no relatedTarget, focus still inside) keeps the charts", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const alpha = region("Alpha");
    const surface = await chart(alpha, "workload");
    surface.focus();
    ioFire(alpha, "mount", false);
    ioFire(alpha, "keep", false);
    // Alt-tab: the browser fires focusout with relatedTarget null, and
    // activeElement stays on the chart so focus can return to it.
    fireEvent.focusOut(surface, { relatedTarget: null });
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(document.activeElement).toBe(surface);
    expect(within(alpha).getByTestId("chart-workload")).toBe(surface);
    expect(within(alpha).queryByTestId("chart-burndown")).not.toBeNull();
  });

  it("inside the mount box but outside the keep box: still mounted (the keep box is the wider one)", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const bravo = region("Bravo");
    await chart(bravo, "workload");
    ioFire(bravo, "keep", true);
    ioFire(bravo, "mount", false);
    expect(within(bravo).queryByTestId("chart-workload")).not.toBeNull();
    ioFire(bravo, "keep", false);
    expect(within(bravo).queryByTestId("chart-workload")).toBeNull();
  });

  it("with nothing visible and 30 teams: 31 regions, 124 counts, no chart in any panel", async () => {
    io.mode = "none";
    const extra = Array.from({ length: 28 }, (_, k) => ({ id: `tx${k}`, name: `Team ${String(k).padStart(2, "0")}`, members: [] }));
    replies.teams = [...TEAMS, ...extra];
    const { qc } = setup({ teams: [...TEAMS, ...extra].map(({ id, name }) => ({ id, name })) });
    await ready(qc);
    await chooseByTeam();
    await new Promise((r) => setTimeout(r, 20));
    const regions = panelRegions();
    expect(regions).toHaveLength(31);
    expect(regions.flatMap((r) => within(r).queryAllByTestId(/^metric-/))).toHaveLength(124);
    for (const r of regions) {
      expect(within(r).queryAllByTestId(/^chart-/)).toHaveLength(0);
    }
    expect(screen.getAllByTestId("chart-status").length).toBe(2);
  });
});

describe("scope change and carry-over (D4) and the scope tags (pass/fail 10)", () => {
  const figures = () => ({
    S: screen.getByTestId("scope-S").textContent,
    C: screen.getByTestId("scope-C").textContent,
    carry: screen.getByTestId("carryover-S").textContent,
    samples: screen.getByText(/Predictability needs/).textContent,
  });

  it("tags the right panels and keeps the figures when the header changes", async () => {
    const { qc, update } = setup({ headerTeamId: "tA" });
    await ready(qc);
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    await screen.findByRole("heading", { name: "Commitment and scope change" });
    await settle(qc);
    const tags = () => screen.getAllByTestId("scope-tag").map((t) => t.textContent);
    expect(tags().sort()).toEqual(["All teams", "All teams", "Whole project"]);
    expect(screen.getByRole("heading", { name: "Commitment and scope change" }).textContent).toBe(
      "Commitment and scope change",
    );
    expect(screen.getByRole("heading", { name: "Carryover and predictability" }).textContent).toBe(
      "Carryover and predictability",
    );
    const a = figures();
    expect(a.C).toContain("of 1 kept");
    expect(a.samples).toContain("there are 2");
    update({ headerTeamId: "tB" });
    await settle(qc);
    expect(figures()).toEqual(a);

    fireEvent.click(screen.getByRole("tab", { name: "By increment" }));
    await screen.findByRole("heading", { name: "PI One objectives" });
    expect(tags()).toEqual(["Whole project", "Whole project"]);
  });

  it("board filters still apply to them: priority LOW drops C's commitment", async () => {
    const { qc } = setup({ headerTeamId: "tB" });
    await ready(qc);
    await pickPriority("Low");
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    await screen.findByRole("heading", { name: "Commitment and scope change" });
    await waitFor(() => expect(screen.getByText(/Predictability needs/).textContent).toContain("there is 1"));
    expect(screen.getByTestId("scope-C").textContent).toContain("no commitment");
  });
});

describe("saved widgets and requests", () => {
  it("saved custom widgets: panels, caption, then the grid; the counter follows the header, velocity does not", async () => {
    replies.board = mkBoard({
      config: {
        widgets: [
          { id: "w-counter", type: "counter", config: { title: "Open work", metric: "total" }, layout: { x: 0, y: 0, w: 3, h: 2 } },
          { id: "w-vel", type: "software.velocity", config: { title: "Velocity" }, layout: { x: 3, y: 0, w: 6, h: 4 } },
        ],
      },
    });
    const { qc, update } = setup({ headerTeamId: "tA" });
    await ready(qc);
    await chooseByTeam();
    expect(panelRegions()).toHaveLength(3);
    expect(screen.queryAllByText("Overview")).toHaveLength(0);
    const cap = screen.getByText("Item charts below show Alpha only.");
    const grid = screen.getByTestId("grid");
    expect(cap.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panelRegions()[0].compareDocumentPosition(cap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const counter = () => screen.getAllByTestId("widget-value-w-counter")[0].textContent;
    const velocity = () => within(grid).getByTestId("widget-body-w-vel").innerHTML;
    // Alpha in S: i1, i4 (untagged, assigned to Alpha member u1), i9, i10.
    expect(counter()).toBe("4");
    const v = velocity();
    expect(v).toContain("Story points per finished sprint");
    update({ headerTeamId: "tB" });
    await waitFor(() => expect(counter()).toBe("3"));
    expect(velocity()).toBe(v);
  });

  it("switching to By team makes no request", async () => {
    const { qc } = setup();
    await ready(qc);
    const before = [...log];
    await chooseByTeam();
    await settle(qc);
    expect(log).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: "Combined" }));
    await settle(qc);
    expect(log).toEqual(before);
  });

  it("the skip link moves focus to the caption", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    fireEvent.click(screen.getByRole("link", { name: "Skip to other charts" }));
    expect(document.activeElement?.textContent).toBe("Item charts below show Alpha only.");
  });

  // USMCPO-76: without preventDefault the browser also follows `#<id>`, adding
  // a hash with a React id to the URL and a history entry.
  it("the skip link's click does not follow its href", async () => {
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const link = screen.getByRole("link", { name: "Skip to other charts" });
    const click = createEvent.click(link);
    fireEvent(link, click);
    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement?.textContent).toBe("Item charts below show Alpha only.");
  });
});

// ── USMCPO-64 (F1): the Current sprint tab shows one interval ─────────────

describe("the Current sprint scope (USMCPO-64)", () => {
  /** One more done item in C (team A), so C's series has a step and differs from S's. */
  const cDone = mkItem({
    id: "i11",
    ticketNumber: 11,
    title: "Alpha done in C",
    teamId: "tA",
    assigneeId: "u1",
    columnKey: "done",
    intervalId: "C",
    completedAt: "2026-02-05T10:00:00.000Z",
    updatedAt: "2026-02-05T10:00:00.000Z",
  });
  const intervalC = (INTERVALS as unknown as Interval[]).find((i) => i.id === "C")!;
  /** The burndown the board should draw for these items over C. */
  const cSeries = (ids: string[]) =>
    JSON.parse(
      JSON.stringify(
        activeBurndown(
          [...ITEMS, cDone].filter((i) => ids.includes(i.id)) as unknown as WorkItem[],
          [intervalC],
          categoryMapOf(COLUMNS as never),
          FROZEN_NOW,
        ),
      ),
    );
  const scopeLine = () => screen.getByTestId("tab-scope").textContent;

  /** Pick an interval in the FilterBar's Interval select. */
  async function pickInterval(label: string) {
    const more = screen.queryByRole("button", { name: /More filters/ });
    if (more) fireEvent.click(more);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("combobox", { name: "Filter by interval" })[0]);
    await user.click(await screen.findByRole("option", { name: label }));
  }

  it("By team under a pick: each panel shows C's items of its team and C's burndown", async () => {
    replies.items = [...ITEMS, cDone];
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const alphaS = { counts: counts(region("Alpha")), burndown: await chartData(region("Alpha"), "burndown") };
    expect(alphaS.counts).toEqual(["4", "1", "1", "0"]);

    await pickInterval("Sprint C");
    await waitFor(() => expect(metric(region("Alpha"), "Total Items")).toBe("2"));
    // C: i8 and i11, both Alpha's and done.
    expect(counts(region("Alpha"))).toEqual(["2", "2", "0", "0"]);
    expect(counts(region("Bravo"))).toEqual(["0", "0", "0", "0"]);
    const alphaC = await chartData(region("Alpha"), "burndown");
    expect(alphaC).toEqual(cSeries(["i8", "i11"]));
    expect(alphaC.length).toBeGreaterThan(0);
    expect(alphaC).not.toEqual(alphaS.burndown);
    expect(await chartData(region("Bravo"), "burndown")).toEqual([]);
    expect(scopeLine()).toBe("Showing your filter's results.");
  });

  it("By team under a filter (the PI): panels show the filter's rows, burndowns stay S within the filter", async () => {
    // iP is planned straight into the PI: in the PI filter's rows, not in S.
    const iP = mkItem({ id: "i12", ticketNumber: 12, title: "Alpha in PI", teamId: "tA", columnKey: "todo", intervalId: "pi" });
    replies.items = [...ITEMS, cDone, iP];
    const { qc } = setup();
    await ready(qc);
    await chooseByTeam();
    const alphaS = await chartData(region("Alpha"), "burndown");
    expect(metric(region("Alpha"), "Total Items")).toBe("4");

    await pickInterval("PI One (whole PI)");
    await waitFor(() => expect(metric(region("Alpha"), "Total Items")).toBe("5"));
    fireEvent.click(within(region("Alpha")).getByRole("button", { name: "Alpha: Total Items 5" }));
    await screen.findByRole("dialog");
    expect(dialogRows().sort()).toEqual(["i1", "i10", "i12", "i4", "i9"]);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // iP is not in S, so the burndown (S within the filter) is unchanged.
    expect(await chartData(region("Alpha"), "burndown")).toEqual(alphaS);
    expect(alphaS.length).toBeGreaterThan(0);
    expect(scopeLine()).toBe("Showing your filter's results.");
  });

  it("read failure, By team: a retry state, no panel and no counts", async () => {
    fail["/intervals"] = 500;
    const { qc } = setup();
    await screen.findByText("Failed to load sprints");
    // DV retries a non-403 once: wait for the retried request.
    await waitFor(() => expect(log.filter((u) => u.split("?")[0].endsWith("/intervals"))).toHaveLength(2));
    await settle(qc);
    fireEvent.click(byTeamButton());
    expect(byTeamButton()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Failed to load sprints")).toBeTruthy();
    expect(panelRegions()).toHaveLength(0);
    expect(screen.queryAllByTestId(/^metric-/)).toHaveLength(0);
  });

  it("access lost under a frozen clock: 403 → success → 403, the latch counts reads", async () => {
    const { qc } = setup({ headerTeamId: null });
    await ready(qc);
    const normal = "Showing Sprint S (active).";
    const denied = "Showing all items (you can't see sprints).";
    expect(scopeLine()).toBe(normal);

    fail["/intervals"] = 403;
    await invalidate(qc, "intervals", "p1");
    await waitFor(() => expect(scopeLine()).toBe(denied));

    delete fail["/intervals"];
    await invalidate(qc, "intervals", "p1");
    await waitFor(() => expect(scopeLine()).toBe(normal));

    fail["/intervals"] = 403;
    await invalidate(qc, "intervals", "p1");
    await waitFor(() => expect(scopeLine()).toBe(denied));
    // The clock never moved: the latch did not compare time stamps.
    expect(Date.now()).toBe(FROZEN_NOW.getTime());
  });

  it("a saved software.burndown under a pick draws C's series; the counter counts C", async () => {
    replies.items = [...ITEMS, cDone];
    replies.board = mkBoard({
      config: {
        widgets: [
          { id: "w-counter", type: "counter", config: { title: "Open work", metric: "total" }, layout: { x: 0, y: 0, w: 3, h: 2 } },
          { id: "w-burn", type: "software.burndown", config: { title: "Burn" }, layout: { x: 3, y: 0, w: 6, h: 4 } },
        ],
      },
    });
    const { qc } = setup({ headerTeamId: null });
    await ready(qc);
    const counter = () => screen.getAllByTestId("widget-value-w-counter")[0].textContent;
    const burn = async () => chartData(screen.getAllByTestId("widget-body-w-burn")[0], "burndown");
    // S: i1, i3, i4, i5, i7, i9, i10.
    expect(counter()).toBe("7");
    const sSeries = await burn();

    await pickInterval("Sprint C");
    await waitFor(() => expect(counter()).toBe("2"));
    const c = await burn();
    expect(c).toEqual(cSeries(["i8", "i11"]));
    expect(c.length).toBeGreaterThan(0);
    expect(c).not.toEqual(sSeries);
  });

  it("a team picked in the header: every widget shows that team's S items only", async () => {
    const { qc } = setup({ headerTeamId: "tA" });
    await ready(qc);
    // Alpha in S, written out from the fixture: i1 (done), i4 (doing, untagged,
    // u1 is in Alpha), i9 and i10 (to do). Alpha's i2 (no interval) and i8 (C) are out.
    expect(combinedCounts()).toEqual(["4", "1", "1", "0"]);
    expect(combinedChart("status")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "DONE", value: 1 }),
        expect.objectContaining({ name: "IN PROGRESS", value: 1 }),
        expect.objectContaining({ name: "TODO", value: 2 }),
      ]),
    );
    expect(combinedChart("status").reduce((n: number, p: { value: number }) => n + p.value, 0)).toBe(4);
    expect(combinedChart("workload")).toEqual([{ name: "Uma One", items: 2 }]);
    const activity = screen.getAllByRole("heading", { name: "Recent Activity" })[0].parentElement!.textContent;
    expect(activity).toContain("Alpha done");
    expect(activity).not.toContain("Alpha doing");
    expect(activity).not.toContain("Alpha in C");

    fireEvent.click(screen.getAllByRole("button", { name: /^Total Items/ })[0]);
    await screen.findByRole("dialog");
    expect(dialogRows().sort()).toEqual(["i1", "i10", "i4", "i9"]);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getAllByRole("button", { name: /^In Progress/ })[0]);
    await screen.findByRole("dialog");
    expect(dialogRows()).toEqual(["i4"]);
  });
});

// ── USMCPO-87: the split is built only when data, filters or the day change ──

describe("the team split is built only when its inputs change (USMCPO-87)", () => {
  const resetSpy = () => {
    spy.split = 0;
    spy.panels = 0;
    spy.burndown = [];
  };
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  /**
   * Renders that change nothing the split reads, with the clock moving inside
   * the same local day between them (the file freezes `Date`, so a key on the
   * instant would pass without the moves).
   */
  const quietRenders = async (update: (o: Opts) => void, drill: string) => {
    at("2026-03-12T12:01:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: drill }));
    await screen.findByRole("dialog");
    at("2026-03-12T12:02:00.000Z");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    at("2026-03-12T13:00:00.000Z");
    update({});
    at("2026-03-12T13:30:00.000Z");
    update({});
  };
  /** Pick a FilterBar due preset through the real select. */
  async function pickDue(label: string) {
    const more = screen.queryByRole("button", { name: /More filters/ });
    if (more) fireEvent.click(more);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("combobox", { name: "Filter by due date" })[0]);
    await user.click(await screen.findByRole("option", { name: label }));
  }

  it("query language off: unrelated re-renders do not rebuild it; new items do", async () => {
    const { qc, update } = setup();
    await ready(qc);
    await chooseByTeam();
    await settle(qc);
    resetSpy();
    await quietRenders(update, "Bravo: Completed 1");
    expect({ split: spy.split, panels: spy.panels }).toEqual({ split: 0, panels: 0 });

    // Control: a real change still reaches the panels.
    replies.items = ITEMS.map((i) => (i.id === "i5" ? { ...i, teamId: "tA" } : i));
    await invalidate(qc, "work-items", "p1");
    await waitFor(() => expect(metric(region("Bravo"), "Completed")).toBe("0"));
    expect(spy.split).toBeGreaterThan(0);
    expect(spy.panels).toBeGreaterThan(0);
  });

  it("query language off, due = No due date: unrelated re-renders do not rebuild it", async () => {
    const { qc, update } = setup();
    await ready(qc);
    await chooseByTeam();
    await pickDue("No due date");
    // Bravo's S items with no due date: i4 only, so i5 (done) leaves.
    await waitFor(() => expect(metric(region("Bravo"), "Completed")).toBe("0"));
    await settle(qc);
    resetSpy();
    at("2026-03-12T12:01:00.000Z");
    update({});
    at("2026-03-12T13:00:00.000Z");
    update({});
    at("2026-03-12T13:30:00.000Z");
    update({});
    expect({ split: spy.split, panels: spy.panels }).toEqual({ split: 0, panels: 0 });
  });

  it("query language on: unrelated re-renders do not rebuild it; new items do", async () => {
    cql = { on: true, where: { priority: { in: ["HIGH", "CRITICAL"] } } };
    replies.board = mkBoard({ config: { query: fromWorkItemFilter({ priorities: ["HIGH", "CRITICAL"] }) } });
    const { qc, update } = setup();
    await ready(qc);
    await screen.findByRole("group", { name: "How to filter" });
    await chooseByTeam();
    await waitFor(() => expect(metric(region("Alpha"), "Total Items")).toBe("1"));
    await settle(qc);
    resetSpy();
    await quietRenders(update, "Alpha: Total Items 1");
    expect({ split: spy.split, panels: spy.panels }).toEqual({ split: 0, panels: 0 });

    // Control: i3 (CRITICAL, Bravo) moves to Alpha.
    replies.items = ITEMS.map((i) => (i.id === "i3" ? { ...i, teamId: "tA" } : i));
    await invalidate(qc, "work-items", "p1");
    await waitFor(() => expect(metric(region("Alpha"), "Total Items")).toBe("2"));
    expect(metric(region("Bravo"), "Total Items")).toBe("0");
    expect(spy.split).toBeGreaterThan(0);
    expect(spy.panels).toBeGreaterThan(0);
  });

  // USMCPO-76 3d: `splitWanted` needs the Current sprint tab.
  it("Across time does not build the split", async () => {
    const { qc, update } = setup();
    await ready(qc);
    await chooseByTeam();
    await settle(qc);
    resetSpy();
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    await screen.findByRole("heading", { name: "Commitment and scope change" });
    update({});
    expect(spy.split).toBe(0);
  });

  describe("a new day reaches every reader with no refetch", () => {
    // Due 03-12, no team, u1 (Alpha and Bravo): late from 03-13 on.
    const i99 = mkItem({
      id: "i99",
      ticketNumber: 99,
      title: "due today",
      assigneeId: "u1",
      columnKey: "todo",
      priority: "LOW",
      intervalId: "S",
      dueDate: "2026-03-12T00:00:00.000Z",
      updatedAt: "2026-03-09T08:00:00.000Z",
    });
    beforeEach(() => {
      replies.items = [...ITEMS, i99];
    });

    it("Combined Schedule Slippage", async () => {
      const { qc, update } = setup();
      await ready(qc);
      const before = Number(combinedCounts()[3]);
      at("2026-03-13T12:00:00.000Z");
      update({});
      expect(Number(combinedCounts()[3])).toBe(before + 1);
    });

    it("Combined Schedule Slippage at local midnight (America/New_York, same UTC day)", async () => {
      process.env.TZ = "America/New_York";
      try {
        // 03-12 22:59 in New York; 03-13 in UTC.
        at("2026-03-13T03:59:00.000Z");
        const { qc, update } = setup();
        await ready(qc);
        const before = Number(combinedCounts()[3]);
        // 03-13 00:01 in New York; still 03-13 in UTC.
        at("2026-03-13T04:01:00.000Z");
        update({});
        expect(Number(combinedCounts()[3])).toBe(before + 1);
      } finally {
        process.env.TZ = "UTC";
      }
    });

    it("the Burndown tab's series", async () => {
      const { qc, update } = setup();
      await ready(qc);
      fireEvent.click(screen.getByRole("tab", { name: "Burndown" }));
      fireEvent.click(await screen.findByRole("button", { name: "Story points" }));
      const points = () => spy.burndown.filter((c) => c.unit === "points");
      await waitFor(() => expect(points().length).toBeGreaterThan(0));
      expect(points().every((c) => localDayKey(c.today) === "2026-03-12")).toBe(true);
      resetSpy();
      at("2026-03-13T12:00:00.000Z");
      update({});
      expect(points().length).toBeGreaterThan(0);
      expect(points().map((c) => localDayKey(c.today))).toEqual(points().map(() => "2026-03-13"));
    });

    it("By team: Bravo's Schedule Slippage and burn-down", async () => {
      const { qc, update } = setup();
      await ready(qc);
      await chooseByTeam();
      const slip = Number(metric(region("Bravo"), "Schedule Slippage"));
      const days = (await chartData(region("Bravo"), "burndown")).length;
      at("2026-03-13T12:00:00.000Z");
      update({});
      expect(Number(metric(region("Bravo"), "Schedule Slippage"))).toBe(slip + 1);
      await waitFor(async () => expect((await chartData(region("Bravo"), "burndown")).length).toBe(days + 1));
    });
  });

  it("Blocked Work ages follow the clock on a re-render", async () => {
    at("2026-03-12T08:00:00.000Z");
    const { qc, update } = setup();
    await ready(qc);
    await waitFor(() => expect(screen.getAllByTestId("blocked-i10")[0].textContent).toContain("1 day"));
    at("2026-03-12T10:00:00.000Z");
    update({});
    for (const el of screen.getAllByTestId("blocked-i10")) expect(el.textContent).toContain("2 days");
  });

  describe("a time-based due filter re-checks when the clock moves", () => {
    // Bravo, due at 14:00 on 03-12: a due date with a time of day.
    const i98 = mkItem({
      id: "i98",
      ticketNumber: 98,
      title: "due at two",
      teamId: "tB",
      columnKey: "todo",
      priority: "LOW",
      intervalId: "S",
      dueDate: "2026-03-12T14:00:00.000Z",
      updatedAt: "2026-03-09T08:00:00.000Z",
    });
    const cases: Array<[string, number]> = [
      ["Overdue", +1],
      ["Due this week", -1],
      ["Due this month", -1],
    ];
    for (const [label, delta] of cases) {
      it(`${label}: i98 ${delta > 0 ? "enters" : "leaves"} at 14:00`, async () => {
        replies.items = [...ITEMS, i98];
        at("2026-03-12T13:59:00.000Z");
        const { qc, update } = setup();
        await ready(qc);
        await chooseByTeam();
        await pickDue(label);
        await settle(qc);
        await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
        const before = Number(metric(region("Bravo"), "Total Items"));
        at("2026-03-12T14:01:00.000Z");
        update({});
        expect(Number(metric(region("Bravo"), "Total Items"))).toBe(before + delta);
        // The accepted cost: with the filter on, any move of the clock rebuilds.
        resetSpy();
        at("2026-03-12T14:01:00.001Z");
        update({});
        expect(spy.split).toBeGreaterThan(0);
        expect(spy.panels).toBeGreaterThan(0);
      });
    }
  });
});
