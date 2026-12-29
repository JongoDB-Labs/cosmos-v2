// @vitest-environment jsdom
//
// USMCPO-116 — the Sprint board's Manage sheet changed something: the Kanban
// re-reads its items and the sprint list together, silently, ignoring the
// 30 s cache, when `refreshSignal` changes. And the sprint list it shows is
// the shared cache entry, so any read of that key updates the board.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";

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

const nav = vi.hoisted(() => ({ params: "" }));
vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.params),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
// The real builder loads CodeMirror (which jsdom cannot run) for a query that
// needs the advanced editor. Keep its `trailing` slot: the scope line is there.
vi.mock("@/components/work-items/cql/query-builder", () => ({
  QueryBuilder: (props: { trailing?: import("react").ReactNode }) => <div>{props.trailing}</div>,
}));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  const toast = Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts);
  return { ...(real as object), toast };
});

import { KanbanBoard } from "./kanban-board";
import { REFRESH_FAILED_MESSAGE, resetRefreshFailedNoticeForTests } from "@/hooks/use-refresh-failed-notice";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const sprint = (id: string, name: string, number: number, status: string) => ({
  id, orgId: "o1", projectId: "p1", intervalKind: "SPRINT", number, name, goal: "", status,
  startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", parentId: null, report: null,
});
const item = (id: string, title: string, intervalId: string | null) => ({
  id, orgId: "o1", projectId: "p1", workItemTypeId: "t1", title, description: "", columnKey: "todo",
  priority: "MEDIUM", assigneeId: null, assignees: [], parentId: null, intervalId, ticketNumber: 1, tags: [],
  customFields: {}, archivedAt: null, startDate: null, dueDate: null, completedAt: null, storyPoints: null,
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
  workItemType: { id: "t1", key: "task", name: "Task", icon: null, color: null },
});
const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };
const KEY = ["org", "acme", "intervals", "p1"];

type Route = () => Promise<Response> | Response;
const ok = (body: unknown) => new Response(JSON.stringify({ data: body }), { status: 200 });
let server: {
  intervals: unknown[];
  items: unknown[];
  queryMode: boolean;
  intervalsRoute?: Route;
  itemsRoute?: Route;
  predicateRoute?: Route;
  /** The ids the server settles for rows the browser can't decide. */
  ids?: string[];
};

beforeEach(() => {
  nav.params = "";
  server = {
    intervals: [sprint(S1, "Sprint 1", 1, "ACTIVE"), sprint(S2, "Sprint 2", 2, "PLANNED")],
    items: [item("i1", "Unfinished card", S1)],
    queryMode: false,
  };
  toasts.warning.mockClear();
  toasts.dismiss.mockClear();
  resetRefreshFailedNoticeForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/boards/b1")) return ok({ id: "b1", name: "Sprint", type: "SCRUM", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] });
      if (u.endsWith("/work-items")) return server.itemsRoute ? server.itemsRoute() : ok(server.items);
      if (u.endsWith("/intervals")) return server.intervalsRoute ? server.intervalsRoute() : ok(server.intervals);
      if (u.endsWith("/query-language")) return ok({ enabled: server.queryMode, canManage: false });
      if (u.endsWith("/cql/schema")) return server.queryMode ? ok(SCHEMA) : new Response("{}", { status: 404 });
      if (u.endsWith("/cql/validate")) return ok({ valid: true, diagnostics: [] });
      if (u.endsWith("/cql/predicate")) return server.predicateRoute ? server.predicateRoute() : ok({ where: {} });
      if (u.endsWith("/work-items/query")) return ok({ ids: server.ids ?? [] });
      return ok([]);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const hits = (suffix: string) => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith(suffix)).length;
/** The filter bar's interval choice (behind "More filters" until opened). */
function intervalTrigger() {
  const more = screen.queryByRole("button", { name: /More filters/ });
  if (more) act(() => more.click());
  return screen.getByLabelText("Filter by interval");
}

function renderKanban(signal = 0) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  const ui = (s: number) => (
    <QueryClientProvider client={qc}>
      <KanbanBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" initialIntervalId={S1} refreshSignal={s} />
    </QueryClientProvider>
  );
  const r = render(ui(signal));
  return { ...r, qc, signal: (s: number) => r.rerender(ui(s)) };
}

