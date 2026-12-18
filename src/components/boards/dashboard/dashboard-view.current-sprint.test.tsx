// @vitest-environment jsdom
//
// USMCPO-64 (F1): the Current sprint tab shows one interval's items, the one
// the filter picks, else the current sprint, and says what it shows.
//
// Items come in matched pairs, one in the ACTIVE sprint s1 (a-items) and one
// in the COMPLETED s0 (b-items), with the same status, priority, assignee and
// type, so any widget that reads the wrong list shows a wrong number. n1 has
// no interval; p1 sits in the PI. Assertions name exact ids.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
// The query bar's advanced (code) mode reads it; jsdom has none.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "acme" }),
  usePathname: () => "/acme/projects/ACME/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => nav.params,
}));
vi.mock("react-grid-layout", () => ({
  GridLayout: ({ children }: { children?: ReactNode }) => <div data-testid="grid">{children}</div>,
  verticalCompactor: () => [],
  noCompactor: () => [],
}));
// The item sheet: shows the name of the item's interval from the list it was
// given, so a cached interval leaking into it is visible.
vi.mock("@/components/work-items/card-detail-sheet", () => ({
  CardDetailSheet: ({
    open,
    item,
    intervals,
  }: {
    open: boolean;
    item: { title: string; intervalId: string | null } | null;
    intervals: Array<{ id: string; name: string }>;
  }) =>
    open && item ? (
      <div data-testid="detail-sheet">
        {item.title} in {intervals.find((i) => i.id === item.intervalId)?.name ?? "no interval"}
      </div>
    ) : null,
}));
vi.mock("@/components/charts/lazy-recharts", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  LineChart: ({ data }: { data: unknown }) => <div data-testid="line-chart" data-chart={JSON.stringify(data)} />,
  BarChart: ({ data }: { data: unknown }) => <div data-testid="bar-chart" data-chart={JSON.stringify(data)} />,
}));
const { chartMock } = vi.hoisted(() => ({
  chartMock:
    (name: string) =>
    ({ data, onSliceClick }: { data: Array<{ name: string }>; onSliceClick?: (n: string) => void }) => (
      <div data-testid={`chart-${name}`} data-chart={JSON.stringify(data)}>
        {onSliceClick && Array.isArray(data)
          ? data.map((d) => (
              <button key={d.name} type="button" onClick={() => onSliceClick(d.name)}>
                {`${name}: ${d.name}`}
              </button>
            ))
          : null}
      </div>
    ),
}));
vi.mock("./widgets/status-chart", () => ({ StatusChart: chartMock("status") }));
vi.mock("./widgets/priority-chart", () => ({ PriorityChart: chartMock("priority") }));
vi.mock("./widgets/workload-chart", () => ({ WorkloadChart: chartMock("workload") }));
vi.mock("./widgets/burndown-chart", () => ({ BurndownChart: chartMock("burndown") }));
vi.mock("./delivery-panels", async (orig) => {
  const real = (await orig()) as typeof import("./delivery-panels");
  return { ...real, toDeliveryItems: vi.fn(real.toDeliveryItems) };
});

import { DashboardView } from "./dashboard-view";
import { toDeliveryItems } from "./delivery-panels";
import { activeBurndown, categoryMapOf } from "./dashboard-derive";
import { LayoutBoardProvider, TeamLayoutProvider } from "@/components/projects/team-layout-context";
import { EMPTY_TEAM_LAYOUT_PREFS } from "@/lib/projects/team-layout";
import { orgQueryKey } from "@/lib/query/keys";
import { fromWorkItemFilter } from "@/lib/query/adapters";
import { normalize } from "@/lib/query/normalize";
import type { CqlNode, CqlQuery, CqlValue } from "@/lib/query/ast";
import type { Interval, WorkItem } from "@/types/models";

// ── Fixture ──────────────────────────────────────────────────────────────

const NOW = new Date();
const iso = (days: number) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  return d.toISOString();
};

