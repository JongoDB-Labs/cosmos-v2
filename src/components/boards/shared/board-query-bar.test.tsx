// @vitest-environment jsdom
//
// USMCPO-109 B2: on a Team layout board whose scope is one sprint and nothing
// else, the query bar says "Showing <sprint>" with a Query button that shows
// the raw query in place. Every other scope, and every classic board, keeps
// today's "This board shows <query>" line. Through the real useBoardQuery, so
// the hook's `scopeLabel` and the bar are tested together.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/acme/projects/ENG/boards/b1",
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function Editor(p: { value: string; onChange: (v: string) => void }) {
      return <textarea aria-label="Query" value={p.value} onChange={(e) => p.onChange(e.target.value)} />;
    },
}));
vi.mock("@/lib/query/json-fetcher", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn() };
});

import { BoardQueryBar } from "./board-query-bar";
import { useBoardQuery, type BoardInterval } from "./use-board-query";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";

const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };

function Harness(p: { config?: unknown; sprint?: BoardInterval | null; scopePending?: boolean; teamLayout?: boolean }) {
  const q = useBoardQuery({ orgId: "o1", projectId: "p1", config: p.config, sprint: p.sprint, scopePending: p.scopePending, rows: [], teamLayout: p.teamLayout });
  return (
    <>
      <span data-testid="label">{String(q.scopeLabel)}</span>
      <BoardQueryBar orgId="o1" q={q} />
    </>
  );
}

function show(p: Parameters<typeof Harness>[0]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Harness {...p} />
    </QueryClientProvider>,
  );
}
/** The bar renders once the schema has arrived. */
const ready = () => waitFor(() => expect(screen.getByRole("button", { name: /Add filter|filter/i })).toBeTruthy());
const SPRINT = (over: Partial<BoardInterval> = {}): BoardInterval => ({ id: "s1", name: "Sprint1", kind: "SPRINT", number: 7, ...over });

beforeEach(() => {
  vi.mocked(jsonFetch).mockReset();
  vi.mocked(jsonFetch).mockImplementation((async (url: string) => {
    if (url.endsWith("/query-language")) return { enabled: true, canManage: false };
    if (url.endsWith("/cql/schema")) return SCHEMA;
    if (url.endsWith("/cql/validate")) return { valid: true, diagnostics: [] };
    if (url.endsWith("/cql/predicate")) return { where: {} };
    return [];
  }) as never);
});
afterEach(cleanup);

describe("Team layout, sprint-only scope: 'Showing <sprint>'", () => {
  it("a bare-printed name; the Query button shows the raw query in place and hides it again", async () => {
    show({ sprint: SPRINT(), teamLayout: true });
    await ready();
    expect(screen.getByText("Showing", { exact: false }).textContent).toBe("Showing Sprint1");
    expect(screen.queryByText(/This board shows/)).toBeNull();
    const btn = screen.getByRole("button", { name: "Show this board's query" });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("sprint = Sprint1")).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByText("sprint = Sprint1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide this board's query" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Hide this board's query" }));
    expect(screen.queryByText("sprint = Sprint1")).toBeNull();
  });

  it("a name the query has to quote reads plainly", async () => {
    show({ sprint: SPRINT({ name: "Demo Sprint 1" }), teamLayout: true });
    await ready();
    expect(screen.getByText("Showing", { exact: false }).textContent).toBe("Showing Demo Sprint 1");
    fireEvent.click(screen.getByRole("button", { name: "Show this board's query" }));
    expect(screen.getByText('sprint = "Demo Sprint 1"')).toBeTruthy();
  });

  it("no name: 'Sprint <number>'; neither: today's line", async () => {
    show({ sprint: SPRINT({ name: undefined }), teamLayout: true });
    await ready();
    expect(screen.getByTestId("label").textContent).toBe("Sprint 7");
    cleanup();
    show({ sprint: SPRINT({ name: undefined, number: undefined }), teamLayout: true });
    await ready();
    expect(screen.getByTestId("label").textContent).toBe("null");
    expect(screen.getByText(/This board shows/)).toBeTruthy();
  });

  it("an empty or blank name falls back to the number, including sprint 0", async () => {
    for (const [name, number, want] of [["", 7, "Sprint 7"], ["   ", 7, "Sprint 7"], [undefined, 0, "Sprint 0"]] as const) {
      show({ sprint: SPRINT({ name, number }), teamLayout: true });
      await ready();
      expect(screen.getByTestId("label").textContent).toBe(want);
      cleanup();
    }
  });

  it("a saved filter that only listed projects counts as empty (the board pins its project)", async () => {
    show({ config: { savedFilter: { projectIds: ["p1", "p2"] } }, sprint: SPRINT(), teamLayout: true });
    await ready();
    expect(screen.getByTestId("label").textContent).toBe("Sprint1");
  });
});

