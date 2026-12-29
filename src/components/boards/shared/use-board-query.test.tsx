// @vitest-environment jsdom
//
// A board on the query language: its baseline (stored query, pre-CQL saved
// filter, sprint), the user's query ANDed on, decided in the browser, with the
// server's ids for rows the browser can't decide, and never the unfiltered
// board while it waits.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, cleanup, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

let params = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => params,
  usePathname: () => "/acme/projects/ENG/boards/b1",
}));
vi.mock("@/lib/query/json-fetcher", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn() };
});

import { boardBaseline, useBoardQuery } from "./use-board-query";
import { printCql } from "@/lib/query/print";
import { withoutProjectClauses } from "@/components/work-items/save-as-board-dialog";
import { jsonFetch, FetchError } from "@/lib/query/json-fetcher";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";
import type { CqlNode } from "@/lib/query/ast";

const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };
const ROWS = [
  { id: "a", orgId: "o1", projectId: "p1", priority: "HIGH", archivedAt: null },
  { id: "b", orgId: "o1", projectId: "p1", priority: "LOW", archivedAt: null },
];

/** Answers like the server: the predicate is whatever the test sets; ids too. */
let predicate: unknown = {};
let ids: string[] = [];
function serve(cqlOn = true) {
  vi.mocked(jsonFetch).mockImplementation((async (url: string) => {
    if (url.endsWith("/query-language")) return { enabled: cqlOn, canManage: false };
    if (url.endsWith("/cql/schema")) {
      if (!cqlOn) throw new FetchError(404, { error: "Not found" }, "Not found");
      return SCHEMA;
    }
    if (url.endsWith("/cql/validate")) return { valid: true, diagnostics: [] };
    if (url.endsWith("/cql/predicate")) return { where: predicate };
    if (url.endsWith("/work-items/query")) return { ids };
    return [];
  }) as never);
}
const calls = (suffix: string) => vi.mocked(jsonFetch).mock.calls.filter(([u]) => String(u).endsWith(suffix));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
const run = (config?: unknown, sprint?: Parameters<typeof useBoardQuery>[0]["sprint"]) =>
  renderHook(() => useBoardQuery({ orgId: "o1", projectId: "p1", config, sprint, rows: ROWS }), { wrapper });

beforeEach(() => {
  params = new URLSearchParams();
  predicate = {};
  ids = [];
  vi.mocked(jsonFetch).mockReset();
});
afterEach(cleanup);

describe("boardBaseline", () => {
  it("is the stored query, a pre-CQL saved filter (its project list dropped), and the sprint", () => {
    const q = { v: 1, where: { op: "cmp", field: { kind: "sys", id: "priority" }, cmp: "eq", value: { t: "str", v: "HIGH" } } };
    expect(boardBaseline({ query: q }).query?.where).toEqual(q.where);
    const legacy = boardBaseline({ savedFilter: { priorities: ["HIGH"], projectIds: ["elsewhere"] } }).query;
    expect(JSON.stringify(legacy)).toContain("HIGH");
    expect(JSON.stringify(legacy)).not.toContain("elsewhere");
    expect(boardBaseline({}, { id: "s1", name: "Sprint 4" }).query?.where).toMatchObject({ value: { t: "ref", entity: "interval", id: "s1", label: "Sprint 4" } });
    expect(boardBaseline({}).query).toBeNull();
  });
  it("an unreadable stored query is a problem, never 'everything'", () => {
    const b = boardBaseline({ query: { v: 1, where: { op: "bogus" } } });
    expect(b.problem).toMatch(/can read/);
  });
  it("storedEmpty: no stored query and a saved filter, if any, empty without its projects; never with a problem", () => {
    expect(boardBaseline({}).storedEmpty).toBe(true);
    expect(boardBaseline({ savedFilter: { projectIds: ["p1"] } }).storedEmpty).toBe(true);
    expect(boardBaseline({ savedFilter: { priorities: ["HIGH"] } }).storedEmpty).toBe(false);
    expect(boardBaseline({ query: { v: 1, where: null } }).storedEmpty).toBe(false);
    expect(boardBaseline({ query: { v: 1, where: { op: "bogus" } } }).storedEmpty).toBe(false);
  });
});