const COLUMNS = [
  { id: "c1", key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
  { id: "c2", key: "doing", name: "Doing", category: "IN_PROGRESS", sortOrder: 1 },
  { id: "c3", key: "done", name: "Done", category: "DONE", sortOrder: 2 },
];
const CATEGORIES = categoryMapOf(COLUMNS as never);

const iv = (over: Partial<Interval> & { id: string; number: number; name: string }): Interval =>
  ({
    orgId: "o1",
    projectId: "p1",
    intervalKind: "SPRINT",
    goal: "",
    status: "PLANNED",
    parentId: null,
    report: null,
    startDate: iso(-5),
    endDate: iso(5),
    ...over,
  }) as Interval;

const PI = () => iv({ id: "pi1", number: 100, name: "PI-002", status: "ACTIVE", intervalKind: "PROGRAM_INCREMENT", startDate: iso(-30), endDate: iso(60) });
const S0 = () => iv({ id: "s0", number: 5, name: "Sprint 5", status: "COMPLETED", parentId: "pi1", startDate: iso(-19), endDate: iso(-6) });
const S1 = () => iv({ id: "s1", number: 6, name: "Sprint 6", status: "ACTIVE", parentId: "pi1", startDate: iso(-5), endDate: iso(5) });
const intervalsWith = (status: { pi1?: string; s0?: string; s1?: string } = {}): Interval[] => [
  { ...PI(), status: (status.pi1 ?? "ACTIVE") as Interval["status"] },
  { ...S1(), status: (status.s1 ?? "ACTIVE") as Interval["status"] },
  { ...S0(), status: (status.s0 ?? "COMPLETED") as Interval["status"] },
];
/** Another project's sprint: the server resolves names across readable projects. */
const FOREIGN = iv({ id: "foreignY", number: 9, name: "Foreign 9", status: "ACTIVE", projectId: "p2" });

const STORY = { id: "t-story", key: "story", name: "Story", color: null };
const BUG = { id: "t-bug", key: "bug", name: "Bug", color: null };

const mk = (over: Record<string, unknown>) =>
  ({
    title: String(over.id).toUpperCase(),
    columnKey: "todo",
    priority: "MEDIUM",
    storyPoints: null,
    completedAt: null,
    actualStart: null,
    dueDate: null,
    intervalId: null,
    assigneeId: null,
    createdById: "u1",
    workCategory: "BUSINESS",
    workItemType: STORY,
    tags: [],
    customFields: {},
    createdAt: iso(-25),
    updatedAt: iso(-3),
    ...over,
  }) as unknown as WorkItem;

/** One a-item in s1 and one b-item in s0, alike in everything else. b-items were updated later. */
const pair = (n: number, ticket: number, over: Record<string, unknown>, aDone?: Record<string, unknown>, bDone?: Record<string, unknown>) => [
  mk({ id: `a${n}`, ticketNumber: ticket, intervalId: "s1", ...over, ...aDone }),
  mk({ id: `b${n}`, ticketNumber: ticket + 10, intervalId: "s0", updatedAt: iso(-1), ...over, ...bDone }),
];

const baseItems = (): WorkItem[] => [
  ...pair(1, 1, { columnKey: "done", assigneeId: "u1" }, { completedAt: iso(-2), actualStart: iso(-4) }, { completedAt: iso(-10), actualStart: iso(-12) }),
  ...pair(2, 2, { columnKey: "doing", assigneeId: "u1" }),
  ...pair(3, 3, { dueDate: iso(-3), assigneeId: "u2" }),
  ...pair(4, 4, { priority: "CRITICAL", workItemType: BUG, assigneeId: "u2" }),
  ...pair(5, 5, {}),
  mk({ id: "n1", ticketNumber: 21, columnKey: "done", completedAt: iso(-1), dueDate: iso(-3) }),
  mk({ id: "p1", ticketNumber: 22, intervalId: "pi1", dueDate: iso(-3) }),
];
const A_IDS = ["a1", "a2", "a3", "a4", "a5"];
const B_IDS = ["b1", "b2", "b3", "b4", "b5"];
const byId = (list: WorkItem[]) => new Map(list.map((i) => [i.id, i]));

const link = (id: string, src: WorkItem, dst: WorkItem) => ({
  id,
  type: "BLOCKED_BY",
  sourceItemId: src.id,
  targetItemId: dst.id,
  sourceTicketNumber: src.ticketNumber,
  sourceTitle: src.title,
  targetTicketNumber: dst.ticketNumber,
  targetTitle: dst.title,
  createdAt: iso(-3),
});

const MEMBERS = [
  { userId: "u1", user: { id: "u1", displayName: "Uma", email: "uma@x" } },
  { userId: "u2", user: { id: "u2", displayName: "Ugo", email: "ugo@x" } },
];

// ── Harness ──────────────────────────────────────────────────────────────

type Reply = unknown | { status: number; body?: unknown };
const isForced = (r: unknown): r is { status: number; body?: unknown } =>
  !!r && typeof r === "object" && "status" in (r as object) && typeof (r as { status: unknown }).status === "number";

interface State {
  items: WorkItem[];
  intervals: Interval[] | { status: number };
  board: Record<string, unknown>;
  members: unknown[];
  links: unknown[];
  cqlOn: boolean;
  flag: Reply | null;
  schema: Reply | null;
  /** The server's ACTIVE intervals, for a `currentSprint()` it still receives. */
  serverActive: string[];
  /** Overrides the predicate's reply (status or body). */
  predicate: ((sent: CqlQuery) => Reply) | null;
  /** The resolved query the server returns, when the text names things. */
  resolve: ((sent: CqlQuery) => CqlQuery | null) | null;
  /** ids for the undecided-rows request. */
  ids: string[] | null;
}

let st: State;
let log: Array<{ url: string; body: unknown }> = [];
const holds = new Map<string, Promise<void>>();
const hold = (suffix: string) => {
  let release!: () => void;
  holds.set(suffix, new Promise<void>((r) => (release = r)));
  return () => {
    holds.delete(suffix);
    release();
  };
};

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

/** The server's resolve: names to refs (across "readable projects", foreign included). Null = unknown name. */
function serverResolve(q: CqlQuery): CqlQuery | null {
  const known = [...(Array.isArray(st.intervals) ? st.intervals : []), FOREIGN];
  let unknown = false;
  const val = (field: string, v: CqlValue): CqlValue[] => {
    if (v.t !== "str") return [v];
    if (field === "sprint" || field === "pi") {
      const hits = known.filter((i) => i.name === v.v);
      if (hits.length === 0) unknown = true;
      return hits.map((i) => ({ t: "ref", entity: "interval", id: i.id, label: i.name }));
    }
    if (field === "assignee") {
      const m = MEMBERS.find((x) => x.user.displayName === v.v);
      if (!m) unknown = true;
      return m ? [{ t: "ref", entity: "user", id: m.userId }] : [];
    }
    return [v];
  };
  const walk = (n: CqlNode): CqlNode => {
    if (n.op === "and" || n.op === "or") return { ...n, args: n.args.map(walk) };
    if (n.op === "not") return { ...n, arg: walk(n.arg) };
    const field = n.field.kind === "sys" ? n.field.id : "";
    if (n.op === "cmp") {
      const vs = val(field, n.value);
      return vs.length > 1 ? { op: "in", field: n.field, ...(n.cmp === "neq" ? { negate: true } : {}), values: vs } : { ...n, value: vs[0] ?? n.value };
    }
    if (n.op === "in") return { ...n, values: n.values.flatMap((v) => val(field, v)) };
    return n;
  };
  const out = normalize({ ...q, where: q.where ? walk(q.where) : null });
  return unknown ? null : out;
}

/** The server's compile, for the shapes these tests use, as a Prisma where the board evaluates. */
function compile(n: CqlNode | null): unknown {
  if (!n) return {};
  if (n.op === "and") return { AND: n.args.map(compile) };
  if (n.op === "or") return { OR: n.args.map(compile) };
  if (n.op === "not") return { NOT: compile(n.arg) };
  const field = n.field.kind === "sys" ? n.field.id : "";
  if (n.op === "empty") return field === "sprint" ? { intervalId: n.negate ? { not: null } : null } : {};
  if (n.op !== "cmp" && n.op !== "in") return {};
  const values = n.op === "cmp" ? [n.value] : n.values;
  const negate = n.op === "cmp" ? n.cmp === "neq" : !!n.negate;
  const ids = values.flatMap((v) =>
    v.t === "ref" ? [v.id] : v.t === "fn" && v.name === "currentSprint" ? st.serverActive : [],
  );
  let cond: unknown;
  if (field === "sprint") cond = { intervalId: { in: ids } };
  else if (field === "pi") {
    const all = Array.isArray(st.intervals) ? st.intervals : [];
    const kids = all.filter((i) => i.parentId && ids.includes(i.parentId)).map((i) => i.id);
    cond = { intervalId: { in: [...ids, ...kids] } };
  } else if (field === "intervalKind") cond = { interval: { is: { intervalKind: { in: values.map((v) => (v as { v: string }).v) } } } };
  else if (field === "priority") cond = { priority: { in: values.map((v) => String((v as { v: unknown }).v).toUpperCase()) } };
  else if (field === "assignee") cond = { assigneeId: { in: ids } };
  else return {};
  return negate ? { OR: [{ intervalId: null }, { NOT: cond }] } : cond;
}

function reply(url: string): unknown {
  const path = url.split("?")[0];
  if (path.endsWith("/my-layout")) return { layout: null };
  if (path.endsWith("/statuses")) return COLUMNS.map(({ key, name, category }) => ({ key, name, category }));
  if (path.endsWith("/teams")) return [];
  if (path.endsWith("/members")) return st.members;
  if (path.endsWith("/interval-changes")) return { changes: [], truncated: false };
  if (path.endsWith("/work-item-links")) return st.links;
  if (path.endsWith("/objectives")) return [];
  if (path.endsWith("/intervals")) return st.intervals;
  if (path.endsWith("/work-items")) return st.items;
  const one = path.match(/\/work-items\/([^/]+)$/);
  if (one) return st.items.find((i) => i.id === one[1]) ?? { status: 404 };
  if (/\/boards\/[^/]+$/.test(path)) return st.board;
  if (path.endsWith("/boards")) return [st.board];
  return [];
}

beforeEach(() => {
  nav.params = new URLSearchParams();
  holds.clear();
  log = [];
  st = {
    items: baseItems(),
    intervals: intervalsWith(),
    board: { id: "b1", name: "Sprint Health", type: "DASHBOARD", columns: COLUMNS, config: {} },
    members: MEMBERS,
    links: [],
    cqlOn: false,
    flag: null,
    schema: null,
    serverActive: ["pi1", "s1"],
    predicate: null,
    resolve: null,
    ids: null,
  };
  const m = byId(st.items);
  st.links = [link("l1", m.get("a5")!, m.get("b2")!), link("l2", m.get("b5")!, m.get("a2")!)];
  vi.mocked(toDeliveryItems).mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const path = url.split("?")[0];
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      log.push({ url: path, body });
      for (const [suffix, p] of holds) if (path.endsWith(suffix)) await p;
      if (path.endsWith("/query-language")) {
        const f = st.flag ?? { enabled: st.cqlOn, canManage: false };
        return isForced(f) ? json(f.body ?? { error: "nope" }, f.status) : json(f);
      }
      if (path.endsWith("/cql/schema")) {
        if (st.schema) return isForced(st.schema) ? json(st.schema.body ?? { error: "nope" }, st.schema.status) : json(st.schema);
        return st.cqlOn ? json(await cqlSchema()) : json({ error: "Not found" }, 404);
      }
      if (path.endsWith("/cql/validate")) return json({ valid: true, diagnostics: [] });
      if (path.endsWith("/cql/predicate")) {
        const sent = body.query as CqlQuery;
        if (st.predicate) {
          const r = st.predicate(sent);
          if (isForced(r)) return json(r.body ?? { error: "nope" }, r.status);
          return json(r);
        }
        const q = st.resolve ? st.resolve(sent) : serverResolve(sent);
        if (!q) return json({ error: { diagnostics: [{ code: "CQL_UNKNOWN_VALUE", message: "unknown" }] } }, 400);
        return json({ where: compile(q.where), query: q, cql: "", diagnostics: [] });
      }
      if (path.endsWith("/work-items/query")) return json({ ids: st.ids ?? [] });
      const r = reply(url);
      if (isForced(r)) return json(r.body ?? { error: "nope" }, r.status);
      return json(r);
    }),
  );
});