describe("Team layout, anything else: today's 'This board shows' line", () => {
  const cases: [string, Parameters<typeof Harness>[0]][] = [
    ["a stored query", { config: { query: { v: 1, where: { op: "cmp", field: { kind: "sys", id: "priority" }, cmp: "eq", value: { t: "enum", v: "HIGH" } } } }, sprint: SPRINT() }],
    ["an order-only stored query", { config: { query: { v: 1, where: null, orderBy: [{ field: { kind: "sys", id: "priority" }, dir: "desc" }] } }, sprint: SPRINT() }],
    ["a saved filter with another field", { config: { savedFilter: { priorities: ["HIGH"], projectIds: ["p1"] } }, sprint: SPRINT() }],
    ["a Program Increment", { sprint: SPRINT({ kind: "PROGRAM_INCREMENT", name: "PI 3" }) }],
    ["an interval of unknown kind", { sprint: SPRINT({ kind: undefined }) }],
    ["a phase", { sprint: SPRINT({ kind: "PHASE" }) }],
  ];
  it.each(cases)("%s", async (_, p) => {
    show({ ...p, teamLayout: true });
    await ready();
    expect(screen.getByTestId("label").textContent).toBe("null");
    expect(screen.getByText(/This board shows/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show this board's query" })).toBeNull();
  });
});

describe("unchanged", () => {
  it("pending scope: no scope line and no Query button", async () => {
    show({ sprint: SPRINT(), scopePending: true, teamLayout: true });
    await ready();
    expect(screen.getByTestId("label").textContent).toBe("null");
    expect(screen.queryByText(/Showing|This board shows/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show this board's query" })).toBeNull();
  });

  it("an unreadable stored query: the problem line wins", async () => {
    show({ config: { query: { v: 1, where: { op: "bogus" } } }, sprint: SPRINT(), teamLayout: true });
    await ready();
    expect(screen.getByRole("alert").textContent).toMatch(/This board shows nothing/);
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  it("the Query toggle starts closed again after the line changes mode", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (config: unknown) => (
      <QueryClientProvider client={qc}>
        <Harness config={config} sprint={SPRINT()} teamLayout />
      </QueryClientProvider>
    );
    const { rerender } = render(view({}));
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Show this board's query" }));
    expect(screen.getByText("sprint = Sprint1")).toBeTruthy();
    rerender(view({ savedFilter: { priorities: ["HIGH"] } }));
    await waitFor(() => expect(screen.getByText(/This board shows/)).toBeTruthy());
    rerender(view({}));
    await waitFor(() => expect(screen.getByRole("button", { name: "Show this board's query" }).getAttribute("aria-expanded")).toBe("false"));
    expect(screen.queryByText("sprint = Sprint1")).toBeNull();
  });

  it("classic (teamLayout false or not passed) + sprint scope: today's line, scopeLabel null", async () => {
    for (const teamLayout of [false, undefined]) {
      show({ sprint: SPRINT(), teamLayout });
      await ready();
      expect(screen.getByTestId("label").textContent).toBe("null");
      expect(screen.getByText(/This board shows/).textContent).toContain("sprint = Sprint1");
      expect(screen.queryByRole("button", { name: "Show this board's query" })).toBeNull();
      cleanup();
    }
  });
});