/** The leaf that names interval `id`, wherever it sits in the query. */
function leafFor(q: unknown, id: string): { field: { id: string } } | undefined {
  const node = q as { op?: string; args?: unknown[]; where?: unknown; value?: { id?: string } };
  if (node?.where !== undefined) return leafFor(node.where, id);
  if (node?.args) for (const a of node.args) { const hit = leafFor(a, id); if (hit) return hit; }
  return node?.value?.id === id ? (node as { field: { id: string } }) : undefined;
}

describe("boardBaseline: a Program Increment", () => {
  // A PI holds sprints, and work can also be planned into the PI itself. The
  // `sprint` field matches only the interval named, so `sprint = <PI>` showed
  // the PI's own items and none of its sprints'. `pi` is the field that means
  // "this PI or any sprint inside it".
  it("a PI is `pi = …`; a sprint stays `sprint = …`", () => {
    const pi = boardBaseline({}, { id: "pi1", name: "PI 9", kind: "PROGRAM_INCREMENT" }).query;
    expect(leafFor(pi, "pi1")?.field.id).toBe("pi");
    expect(printCql(pi!)).toBe('pi = "PI 9"');

    const sprint = boardBaseline({}, { id: "s1", name: "Sprint 4", kind: "SPRINT" }).query;
    expect(leafFor(sprint, "s1")?.field.id).toBe("sprint");
    expect(printCql(sprint!)).toBe('sprint = "Sprint 4"');
  });

  it("an interval of unknown kind is matched exactly, as it always was", () => {
    expect(leafFor(boardBaseline({}, { id: "x1" }).query, "x1")?.field.id).toBe("sprint");
  });

  it("the PI clause is ANDed onto a stored query, like a sprint", () => {
    const q = { v: 1, where: { op: "cmp", field: { kind: "sys", id: "priority" }, cmp: "eq", value: { t: "str", v: "HIGH" } } };
    const b = boardBaseline({ query: q }, { id: "pi1", name: "PI 9", kind: "PROGRAM_INCREMENT" }).query;
    expect(b?.where).toMatchObject({ op: "and" });
    expect(leafFor(b, "pi1")?.field.id).toBe("pi");
    expect(JSON.stringify(b)).toContain("HIGH");
  });
});

describe("withoutProjectClauses (Save as board)", () => {
  it("drops top-level project clauses only", () => {
    const p: CqlNode = { op: "cmp", field: { kind: "sys", id: "project" }, cmp: "eq", value: { t: "ref", entity: "project", id: "x" } };
    const t: CqlNode = { op: "text", field: { kind: "sys", id: "summary" }, query: "radar" };
    expect(withoutProjectClauses({ v: 1, where: { op: "and", args: [p, t] } }).where).toEqual(t);
    expect(withoutProjectClauses({ v: 1, where: p }).where).toBeNull();
    const or: CqlNode = { op: "or", args: [p, t] };
    expect(withoutProjectClauses({ v: 1, where: or }).where).toEqual(or);
  });
});