function makeClient(over: { retry?: number | false } = {}) {
  return new QueryClient({ defaultOptions: { queries: { retry: over.retry ?? false, retryDelay: 0 } } });
}

function setup(o: { qc?: QueryClient; boardType?: string } = {}) {
  const qc = o.qc ?? makeClient();
  const ui = () => {
    const view = <DashboardView orgId="o1" projectId="p1" projectKey="ACME" boardId="b1" />;
    return (
      <QueryClientProvider client={qc}>
        {o.boardType ? (
          <TeamLayoutProvider teamLayout orgId="o1" projectId="p1" teams={[]} initialPrefs={{ ...EMPTY_TEAM_LAYOUT_PREFS, teamId: null }}>
            <LayoutBoardProvider boardType={o.boardType} boardTeamId={null}>
              {view}
            </LayoutBoardProvider>
          </TeamLayoutProvider>
        ) : (
          view
        )}
      </QueryClientProvider>
    );
  };
  const r = render(ui());
  return {
    qc,
    ...r,
    /** A new `?cql=` (the bar writes the URL through history, which the mock never sees). */
    setCql: async (text: string) => {
      nav.params = new URLSearchParams(text ? { cql: text } : {});
      await act(async () => r.rerender(ui()));
    },
  };
}

const settle = async (qc: QueryClient) => waitFor(() => expect(qc.isFetching()).toBe(0));
const invalidate = async (qc: QueryClient, ...key: string[]) => {
  await act(async () => {
    await qc.invalidateQueries({ queryKey: orgQueryKey("acme", ...key) });
  });
  await settle(qc);
};
const count = (suffix: string) => log.filter((l) => l.url.endsWith(suffix)).length;

const scopeLine = () => screen.getByTestId("tab-scope").textContent;
const totals = () => screen.queryAllByTestId("metric-total-items").map((e) => e.textContent);
const metric = (k: string) => {
  const all = screen.getAllByTestId(`metric-${k}`).map((e) => e.textContent);
  expect(new Set(all).size).toBe(1);
  return all[0];
};
/** The four Overview numbers; every copy (mobile and desktop) must agree. */
const overview = () => ["total-items", "completed", "in-progress", "schedule-slippage"].map(metric);
const chartData = (name: string) => {
  const all = screen.getAllByTestId(`chart-${name}`).map((e) => e.getAttribute("data-chart"));
  expect(new Set(all).size).toBe(1);
  return JSON.parse(all[0]!);
};
const ready = async (qc: QueryClient) => {
  await screen.findByTestId("tab-scope");
  await settle(qc);
};
const dialogIds = () =>
  within(screen.getByRole("dialog"))
    .queryAllByRole("button")
    .filter((b) => /^ACME-\d+$/.test(b.querySelector("span")?.textContent ?? ""))
    .map((b) => (b.querySelectorAll("span")[1]?.textContent ?? "").toLowerCase())
    .sort();