async function loaded() {
  await screen.findByText("Unfinished card", {}, { timeout: 3000 });
  await waitFor(() => expect(hits("/intervals")).toBeGreaterThan(0));
}

/** What the server says after Manage completed Sprint 1 (renamed, card moved). */
function afterWrite() {
  server.intervals = [sprint(S1, "Sprint One", 1, "COMPLETED"), sprint(S2, "Sprint 2", 2, "PLANNED")];
  server.items = [item("i1", "Unfinished card", S2)];
}

describe("KanbanBoard refreshSignal (USMCPO-116)", () => {
  it("a new signal re-reads items and the sprint list inside the 30 s cache window", async () => {
    const b = renderKanban();
    await loaded();
    await waitFor(() => expect(intervalTrigger().textContent).toContain("Sprint 1"));
    const items0 = hits("/work-items");
    const intervals0 = hits("/intervals");
    afterWrite();
    b.signal(1);
    await waitFor(() => expect(hits("/work-items")).toBe(items0 + 1));
    expect(hits("/intervals")).toBe(intervals0 + 1);
    await waitFor(() => expect(screen.queryByText("Unfinished card")).toBeNull());
    await waitFor(() => expect(intervalTrigger().textContent).toContain("Sprint One"));
  });

  it("a write to the shared intervals cache entry changes the filter bar", async () => {
    const b = renderKanban();
    await loaded();
    await waitFor(() => expect(intervalTrigger().textContent).toContain("Sprint 1"));
    act(() => {
      b.qc.setQueryData(KEY, [sprint(S1, "Renamed elsewhere", 1, "ACTIVE")]);
    });
    await waitFor(() => expect(intervalTrigger().textContent).toContain("Renamed elsewhere"));
  });

  it("query mode: renaming the scoped sprint changes the scope line", async () => {
    server.queryMode = true;
    const b = renderKanban();
    expect(await screen.findByText('sprint = "Sprint 1"', {}, { timeout: 3000 })).toBeTruthy();
    server.intervals = [sprint(S1, "Sprint One", 1, "ACTIVE"), sprint(S2, "Sprint 2", 2, "PLANNED")];
    b.signal(1);
    expect(await screen.findByText('sprint = "Sprint One"', {}, { timeout: 3000 })).toBeTruthy();
  });

  it("ordering: an older sprint-list read still in flight cannot overwrite the newer one", async () => {
    const b = renderKanban();
    await loaded();
    await waitFor(() => expect(intervalTrigger().textContent).toContain("Sprint 1"));
    // A read that started before the write, holding the OLD list.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const oldList = [sprint(S1, "Sprint 1", 1, "ACTIVE"), sprint(S2, "Sprint 2", 2, "PLANNED")];
    void b.qc
      .fetchQuery({ queryKey: KEY, queryFn: () => held.then(() => oldList), staleTime: 0 })
      .catch(() => null);
    afterWrite();
    b.signal(1);
    await waitFor(() => expect(intervalTrigger().textContent).toContain("Sprint One"));
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(intervalTrigger().textContent).toContain("Sprint One");
    expect(b.qc.getQueryData<{ name: string }[]>(KEY)?.[0].name).toBe("Sprint One");
  });

  it("query mode: a signal asks for the board's predicate again (a sprint function may now mean another sprint)", async () => {
    server.queryMode = true;
    nav.params = "cql=sprint%20IN%20currentSprint()&mode=basic";
    const b = renderKanban();
    await waitFor(() => expect(hits("/cql/predicate")).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    const before = hits("/cql/predicate");
    b.signal(1);
    await waitFor(() => expect(hits("/cql/predicate")).toBeGreaterThan(before));
  });

  it("no flash: while the re-read is pending, the old cards stay and no skeleton shows", async () => {
    const b = renderKanban();
    await loaded();
    const skeletons0 = b.container.querySelectorAll('[data-slot="skeleton"]').length;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    server.itemsRoute = async () => {
      await held;
      return ok([item("i1", "Unfinished card", S2)]);
    };
    const items0 = hits("/work-items");
    b.signal(1);
    await waitFor(() => expect(hits("/work-items")).toBe(items0 + 1));
    expect(screen.getByText("Unfinished card")).toBeTruthy();
    expect(b.container.querySelectorAll('[data-slot="skeleton"]').length).toBe(skeletons0);
    release();
    await waitFor(() => expect(screen.queryByText("Unfinished card")).toBeNull());
  });

  it("a failed re-read keeps the old cards and shows the toast; the next good signal clears it", async () => {
    const b = renderKanban();
    await loaded();
    server.itemsRoute = () => new Response(JSON.stringify({ error: "boom" }), { status: 500 });
    b.signal(1);
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith(REFRESH_FAILED_MESSAGE, expect.anything()));
    expect(screen.getByText("Unfinished card")).toBeTruthy();
    server.itemsRoute = undefined;
    afterWrite();
    b.signal(2);
    await waitFor(() => expect(toasts.dismiss).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Unfinished card")).toBeNull());
  });
});

describe("KanbanBoard refreshSignal — query mode caches (USMCPO-116 review follow-ups)", () => {
  it("a signal asks the server again which undecided cards match (board-ids), even with the same rows", async () => {
    server.queryMode = true;
    nav.params = "cql=watcher%20%3D%20me&mode=basic";
    // The browser cannot decide a watcher clause: the server settles it by id.
    server.predicateRoute = () => ok({ where: { watchers: { some: { userId: "me" } } } });
    server.ids = [];
    const b = renderKanban();
    await waitFor(() => expect(hits("/work-items/query")).toBe(1), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Unfinished card")).toBeNull();
    // Manage changed something that makes the card match; its row is the same.
    server.ids = ["i1"];
    b.signal(1);
    expect(await screen.findByText("Unfinished card", {}, { timeout: 3000 })).toBeTruthy();
    expect(hits("/work-items/query")).toBe(2);
  });

  it("a signal while the first predicate read is still pending sends a new one, not a join of the old", async () => {
    server.queryMode = true;
    nav.params = "cql=sprint%20IN%20currentSprint()&mode=basic";
    // First answer (asked before the write): the card's sprint is not current.
    // Second answer (after the write): it is.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let asked = 0;
    server.predicateRoute = async () => {
      asked += 1;
      if (asked === 1) {
        await held;
        return ok({ where: { priority: { in: ["HIGH"] } } });
      }
      return ok({ where: {} });
    };
    const b = renderKanban();
    await waitFor(() => expect(asked).toBe(1), { timeout: 3000 });
    b.signal(1);
    await waitFor(() => expect(asked).toBe(2), { timeout: 3000 });
    release();
    expect(await screen.findByText("Unfinished card", {}, { timeout: 3000 })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("Unfinished card")).toBeTruthy();
  });
});

describe("KanbanBoard refreshSignal — controls", () => {
  it("mounting with a non-zero signal sends no extra read", async () => {
    renderKanban(5);
    await loaded();
    await new Promise((r) => setTimeout(r, 100));
    expect(hits("/work-items")).toBe(1);
    expect(hits("/intervals")).toBe(1);
  });

  it("the cache subscriber never fetches on its own: invalidating the key sends no read", async () => {
    const b = renderKanban();
    await loaded();
    await new Promise((r) => setTimeout(r, 50));
    const before = hits("/intervals");
    await act(() => b.qc.invalidateQueries({ queryKey: KEY }));
    await new Promise((r) => setTimeout(r, 100));
    expect(hits("/intervals")).toBe(before);
  });
});