describe("useBoardQuery", () => {
  it("with the query language off it is disabled and the board keeps its legacy filter", async () => {
    serve(false);
    const { result } = run();
    await waitFor(() => expect(calls("/query-language").length).toBe(1));
    expect(result.current.enabled).toBe(false);
    // Off: the schema (a 404 while off) is never asked for.
    expect(calls("/cql/schema")).toHaveLength(0);
  });

  it("no baseline and no query: every row, no predicate request", async () => {
    serve();
    const { result } = run();
    await waitFor(() => expect(result.current.enabled).toBe(true));
    expect(ROWS.every((r) => result.current.keep(r))).toBe(true);
    expect(calls("/cql/predicate")).toHaveLength(0);
  });

  it("decides rows in the browser from the predicate: nothing until it arrives", async () => {
    serve();
    params = new URLSearchParams("cql=priority%20%3D%20HIGH");
    predicate = { priority: { in: ["HIGH"] } };
    const { result } = run();
    await waitFor(() => expect(result.current.enabled).toBe(true));
    // Before the predicate: nothing shows (never the unfiltered board).
    await waitFor(() => expect(result.current.keep(ROWS[0])).toBe(true));
    expect(result.current.keep(ROWS[1])).toBe(false);
    // The query sent is the user's AND the board's project.
    const body = JSON.parse(String((calls("/cql/predicate")[0][1] as RequestInit).body));
    expect(JSON.stringify(body.query)).toContain('"id":"p1"');
    expect(calls("/work-items/query")).toHaveLength(0);
  });

  it("while the predicate loads, the board shows nothing and says it's filtering", async () => {
    serve();
    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) =>
      String(url).endsWith("/cql/predicate") ? new Promise(() => {}) : base(url, init)) as never);
    params = new URLSearchParams("cql=priority%20%3D%20HIGH");
    const { result } = run();
    await waitFor(() => expect(calls("/cql/predicate")).toHaveLength(1));
    expect(result.current.pending).toBe(true);
    expect(ROWS.some((r) => result.current.keep(r))).toBe(false);
  });

  it("rows the browser can't decide are settled by the server's ids, in one request", async () => {
    serve();
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    predicate = { watchers: { some: { userId: "me" } } };
    ids = ["b"];
    const { result } = run();
    await waitFor(() => expect(result.current.keep(ROWS[1])).toBe(true));
    expect(result.current.keep(ROWS[0])).toBe(false);
    expect(calls("/work-items/query")).toHaveLength(1);
    expect(JSON.parse(String((calls("/work-items/query")[0][1] as RequestInit).body)).idsOnly).toBe(true);
  });

  it("asks the server only about the rows it couldn't decide (`among`)", async () => {
    serve();
    params = new URLSearchParams("cql=priority%20%3D%20HIGH%20OR%20watcher%20%3D%20me");
    // Row a is decided (HIGH); row b needs the server (its watchers).
    predicate = { OR: [{ priority: { in: ["HIGH"] } }, { watchers: { some: { userId: "me" } } }] };
    ids = ["b"];
    const { result } = run();
    await waitFor(() => expect(result.current.keep(ROWS[1])).toBe(true));
    expect(result.current.keep(ROWS[0])).toBe(true);
    expect(calls("/work-items/query")).toHaveLength(1);
    expect(JSON.parse(String((calls("/work-items/query")[0][1] as RequestInit).body)).among).toEqual(["b"]);
  });

  it("asks again when the board's rows change, and keeps its last answer while it waits", async () => {
    serve();
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    predicate = { watchers: { some: { userId: "me" } } };
    ids = ["a"];
    // One client across re-renders, as on the page: the cache is what's under test.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stable = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const v1 = ROWS.map((r) => ({ ...r, updatedAt: "2026-11-16T10:00:00.000Z" }));
    const { result, rerender } = renderHook(({ rows }) => useBoardQuery({ orgId: "o1", projectId: "p1", rows }), {
      wrapper: stable,
      initialProps: { rows: v1 },
    });
    await waitFor(() => expect(result.current.keep(v1[0])).toBe(true));
    expect(result.current.keep(v1[1])).toBe(false);
    expect(calls("/work-items/query")).toHaveLength(1);

    // The same rows again (a re-render, a refetch that changed nothing): no new request.
    rerender({ rows: v1.map((r) => ({ ...r })) });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(calls("/work-items/query")).toHaveLength(1);

    // Row b is edited (its updatedAt moves): the server is asked again, about
    // both undecided rows, and until it answers the board keeps what it showed.
    let answer!: (v: unknown) => void;
    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) =>
      String(url).endsWith("/work-items/query") ? new Promise((r) => (answer = r)) : base(url, init)) as never);
    const v2 = [v1[0], { ...v1[1], updatedAt: "2026-11-16T10:05:00.000Z" }];
    rerender({ rows: v2 });
    await waitFor(() => expect(calls("/work-items/query")).toHaveLength(2));
    expect(JSON.parse(String((calls("/work-items/query")[1][1] as RequestInit).body)).among).toEqual(["a", "b"]);
    expect(result.current.pending).toBe(false);
    expect(result.current.keep(v2[0])).toBe(true);
    expect(result.current.keep(v2[1])).toBe(false);

    await act(async () => answer({ ids: ["b"] }));
    await waitFor(() => expect(result.current.keep(v2[1])).toBe(true));
    expect(result.current.keep(v2[0])).toBe(false);
  });

  it("a new query never shows the last query's answer while it waits", async () => {
    serve();
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    predicate = { watchers: { some: { userId: "me" } } };
    ids = ["a", "b"];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stable = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(() => useBoardQuery({ orgId: "o1", projectId: "p1", rows: ROWS }), { wrapper: stable });
    await waitFor(() => expect(ROWS.every((r) => result.current.keep(r))).toBe(true));

    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) =>
      String(url).endsWith("/work-items/query") ? new Promise(() => {}) : base(url, init)) as never);
    params = new URLSearchParams("cql=watcher%20!%3D%20me");
    predicate = { NOT: { watchers: { some: { userId: "me" } } } };
    rerender();
    await waitFor(() => expect(calls("/work-items/query")).toHaveLength(2));
    expect(result.current.pending).toBe(true);
    expect(ROWS.some((r) => result.current.keep(r))).toBe(false);
  });

  it("when the server runs out of time, the board says to try again, not to narrow by project", async () => {
    serve();
    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    // What the server says to every caller (lib/query/timeout.server.ts).
    const timeout = {
      code: "CQL_TIMEOUT", severity: "error", message: "This query took too long. Narrow it with a project, a sprint or a date range.",
      from: 0, to: 0, line: 1, column: 1,
    };
    vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) =>
      String(url).endsWith("/work-items/query")
        ? Promise.reject(new FetchError(422, { error: { code: "CQL_TIMEOUT", message: timeout.message, diagnostics: [timeout] } }, timeout.message))
        : base(url, init)) as never);
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    predicate = { watchers: { some: { userId: "me" } } };
    const { result } = run();
    await waitFor(() => expect(result.current.diagnostics).toHaveLength(1));
    expect(result.current.diagnostics[0]).toMatchObject({ code: "CQL_TIMEOUT", severity: "error" });
    expect(result.current.diagnostics[0].message).not.toMatch(/project|sprint/i);
    expect(result.current.diagnostics[0].message).toMatch(/try again/i);
  });

  it("when the server won't settle them, the bar says why, and the board keeps only what it decided", async () => {
    serve();
    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    const tooMany = {
      code: "CQL_LIMIT", severity: "error", message: "This board needs the server to check 5,001 of its items, and it checks at most 5,000 at a time. Narrow the filter.",
      from: 0, to: 0, line: 1, column: 1,
    };
    vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) =>
      String(url).endsWith("/work-items/query")
        ? Promise.reject(new FetchError(400, { error: { code: "CQL_INVALID", message: tooMany.message, diagnostics: [tooMany] } }, tooMany.message))
        : base(url, init)) as never);
    params = new URLSearchParams("cql=priority%20%3D%20HIGH%20OR%20watcher%20%3D%20me");
    // Row a is decided (HIGH); row b needs the server (its watchers).
    predicate = { OR: [{ priority: { in: ["HIGH"] } }, { watchers: { some: { userId: "me" } } }] };
    const { result } = run();
    await waitFor(() => expect(result.current.diagnostics).toEqual([tooMany]));
    expect(result.current.pending).toBe(false);
    expect(result.current.keep(ROWS[0])).toBe(true);
    expect(result.current.keep(ROWS[1])).toBe(false);
  });

  it("with more rows to check than the server takes at once, it says so without asking", async () => {
    serve();
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    predicate = { watchers: { some: { userId: "me" } } };
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, orgId: "o1", projectId: "p1", priority: "LOW", archivedAt: null }));
    const over = renderHook(() => useBoardQuery({ orgId: "o1", projectId: "p1", rows: many(5_001) }), { wrapper });
    await waitFor(() =>
      expect(over.result.current.diagnostics).toEqual([
        {
          code: "CQL_LIMIT", severity: "error", from: 0, to: 0, line: 1, column: 1,
          message: "This board needs the server to check 5,001 of its items, and it checks at most 5,000 at a time. Narrow the filter.",
        },
      ]),
    );
    expect(over.result.current.pending).toBe(false);
    expect(over.result.current.keep({ id: "r0" })).toBe(false);
    expect(calls("/work-items/query")).toHaveLength(0);
    over.unmount();
    // Positive control: at the cap it asks, once, about all of them.
    const at = renderHook(() => useBoardQuery({ orgId: "o1", projectId: "p1", rows: many(5_000) }), { wrapper });
    await waitFor(() => expect(calls("/work-items/query")).toHaveLength(1));
    expect(JSON.parse(String((calls("/work-items/query")[0][1] as RequestInit).body)).among).toHaveLength(5_000);
    expect(at.result.current.diagnostics).toEqual([]);
  });

  it("a failure with no reason still says the board couldn't finish, never silently fewer rows", async () => {
    serve();
    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) =>
      String(url).endsWith("/work-items/query") ? Promise.reject(new FetchError(502, null, "")) : base(url, init)) as never);
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    predicate = { watchers: { some: { userId: "me" } } };
    const { result } = run();
    await waitFor(() => expect(result.current.diagnostics).toHaveLength(1));
    expect(result.current.diagnostics[0]).toMatchObject({ severity: "error", message: expect.stringMatching(/couldn't finish filtering/) });
  });

  it("a PI scope asks the server for `pi`, and the scope line says so", async () => {
    serve();
    const { result } = run(undefined, { id: "pi1", name: "PI 9", kind: "PROGRAM_INCREMENT" });
    await waitFor(() => expect(calls("/cql/predicate")).toHaveLength(1));
    const sent = JSON.parse(String((calls("/cql/predicate")[0][1] as RequestInit).body)).query;
    expect(leafFor(sent, "pi1")?.field.id).toBe("pi");
    expect(result.current.baselineCql).toBe('pi = "PI 9"');
  });

  it("while the selection's kind is still unknown, nothing shows and nothing is asked", async () => {
    serve();
    const { result } = renderHook(
      () => useBoardQuery({ orgId: "o1", projectId: "p1", sprint: { id: "pi1" }, scopePending: true, rows: ROWS }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.enabled).toBe(true));
    // Long enough for an enabled query to have fired; the PI case above, with
    // the same setup and the scope known, does send one.
    await new Promise((r) => setTimeout(r, 50));
    expect(calls("/cql/predicate")).toHaveLength(0);
    expect(result.current.pending).toBe(true);
    expect(ROWS.some((r) => result.current.keep(r))).toBe(false);
    // No scope line yet: `sprint = <id>` would be a guess about the kind.
    expect(result.current.baselineCql).toBeNull();
  });

  it("a board whose saved query can't be read shows nothing and says why", async () => {
    serve();
    const { result } = run({ query: { v: 1, where: { op: "bogus" } } });
    await waitFor(() => expect(result.current.enabled).toBe(true));
    expect(result.current.problem).toBeTruthy();
    expect(ROWS.some((r) => result.current.keep(r))).toBe(false);
    expect(calls("/cql/predicate")).toHaveLength(0);
  });
});