const openCard = async (label: string) => {
  fireEvent.click(screen.getAllByRole("button", { name: new RegExp(`^${label}`) })[0]);
  await screen.findByRole("dialog");
};
const closeDialog = async () => {
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};
const clickSlice = async (chart: string, name: string) => {
  fireEvent.click(screen.getAllByRole("button", { name: `${chart}: ${name}` })[0]);
  await screen.findByRole("dialog");
};
const expectedBurndown = (ids: string[], interval: Interval) =>
  activeBurndown(
    st.items.filter((i) => ids.includes(i.id)),
    [interval],
    CATEGORIES,
    new Date(),
  );
const sprint = (id: string) => (st.intervals as Interval[]).find((i) => i.id === id)!;

async function pickInterval(label: string) {
  const more = screen.queryByRole("button", { name: /More filters/ });
  if (more) fireEvent.click(more);
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("combobox", { name: "Filter by interval" })[0]);
  await user.click(await screen.findByRole("option", { name: label }));
}

/** CQL on, the given saved query and/or `?cql=` text. */
function cqlBoard(opts: { saved?: CqlQuery; text?: string } = {}) {
  st.cqlOn = true;
  if (opts.saved) st.board = { ...st.board, config: { query: opts.saved } };
  if (opts.text) nav.params = new URLSearchParams({ cql: opts.text });
}
const lastPredicate = () => [...log].reverse().find((l) => l.url.endsWith("/cql/predicate"))?.body as { query: CqlQuery } | undefined;

// ── Default: the current sprint ─────────────────────────────────────────

describe("default: the whole tab is the ACTIVE sprint s1", () => {
  it("Overview counts and every card's list are s1's", async () => {
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (active).");
    // Slippage is a3 only: not b3 (other sprint), n1 (done, no interval), p1 (in the PI).
    expect(overview()).toEqual(["5", "1", "1", "1"]);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(A_IDS);
    await closeDialog();
    await openCard("Completed");
    expect(dialogIds()).toEqual(["a1"]);
    await closeDialog();
    await openCard("In Progress");
    expect(dialogIds()).toEqual(["a2"]);
    await closeDialog();
    await openCard("Schedule Slippage");
    expect(dialogIds()).toEqual(["a3"]);
  });

  it("Status and Priority: counts from s1, and each slice lists its own s1 ids", async () => {
    const { qc } = setup();
    await ready(qc);
    expect(chartData("status")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "DONE", value: 1 }),
        expect.objectContaining({ name: "IN PROGRESS", value: 1 }),
        expect.objectContaining({ name: "TODO", value: 3 }),
      ]),
    );
    expect(chartData("priority").find((p: { name: string }) => p.name === "Critical").value).toBe(1);
    expect(chartData("priority").find((p: { name: string }) => p.name === "Medium").value).toBe(4);
    for (const [slice, ids] of [
      ["DONE", ["a1"]],
      ["IN PROGRESS", ["a2"]],
      ["TODO", ["a3", "a4", "a5"]],
    ] as const) {
      await clickSlice("status", slice);
      expect(dialogIds()).toEqual(ids);
      await closeDialog();
    }
    await clickSlice("priority", "Critical");
    expect(dialogIds()).toEqual(["a4"]);
  });

  it("Workload: each bar is that assignee's s1 count", async () => {
    const { qc } = setup();
    await ready(qc);
    expect(chartData("workload")).toEqual([
      { name: "Uma", items: 2 },
      { name: "Ugo", items: 2 },
    ]);
    await clickSlice("workload", "Ugo");
    expect(dialogIds()).toEqual(["a3", "a4"]);
  });

  it("Recent Activity lists only s1's items, though the b-items were updated later", async () => {
    const { qc } = setup();
    await ready(qc);
    const feed = screen.getAllByText("Recent Activity")[0].parentElement!;
    for (const id of A_IDS) expect(within(feed).getByText(id.toUpperCase())).toBeInTheDocument();
    for (const id of [...B_IDS, "n1", "p1"]) expect(within(feed).queryByText(id.toUpperCase())).toBeNull();
  });

  it("Blocked Work lists a5, not b5; Work Type Mix counts one bug", async () => {
    const { qc } = setup();
    await ready(qc);
    expect(screen.getAllByTestId("blocked-a5").length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId("blocked-b5")).toHaveLength(0);
    screen.getAllByTestId("work-type-bug").forEach((el) => expect(el).toHaveTextContent("1 · 20%"));
  });

  it("the burndown is built from s1", async () => {
    const { qc } = setup();
    await ready(qc);
    const expected = expectedBurndown(A_IDS, sprint("s1"));
    expect(expected.length).toBeGreaterThan(0);
    expect(chartData("burndown")).toEqual(expected);
  });

  it.each(["DASHBOARD", "PORTFOLIO", "PROGRAM"])("board type %s: same scope, same ids", async (type) => {
    st.board = { ...st.board, type };
    const { qc } = setup({ boardType: type });
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (active).");
    expect(totals().every((t) => t === "5")).toBe(true);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(A_IDS);
  });
});

// ── Live drills ─────────────────────────────────────────────────────────