// ── scopeWhere (USMCPO-64): the resolved filter the board's rows come from ──
//
// Sprint Health reads which interval the filter picks from the predicate
// REPLY's `query`, the same reply that decides the rows. These pin each state.
describe("useBoardQuery: scopeWhere", () => {
  type Reply = (body: { query?: { where?: unknown } }) => unknown;
  const HIGH = { op: "cmp", field: { kind: "sys", id: "priority" }, cmp: "eq", value: { t: "str", v: "HIGH" } };
  const BASELINE = { query: { v: 1, where: HIGH } };
  /** Per-route answers; a test swaps one. The predicate echoes the query it was sent, as the server resolves it. */
  let routes: Record<string, Reply>;
  const never = () => new Promise(() => {});
  beforeEach(() => {
    routes = {
      "/query-language": () => ({ enabled: true, canManage: false }),
      "/cql/schema": () => SCHEMA,
      "/cql/validate": () => ({ valid: true, diagnostics: [] }),
      "/cql/predicate": (b) => ({ where: {}, query: b.query }),
      "/work-items/query": () => ({ ids }),
    };
    vi.mocked(jsonFetch).mockImplementation((async (url: string, init?: RequestInit) => {
      const key = Object.keys(routes).find((k) => String(url).endsWith(k));
      if (!key) return [];
      return routes[key](init?.body ? JSON.parse(String(init.body)) : {});
    }) as never);
  });
  const mount = (opts: { config?: unknown; currentSprintIds?: string[]; rows?: typeof ROWS } = {}) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    const w = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const r = renderHook(
      () => useBoardQuery({ orgId: "o1", projectId: "p1", config: opts.config, currentSprintIds: opts.currentSprintIds, rows: opts.rows ?? ROWS }),
      { wrapper: w },
    );
    return { ...r, qc };
  };
  const sentQuery = (n = 0) => JSON.parse(String((calls("/cql/predicate")[n][1] as RequestInit).body)).query;
  const state = (r: { current: { scopeWhere: { state: string } } }) => r.current.scopeWhere.state;
  const whereOf = (r: { current: { scopeWhere: unknown } }) => (r.current.scopeWhere as { where: unknown }).where;
  const errorRetry = (r: { current: { scopeWhere: unknown } }) => (r.current.scopeWhere as { retry: () => void }).retry;

  it("ready with the reply's query: baseline only, user only, both", async () => {
    // Baseline only.
    let m = mount({ config: BASELINE });
    await waitFor(() => expect(state(m.result)).toBe("ready"));
    expect(whereOf(m.result)).toEqual(sentQuery(0).where);
    expect(JSON.stringify(whereOf(m.result))).toContain("HIGH");
    m.unmount();
    // User only.
    params = new URLSearchParams("cql=priority%20%3D%20LOW");
    m = mount();
    await waitFor(() => expect(state(m.result)).toBe("ready"));
    expect(JSON.stringify(whereOf(m.result))).toContain("LOW");
    expect(JSON.stringify(whereOf(m.result))).not.toContain("HIGH");
    m.unmount();
    // Both.
    m = mount({ config: BASELINE });
    await waitFor(() => expect(state(m.result)).toBe("ready"));
    expect(JSON.stringify(whereOf(m.result))).toContain("LOW");
    expect(JSON.stringify(whereOf(m.result))).toContain("HIGH");
  });

  it("ready reads the REPLY's query, not what was sent", async () => {
    const resolved = { op: "cmp", field: { kind: "sys", id: "sprint" }, cmp: "eq", value: { t: "ref", entity: "interval", id: "s0" } };
    routes["/cql/predicate"] = () => ({ where: {}, query: { v: 1, where: resolved } });
    const { result } = mount({ config: BASELINE });
    await waitFor(() => expect(state(result)).toBe("ready"));
    expect(whereOf(result)).toEqual(resolved);
  });

  it("ready null with no text and no baseline, and with text that does not parse", async () => {
    let m = mount();
    await waitFor(() => expect(m.result.current.enabled).toBe(true));
    expect(m.result.current.scopeWhere).toEqual({ state: "ready", where: null, reply: null });
    m.unmount();
    params = new URLSearchParams("cql=priority%20%3D%3D%20%28");
    m = mount();
    await waitFor(() => expect(m.result.current.enabled).toBe(true));
    expect(m.result.current.scopeWhere).toEqual({ state: "ready", where: null, reply: null });
    expect(calls("/cql/predicate")).toHaveLength(0);
  });

  it("pending while the predicate is held", async () => {
    routes["/cql/predicate"] = never;
    const { result } = mount({ config: BASELINE });
    await waitFor(() => expect(calls("/cql/predicate")).toHaveLength(1));
    expect(state(result)).toBe("pending");
  });

  it("pending while /query-language is held, and while /cql/schema is held", async () => {
    routes["/query-language"] = never;
    let m = mount({ config: BASELINE });
    await waitFor(() => expect(calls("/query-language")).toHaveLength(1));
    expect(state(m.result)).toBe("pending");
    m.unmount();
    routes["/query-language"] = () => ({ enabled: true, canManage: false });
    routes["/cql/schema"] = never;
    m = mount({ config: BASELINE });
    await waitFor(() => expect(calls("/cql/schema")).toHaveLength(1));
    expect(state(m.result)).toBe("pending");
  });

  it("pending while the ids for undecided rows are held, then ready once they answer", async () => {
    params = new URLSearchParams("cql=watcher%20%3D%20me");
    routes["/cql/predicate"] = (b) => ({ where: { watchers: { some: { userId: "me" } } }, query: b.query });
    let answer!: (v: unknown) => void;
    routes["/work-items/query"] = () => new Promise((r) => (answer = r));
    const { result } = mount();
    await waitFor(() => expect(calls("/work-items/query")).toHaveLength(1));
    expect(state(result)).toBe("pending");
    await act(async () => answer({ ids: ["a"] }));
    await waitFor(() => expect(state(result)).toBe("ready"));
    expect(result.current.keep(ROWS[0])).toBe(true);
  });

  it("refused after a predicate 400, a baseline problem, and a reply with no query", async () => {
    routes["/cql/predicate"] = () => Promise.reject(new FetchError(400, { error: "bad" }, "bad"));
    let m = mount({ config: BASELINE });
    await waitFor(() => expect(state(m.result)).toBe("refused"));
    m.unmount();
    m = mount({ config: { query: { v: 1, where: { op: "bogus" } } } });
    await waitFor(() => expect(m.result.current.enabled).toBe(true));
    expect(state(m.result)).toBe("refused");
    m.unmount();
    routes["/cql/predicate"] = () => ({ where: {} });
    m = mount({ config: BASELINE });
    await waitFor(() => expect(state(m.result)).toBe("refused"));
  });

  it.each([
    ["500", () => new FetchError(500, null, "Server error")],
    ["429", () => new FetchError(429, null, "Too many requests")],
    ["network", () => new TypeError("Failed to fetch")],
  ])("error after a predicate %s on first answer; retry asks again", async (_n, err) => {
    routes["/cql/predicate"] = () => Promise.reject(err());
    const { result } = mount({ config: BASELINE });
    await waitFor(() => expect(state(result)).toBe("error"));
    expect((result.current.scopeWhere as { error: unknown }).error).toBeInstanceOf(Error);
    routes["/cql/predicate"] = (b) => ({ where: {}, query: b.query });
    act(() => errorRetry(result)());
    await waitFor(() => expect(state(result)).toBe("ready"));
    expect(calls("/cql/predicate")).toHaveLength(2);
  });

  it("a predicate 404: retry reads the switch again, then ready null once it is off", async () => {
    routes["/cql/predicate"] = () => Promise.reject(new FetchError(404, null, "Not found"));
    const { result } = mount({ config: BASELINE });
    await waitFor(() => expect(state(result)).toBe("error"));
    expect(calls("/query-language")).toHaveLength(1);
    routes["/query-language"] = () => ({ enabled: false, canManage: false });
    act(() => errorRetry(result)());
    await waitFor(() => expect(result.current.scopeWhere).toEqual({ state: "ready", where: null, reply: null }));
    expect(calls("/query-language")).toHaveLength(2);
    expect(result.current.enabled).toBe(false);
  });

  it("after a predicate 400, the switch read again as off: ready null, not refused", async () => {
    routes["/cql/predicate"] = () => Promise.reject(new FetchError(400, null, "bad"));
    const { result, qc } = mount({ config: BASELINE });
    await waitFor(() => expect(state(result)).toBe("refused"));
    routes["/query-language"] = () => ({ enabled: false, canManage: false });
    await act(() => qc.invalidateQueries({ queryKey: ["org", "acme", "query-language"] }));
    await waitFor(() => expect(result.current.scopeWhere).toEqual({ state: "ready", where: null, reply: null }));
  });

  it.each([
    ["/query-language", "a baseline", { config: BASELINE }, ""],
    ["/cql/schema", "a baseline", { config: BASELINE }, ""],
    ["/query-language", "?cql= only", {}, "cql=priority%20%3D%20HIGH"],
  ])("error after a %s 500 with %s; ready after retry succeeds", async (route, _what, opts, qs) => {
    params = new URLSearchParams(qs);
    const good = routes[route];
    routes[route] = () => Promise.reject(new FetchError(500, null, "Server error"));
    const { result } = mount(opts);
    await waitFor(() => expect(state(result)).toBe("error"));
    expect(calls("/cql/predicate")).toHaveLength(0);
    routes[route] = good;
    act(() => errorRetry(result)());
    await waitFor(() => expect(state(result)).toBe("ready"));
    expect(JSON.stringify(whereOf(result))).toContain("HIGH");
  });

  it.each(["/query-language", "/cql/schema"])("a %s 500 with no baseline and no text: ready null (nothing to apply)", async (route) => {
    routes[route] = () => Promise.reject(new FetchError(500, null, "Server error"));
    const { result } = mount();
    await waitFor(() => expect(calls(route)).toHaveLength(1));
    await waitFor(() => expect(result.current.scopeWhere).toEqual({ state: "ready", where: null, reply: null }));
  });

  it("kept reply: a failed refetch of the same query keeps the reply", async () => {
    const { result, qc } = mount({ config: BASELINE });
    await waitFor(() => expect(state(result)).toBe("ready"));
    const first = whereOf(result);
    routes["/cql/predicate"] = () => Promise.reject(new FetchError(500, null, "Server error"));
    await act(() => qc.invalidateQueries({ queryKey: ["org", "acme", "board-predicate"] }));
    await waitFor(() => expect(calls("/cql/predicate")).toHaveLength(2));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(state(result)).toBe("ready");
    expect(whereOf(result)).toBe(first);
  });

  it("currentSprintIds: the predicate is sent refs, not the function", async () => {
    params = new URLSearchParams("cql=sprint%20IN%20currentSprint()");
    const { result } = mount({ currentSprintIds: ["s1", "s2"] });
    await waitFor(() => expect(state(result)).toBe("ready"));
    const sent = JSON.stringify(sentQuery(0));
    expect(sent).not.toContain('"t":"fn"');
    expect(sent).toContain('"id":"s1"');
    expect(sent).toContain('"id":"s2"');
    // Control: without the option the function is sent as is.
    const other = mount();
    await waitFor(() => expect(calls("/cql/predicate")).toHaveLength(2));
    expect(JSON.stringify(sentQuery(1))).toContain('"t":"fn"');
    other.unmount();
  });

  it("currentSprintIds: a query without the function sends the same body and key as no option", async () => {
    params = new URLSearchParams("cql=priority%20%3D%20HIGH");
    const a = mount({ currentSprintIds: ["s1"] });
    await waitFor(() => expect(state(a.result)).toBe("ready"));
    const keyA = a.qc.getQueryCache().findAll({ queryKey: ["org", "acme", "board-predicate"] }).map((q) => q.queryKey);
    const b = mount();
    await waitFor(() => expect(state(b.result)).toBe("ready"));
    const keyB = b.qc.getQueryCache().findAll({ queryKey: ["org", "acme", "board-predicate"] }).map((q) => q.queryKey);
    expect(calls("/cql/predicate")).toHaveLength(2);
    expect((calls("/cql/predicate")[0][1] as RequestInit).body).toBe((calls("/cql/predicate")[1][1] as RequestInit).body);
    expect(keyA).toEqual(keyB);
  });

  it("validate held, or valid: false, does not change scopeWhere", async () => {
    params = new URLSearchParams("cql=priority%20%3D%20HIGH");
    routes["/cql/validate"] = never;
    let m = mount();
    await waitFor(() => expect(state(m.result)).toBe("ready"));
    expect(calls("/cql/validate")).toHaveLength(1);
    expect(JSON.stringify(whereOf(m.result))).toContain("HIGH");
    m.unmount();
    routes["/cql/validate"] = () => ({ valid: false, diagnostics: [{ code: "CQL_UNKNOWN", severity: "error", message: "x", from: 0, to: 1, line: 1, column: 1 }] });
    m = mount();
    await waitFor(() => expect(state(m.result)).toBe("ready"));
    await waitFor(() => expect(m.result.current.diagnostics).toHaveLength(1));
    expect(state(m.result)).toBe("ready");
    expect(JSON.stringify(whereOf(m.result))).toContain("HIGH");
  });
});