describe("an open list stays live", () => {
  it("a Workload list keeps its rows under a renamed member, and drops a reassigned item", async () => {
    const { qc } = setup();
    await ready(qc);
    await clickSlice("workload", "Uma");
    expect(dialogIds()).toEqual(["a1", "a2"]);
    st.members = MEMBERS.map((m) => (m.userId === "u1" ? { ...m, user: { ...m.user, displayName: "Uma Renamed" } } : m));
    await invalidate(qc, "members");
    expect(dialogIds()).toEqual(["a1", "a2"]);
    st.items = st.items.map((i) => (i.id === "a2" ? { ...i, assigneeId: "u2" } : i));
    await invalidate(qc, "work-items");
    await waitFor(() => expect(dialogIds()).toEqual(["a1"]));
  });

  it("a status-category refresh empties an open To Do list", async () => {
    const { qc } = setup();
    await ready(qc);
    await clickSlice("status", "TODO");
    expect(dialogIds()).toEqual(["a3", "a4", "a5"]);
    st.board = { ...st.board, columns: COLUMNS.map((c) => (c.key === "todo" ? { ...c, category: "IN_PROGRESS" } : c)) };
    await invalidate(qc, "board");
    await waitFor(() => expect(dialogIds()).toEqual([]));
  });

  it("Total follows an item that moves, then a sprint change", async () => {
    const { qc } = setup();
    await ready(qc);
    await openCard("Total Items");
    st.items = st.items.map((i) => (i.id === "a2" ? { ...i, intervalId: "s0" } : i));
    await invalidate(qc, "work-items");
    await waitFor(() => expect(dialogIds()).toEqual(["a1", "a3", "a4", "a5"]));
    st.intervals = intervalsWith({ s0: "ACTIVE", s1: "COMPLETED" });
    await invalidate(qc, "intervals");
    await waitFor(() => expect(dialogIds()).toEqual(["a2", ...B_IDS].sort()));
  });

  it('the "Unknown" bar counts an assignee missing from the members list, and lists exactly it', async () => {
    st.items = [...st.items, mk({ id: "a9", ticketNumber: 9, intervalId: "s1", assigneeId: "u9" })];
    const { qc } = setup();
    await ready(qc);
    expect(chartData("workload")).toEqual(expect.arrayContaining([{ name: "Unknown", items: 1 }]));
    await clickSlice("workload", "Unknown");
    expect(dialogIds()).toEqual(["a9"]);
  });
});

// ── Filter bar (CQL off) ────────────────────────────────────────────────

describe("filter bar (query language off)", () => {
  it("one non-PI interval picked: the whole tab and the burndown show it", async () => {
    const { qc } = setup();
    await ready(qc);
    await pickInterval("Sprint 5");
    await waitFor(() => expect(scopeLine()).toBe("Showing your filter's results."));
    expect(overview()).toEqual(["5", "1", "1", "1"]);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
    const expected = expectedBurndown(B_IDS, sprint("s0"));
    expect(expected.length).toBeGreaterThan(0);
    expect(chartData("burndown")).toEqual(expected);
  });

  it("a PI picked: the filter's rows (PI and its sprints), burndown from s1", async () => {
    const { qc } = setup();
    await ready(qc);
    await pickInterval("PI-002 (whole PI)");
    await waitFor(() => expect(scopeLine()).toBe("Showing your filter's results."));
    await openCard("Total Items");
    expect(dialogIds()).toEqual([...A_IDS, ...B_IDS, "p1"].sort());
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(A_IDS, sprint("s1")));
  });
});

// ── CQL on ──────────────────────────────────────────────────────────────

describe("query language on: the pick comes from the predicate's reply", () => {
  const sprintEq = (id: string): CqlQuery => ({ v: 1, where: { op: "cmp", field: { kind: "sys", id: "sprint" }, cmp: "eq", value: { t: "ref", entity: "interval", id } } });

  it("user query resolving to sprint = s0: a pick of s0", async () => {
    cqlBoard({ text: 'sprint = "Sprint 5"' });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(B_IDS, sprint("s0")));
  });

  it("saved query sprint IN (s0): a pick of s0", async () => {
    cqlBoard({ saved: fromWorkItemFilter({ intervalIds: ["s0"] }) });
    const { qc } = setup();
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(B_IDS, sprint("s0")));
  });

  it("saved query pi = pi1: filter", async () => {
    cqlBoard({ saved: { v: 1, where: { op: "cmp", field: { kind: "sys", id: "pi" }, cmp: "eq", value: { t: "ref", entity: "interval", id: "pi1" } } } });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual([...A_IDS, ...B_IDS, "p1"].sort());
  });

  it.each([
    ['sprint = "Sprint 5" OR priority = CRITICAL', [...B_IDS, "a4"].sort()],
    // SQL: NOT (NULL IN (…)) is unknown, so n1 (no interval) is not kept.
    ['NOT sprint = "Sprint 6"', [...B_IDS, "p1"].sort()],
    ["sprint IS EMPTY", ["n1"]],
  ])("user %s: filter; widgets are the predicate's rows", async (text, ids) => {
    cqlBoard({ text });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(ids);
    await closeDialog();
    // The burndown is s1 within the filter.
    expect(chartData("burndown")).toEqual(expectedBurndown(ids.filter((i) => i.startsWith("a")), sprint("s1")));
  });

  it("sprint IN currentSprint() with pi1 and s1 ACTIVE: sent as refs; filter, a-items and p1", async () => {
    cqlBoard({ text: "sprint IN currentSprint()" });
    st.resolve = (q) => normalize(q);
    const { qc } = setup();
    await ready(qc);
    const sent = JSON.stringify(lastPredicate()!.query);
    expect(sent).not.toContain('"fn"');
    expect(sent).toContain('"id":"pi1"');
    expect(sent).toContain('"id":"s1"');
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual([...A_IDS, "p1"].sort());
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(A_IDS, sprint("s1")));
  });

  it("the same with pi1 PLANNED (only s1 ACTIVE): s1's items, burndown from s1", async () => {
    cqlBoard({ text: "sprint IN currentSprint()" });
    st.intervals = intervalsWith({ pi1: "PLANNED" });
    st.serverActive = ["s1"];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(A_IDS);
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(A_IDS, sprint("s1")));
  });

  it("the same with only pi1 ACTIVE: filter (the PI's own items)", async () => {
    cqlBoard({ text: "sprint IN currentSprint()" });
    st.intervals = intervalsWith({ s1: "COMPLETED" });
    st.serverActive = ["pi1"];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(["p1"]);
  });

  describe("currentSprint() across a sprint change", () => {
    beforeEach(() => {
      cqlBoard({ text: "sprint IN currentSprint()" });
      st.intervals = intervalsWith({ pi1: "PLANNED" });
      st.serverActive = ["s1"];
    });

    it("intervals first: a new request carries ref s0 and the tab ends at the b-ids", async () => {
      const { qc } = setup();
      await ready(qc);
      await openCard("Total Items");
      expect(dialogIds()).toEqual(A_IDS);
      await closeDialog();
      st.intervals = intervalsWith({ pi1: "PLANNED", s0: "ACTIVE", s1: "COMPLETED" });
      st.serverActive = ["s0"];
      await invalidate(qc, "intervals");
      await ready(qc);
      expect(JSON.stringify(lastPredicate()!.query)).toContain('"id":"s0"');
      await openCard("Total Items");
      expect(dialogIds()).toEqual(B_IDS);
      await closeDialog();
      expect(chartData("burndown")).toEqual(expectedBurndown(B_IDS, sprint("s0")));
    });

    it("predicate first: still sent ref s1, so still the a-ids; then the intervals: b-ids", async () => {
      const { qc } = setup();
      await ready(qc);
      st.serverActive = ["s0"];
      await invalidate(qc, "board-predicate");
      expect(JSON.stringify(lastPredicate()!.query)).toContain('"id":"s1"');
      await openCard("Total Items");
      expect(dialogIds()).toEqual(A_IDS);
      await closeDialog();
      st.intervals = intervalsWith({ pi1: "PLANNED", s0: "ACTIVE", s1: "COMPLETED" });
      await invalidate(qc, "intervals");
      await ready(qc);
      await openCard("Total Items");
      expect(dialogIds()).toEqual(B_IDS);
    });
  });

  describe("currentSprint() with no ACTIVE interval", () => {
    beforeEach(() => {
      cqlBoard({ text: "sprint IN currentSprint()" });
      st.intervals = intervalsWith({ pi1: "PLANNED", s1: "PLANNED" });
      st.serverActive = [];
    });

    it("intervals first: the function is sent, no rows; then s1 starts: ref s1, the a-ids", async () => {
      const { qc } = setup();
      await ready(qc);
      expect(JSON.stringify(lastPredicate()!.query)).toContain('"fn"');
      expect(scopeLine()).toBe("Showing your filter's results.");
      expect(totals().every((t) => t === "0")).toBe(true);
      st.intervals = intervalsWith({ pi1: "PLANNED", s1: "ACTIVE" });
      st.serverActive = ["s1"];
      await invalidate(qc, "intervals");
      await ready(qc);
      expect(JSON.stringify(lastPredicate()!.query)).toContain('"id":"s1"');
      await openCard("Total Items");
      expect(dialogIds()).toEqual(A_IDS);
      await closeDialog();
      expect(chartData("burndown")).toEqual(expectedBurndown(A_IDS, sprint("s1")));
    });

    it("predicate first: the board reads intervals once more on its own, then picks s1", async () => {
      const { qc } = setup();
      await ready(qc);
      const reads = count("/intervals");
      st.intervals = intervalsWith({ pi1: "PLANNED", s1: "ACTIVE" });
      st.serverActive = ["s1"];
      await invalidate(qc, "board-predicate");
      await ready(qc);
      await waitFor(() => expect(JSON.stringify(lastPredicate()!.query)).toContain('"id":"s1"'));
      await settle(qc);
      expect(count("/intervals")).toBe(reads + 1);
      await openCard("Total Items");
      expect(dialogIds()).toEqual(A_IDS);
      await closeDialog();
      expect(chartData("burndown")).toEqual(expectedBurndown(A_IDS, sprint("s1")));
    });

    it("nothing starts: one re-read per reply, never one per render", async () => {
      const { qc } = setup();
      await ready(qc);
      // The load and the one re-read of the reply that still held the function.
      expect(count("/intervals")).toBe(2);
      await invalidate(qc, "members");
      await invalidate(qc, "work-items");
      await settle(qc);
      expect(count("/intervals")).toBe(2);
    });
  });

  it("user priority = CRITICAL only: current s1, so a4", async () => {
    cqlBoard({ text: "priority = CRITICAL" });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (active).");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(["a4"]);
  });

  it("a 2-clause saved query plus a user query: nested AND, still a pick of s0", async () => {
    cqlBoard({
      saved: fromWorkItemFilter({ priorities: ["HIGH", "CRITICAL"], intervalIds: ["s0"] }),
      text: "assignee = Ugo",
    });
    const { qc } = setup();
    await ready(qc);
    expect(JSON.stringify(lastPredicate()!.query.where)).toMatch(/"op":"and","args":\[\{"op":"and"/);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(["b4"]);
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(["b4"], sprint("s0")));
  });

  it("a shared name, IN (s0, foreignY): the foreign ref is dropped, a pick of s0 (burndown from s0)", async () => {
    cqlBoard({ text: 'sprint IN ("Sprint 5", "Foreign 9")' });
    const { qc } = setup();
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
    await closeDialog();
    const expected = expectedBurndown(B_IDS, sprint("s0"));
    expect(expected.length).toBeGreaterThan(0);
    expect(chartData("burndown")).toEqual(expected);
  });

  it("a legacy row in foreignY that the filter keeps: filter, the row stays", async () => {
    st.items = [...st.items, mk({ id: "f1", ticketNumber: 31, intervalId: "foreignY" })];
    cqlBoard({ text: 'sprint IN ("Sprint 5", "Foreign 9")' });
    const { qc } = setup();
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual([...B_IDS, "f1"].sort());
    await closeDialog();
    // s1 within the filter: empty.
    expect(chartData("burndown")).toEqual([]);
  });

  it("predicate held: the skeleton, no counts; released: narrowed counts", async () => {
    cqlBoard();
    const { qc, setCql } = setup();
    await ready(qc);
    const release = hold("/cql/predicate");
    await setCql('sprint = "Sprint 5"');
    await waitFor(() => expect(screen.queryByTestId("tab-scope")).toBeNull());
    expect(screen.queryAllByTestId("metric-total-items")).toHaveLength(0);
    release();
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
  });

  it("validate and predicate disagree (a name moved): the tab follows the predicate's reply", async () => {
    cqlBoard({ text: 'sprint = "Sprint 6"' });
    // Validate says s1; the predicate (the rows) says s0.
    st.resolve = () => normalize(sprintEq("s0"));
    const { qc } = setup();
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
    await closeDialog();
    expect(chartData("burndown")).toEqual(expectedBurndown(B_IDS, sprint("s0")));
  });

  it("predicate 400 (unknown name): filter line, the board's empty rows", async () => {
    cqlBoard({ text: 'sprint = "Nope"' });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    expect(totals().every((t) => t === "0")).toBe(true);
  });

  it.each([500, 429])("predicate %s on first answer: Failed to apply the filter; Retry recovers", async (status) => {
    cqlBoard({ text: 'sprint = "Sprint 5"' });
    st.predicate = () => ({ status });
    const { qc } = setup();
    await screen.findByText("Failed to apply the filter");
    await settle(qc);
    expect(screen.queryAllByTestId("metric-total-items")).toHaveLength(0);
    expect(screen.queryByText("Showing your filter's results.")).toBeNull();
    st.predicate = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
  });

  it.each(["/query-language", "/cql/schema"])("%s read fails with a saved query: retry state, never the filter-bar path", async (route) => {
    cqlBoard({ saved: fromWorkItemFilter({ intervalIds: ["s0"] }) });
    if (route === "/query-language") st.flag = { status: 500 };
    else st.schema = { status: 500 };
    const { qc } = setup();
    await screen.findByText("Failed to apply the filter");
    await settle(qc);
    expect(screen.queryAllByTestId("metric-total-items")).toHaveLength(0);
    expect(screen.queryByText("Showing Sprint 6 (active).")).toBeNull();
    st.flag = null;
    st.schema = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
  });

  it("flag read fails with no saved query and no text: current s1 as normal", async () => {
    st.flag = { status: 500 };
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (active).");
    expect(totals().every((t) => t === "5")).toBe(true);
  });

  it("a predicate reply with no query: filter line, the predicate's rows", async () => {
    cqlBoard({ text: "priority = CRITICAL" });
    st.predicate = () => ({ where: { priority: { in: ["CRITICAL"] } } });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(["a4", "b4"]);
  });

  it("text that does not parse, no saved query: current s1", async () => {
    cqlBoard({ text: "sprint = = (" });
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (active).");
    expect(totals().every((t) => t === "5")).toBe(true);
  });

  it.each(["/query-language", "/cql/schema"])("%s still loading with a saved query: the skeleton, never s1's counts", async (route) => {
    cqlBoard({ saved: fromWorkItemFilter({ intervalIds: ["s0"] }) });
    const release = hold(route);
    const { qc } = setup();
    await waitFor(() => expect(count(route)).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("tab-scope")).toBeNull();
    expect(screen.queryAllByTestId("metric-total-items")).toHaveLength(0);
    release();
    await ready(qc);
    await openCard("Total Items");
    expect(dialogIds()).toEqual(B_IDS);
  });

  it("intervalKind = PROGRAM_INCREMENT: filter, p1 only", async () => {
    cqlBoard({ text: "intervalKind = PROGRAM_INCREMENT" });
    st.ids = ["p1"];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual(["p1"]);
  });

  it("intervalKind = SPRINT: filter, both sprints' items", async () => {
    cqlBoard({ text: "intervalKind = SPRINT" });
    st.ids = [...A_IDS, ...B_IDS];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing your filter's results.");
    await openCard("Total Items");
    expect(dialogIds()).toEqual([...A_IDS, ...B_IDS].sort());
  });

  it("predicate 404 (switched off meanwhile): Retry reads the switch again; the filter-bar path", async () => {
    cqlBoard({ text: 'sprint = "Sprint 5"' });
    st.predicate = () => ({ status: 404 });
    const { qc } = setup();
    await screen.findByText("Failed to apply the filter");
    await settle(qc);
    st.cqlOn = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready(qc);
    expect(screen.queryByText("Failed to apply the filter")).toBeNull();
    expect(scopeLine()).toBe("Showing Sprint 6 (active).");
    expect(totals().every((t) => t === "5")).toBe(true);
  });

  it("an open list closes while the tab holds on a new query", async () => {
    cqlBoard();
    const { qc, setCql } = setup();
    await ready(qc);
    await openCard("Total Items");
    const release = hold("/cql/predicate");
    await setCql('sprint = "Sprint 5"');
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    release();
    await ready(qc);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// ── Fallbacks, failures, access ─────────────────────────────────────────

describe("which interval, and when it can't be known", () => {
  it("no ACTIVE interval: the last completed one", async () => {
    st.intervals = [
      { ...PI(), status: "COMPLETED" },
      { ...S1(), status: "COMPLETED" },
      S0(),
    ] as Interval[];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (last completed).");
    expect(totals().every((t) => t === "5")).toBe(true);
  });

  it("only PLANNED intervals: the newest", async () => {
    st.intervals = [
      { ...S1(), status: "PLANNED" },
      { ...S0(), status: "PLANNED" },
    ] as Interval[];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (planned).");
  });

  it("no intervals at all: every item", async () => {
    st.intervals = [];
    const { qc } = setup();
    await ready(qc);
    expect(scopeLine()).toBe("No sprints yet — showing all items.");
    expect(totals().every((t) => t === "12")).toBe(true);
  });

  it("intervals 500 on first load: Failed to load sprints, no counts; Retry recovers", async () => {
    st.intervals = { status: 500 };
    const { qc } = setup();
    await screen.findByText("Failed to load sprints");
    await waitFor(() => expect(count("/intervals")).toBe(2));
    await settle(qc);
    expect(screen.queryAllByTestId("metric-total-items")).toHaveLength(0);
    st.intervals = intervalsWith();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready(qc);
    expect(totals().every((t) => t === "5")).toBe(true);
  });

  it("intervals 500 on first load with a saved layout: no widget value", async () => {
    st.board = {
      ...st.board,
      config: { widgets: [{ id: "w-counter", type: "counter", config: { title: "Open work", metric: "total" }, layout: { x: 0, y: 0, w: 3, h: 2 } }] },
    };
    st.intervals = { status: 500 };
    const { qc } = setup();
    await screen.findByText("Failed to load sprints");
    await waitFor(() => expect(count("/intervals")).toBe(2));
    await settle(qc);
    expect(screen.queryAllByTestId(/^widget-value-/)).toHaveLength(0);
    st.intervals = intervalsWith();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready(qc);
    screen.getAllByTestId("widget-value-w-counter").forEach((el) => expect(el).toHaveTextContent("5"));
  });

  it("a failed refresh keeps the last list and says so", async () => {
    const { qc } = setup();
    await ready(qc);
    st.intervals = { status: 500 };
    await invalidate(qc, "intervals");
    await waitFor(() => expect(count("/intervals")).toBe(3));
    await settle(qc);
    expect(scopeLine()).toBe("Showing Sprint 6 (active). The interval list could not be refreshed.");
    expect(totals().every((t) => t === "5")).toBe(true);
  });

  it("no access (403 on first load): what the filter keeps, no Retry, no Interval select", async () => {
    st.intervals = { status: 403 };
    const { qc } = setup();
    await ready(qc);
    expect(screen.getAllByPlaceholderText(/search/i).length).toBeGreaterThan(0);
    expect(scopeLine()).toBe("Showing all items (you can't see sprints).");
    expect(totals().every((t) => t === "12")).toBe(true);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const more = screen.queryByRole("button", { name: /More filters/ });
    if (more) fireEvent.click(more);
    expect(screen.queryAllByRole("combobox", { name: "Filter by interval" })).toHaveLength(0);
  });

  /** `/intervals` answers 403 the first time, 500 after that. */
  const deniedThenFailing = () => {
    const fetchMock = vi.mocked(fetch);
    const real = fetchMock.getMockImplementation()!;
    let calls = 0;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).split("?")[0].endsWith("/intervals")) {
        calls += 1;
        log.push({ url: "/intervals", body: undefined });
        return json({ error: "x" }, calls === 1 ? 403 : 500);
      }
      return real(input, init);
    });
  };

  // The app retries once (query-provider.tsx); the harness client does not,
  // which would hide a retried 403. So these build the app's client.
  it("a 403 on first load is never retried", async () => {
    deniedThenFailing();
    const { qc } = setup({ qc: makeClient({ retry: 1 }) });
    await ready(qc);
    expect(scopeLine()).toBe("Showing all items (you can't see sprints).");
    expect(count("/intervals")).toBe(1);
  });

  it("a 403 is not retried with b1's detail sheet open either", async () => {
    const { qc } = setup({ qc: makeClient({ retry: 1 }) });
    await ready(qc);
    await openCard("Total Items");
    fireEvent.click(within(screen.getByRole("dialog")).getByText("A1"));
    await screen.findByTestId("detail-sheet");
    const before = count("/intervals");
    deniedThenFailing();
    await invalidate(qc, "intervals");
    await settle(qc);
    expect(scopeLine()).toBe("Showing all items (you can't see sprints).");
    expect(count("/intervals") - before).toBe(1);
  });

  it("access lost: nothing from the intervals read shows anywhere until a read succeeds", async () => {
    const { qc } = setup();
    await ready(qc);
    await pickInterval("Sprint 5");
    await waitFor(() => expect(totals().every((t) => t === "5")).toBe(true));
    await openCard("Total Items");
    fireEvent.click(within(screen.getByRole("dialog")).getByText("B1"));
    expect(await screen.findByTestId("detail-sheet")).toHaveTextContent("B1 in Sprint 5");

    st.intervals = { status: 403 };
    await invalidate(qc, "intervals");
    await waitFor(() => expect(scopeLine()).toBe("Showing all items (you can't see sprints)."));
    expect(screen.getByTestId("detail-sheet")).toHaveTextContent("B1 in no interval");
    for (const name of ["Sprint 5", "Sprint 6", "PI-002"]) expect(screen.queryByText(new RegExp(name))).toBeNull();
    // The s0 pick is cleared: every item the filter keeps.
    expect(totals().every((t) => t === "12")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Burndown" }));
    await settle(qc);
    for (const name of ["Sprint 5", "Sprint 6", "PI-002"]) expect(screen.queryByText(new RegExp(name))).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    fireEvent.click(await screen.findByRole("tab", { name: "By increment" }));
    await settle(qc);
    for (const name of ["Sprint 5", "Sprint 6", "PI-002"]) expect(screen.queryByText(new RegExp(name))).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Current sprint" }));

    st.intervals = { status: 500 };
    const before = count("/intervals");
    await invalidate(qc, "intervals");
    // Wait for the retried request: until then the query still holds the 403.
    await waitFor(() => expect(count("/intervals")).toBe(before + 2));
    await settle(qc);
    expect(scopeLine()).toBe("Showing all items (you can't see sprints).");
    expect(screen.queryByText(/Sprint 6/)).toBeNull();

    st.intervals = intervalsWith();
    await invalidate(qc, "intervals");
    await waitFor(() => expect(scopeLine()).toBe("Showing Sprint 6 (active)."));
    expect(totals().every((t) => t === "5")).toBe(true);
  });
});

// ── Other tabs, and where delivery data is built ────────────────────────

describe("the other tabs do not move", () => {
  it("Burndown tab: its own picker charts s0 from the b-items", async () => {
    const { qc } = setup();
    await ready(qc);
    fireEvent.click(screen.getByRole("tab", { name: "Burndown" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Sprint to chart" }), { target: { value: "s0" } });
    await waitFor(() => {
      const data = JSON.parse(screen.getByTestId("line-chart").getAttribute("data-chart")!);
      // Five b-items in scope at the start of s0.
      expect(data[0].remaining).toBe(5);
    });
  });

  it("Across time: Throughput counts a1 and b1; Cycle time covers both", async () => {
    const { qc } = setup();
    await ready(qc);
    fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
    await screen.findByText(/How many items are we finishing per sprint\?/);
    const bars = screen.getAllByTestId("bar-chart").map((e) => JSON.parse(e.getAttribute("data-chart")!));
    const thr = bars.find((d) => Array.isArray(d) && d[0] && "intervalId" in d[0]);
    expect(Object.fromEntries(thr.map((p: { intervalId: string; count: number }) => [p.intervalId, p.count]))).toEqual({ s0: 1, s1: 1 });
    expect(screen.getByText(/Measured over 2 of 3 finished items/)).toBeInTheDocument();
  });

  it.each([false, true])("delivery items are built per tab, from the narrowed list (saved layout: %s)", async (saved) => {
    if (saved) {
      st.board = {
        ...st.board,
        config: { widgets: [{ id: "w-counter", type: "counter", config: { title: "Open work", metric: "total" }, layout: { x: 0, y: 0, w: 3, h: 2 } }] },
      };
    }
    const spy = vi.mocked(toDeliveryItems);
    const { qc } = setup();
    await ready(qc);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    for (const [list] of spy.mock.calls) expect(list.length).toBeLessThanOrEqual(5);
    const before = spy.mock.calls.length;
    fireEvent.click(screen.getByRole("tab", { name: "Burndown" }));
    await screen.findByRole("combobox", { name: "Sprint to chart" });
    await settle(qc);
    expect(spy.mock.calls.length).toBe(before);
  });
});
