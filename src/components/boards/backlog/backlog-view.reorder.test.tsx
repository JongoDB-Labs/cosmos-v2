// @vitest-environment jsdom
//
// USMCPO-72: a Backlog drag with rows hidden keeps those rows in their place,
// in a project without Team layout, and saves only the rows whose number
// changed. The fake server below keeps the saved numbers, so a reload shows
// what was really saved.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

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

type Row = { id: string; ticketNumber: number; sortOrder: number; intervalId: string | null } & Record<string, unknown>;

const h = vi.hoisted(() => ({
  server: [] as Row[],
  puts: [] as { id: string; sortOrder: number }[],
  reloads: 0,
  reloadFails: false,
  inFlight: 0,
  maxInFlight: 0,
  /** Held saves wait for `release`. */
  hold: false,
  waiting: [] as (() => void)[],
  refuse: new Set<string>(),
  onDragEnd: null as null | ((e: unknown) => void),
  live: null as null | (() => void),
  queryHides: null as string | null,
  notifyError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({ NewWorkItemButton: () => null }));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => ({ active: false }) }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: h.notifyError }));
vi.mock("@/hooks/use-work-item-realtime", () => ({
  useWorkItemRealtime: (_org: string, _project: string, onChange: () => void) => {
    h.live = onChange;
  },
}));
vi.mock("@/components/boards/shared/board-query-bar", () => ({
  BoardQueryBar: (p: { actions?: React.ReactNode }) => <>{p.actions}</>,
}));
vi.mock("@/components/boards/shared/use-board-query", () => ({
  useBoardQuery: () => ({
    enabled: h.queryHides !== null,
    keep: (r: { id: string }) => r.id !== h.queryHides,
  }),
}));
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

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const id = url.split("/").pop()!;
      const { sortOrder } = JSON.parse(String(init.body));
      h.puts.push({ id, sortOrder });
      h.inFlight++;
      h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
      if (h.hold) await new Promise<void>((r) => h.waiting.push(r));
      else await Promise.resolve();
      h.inFlight--;
      if (h.refuse.has(id)) throw new Error(`refused ${id}`);
      h.server = h.server.map((r) => (r.id === id ? { ...r, sortOrder } : r));
      return {};
    }
    if (url === "/api/v1/me") return { id: "me", email: "me@x.com", displayName: "Me" };
    if (url.endsWith("/boards/b1")) return { id: "b1", columns: [] };
    if (url.endsWith("/work-items")) {
      h.reloads++;
      if (h.reloadFails) throw new Error("reload failed");
      return h.server.map((r) => ({ ...r }));
    }
    if (url.endsWith("/intervals")) {
      return [{ id: "s1", name: "Sprint 1", status: "ACTIVE", startDate: "2026-01-01", endDate: "2026-01-14" }];
    }
    return [];
  }),
}));

import { BacklogView } from "./backlog-view";

const row = (n: number, sortOrder: number, extra: Record<string, unknown> = {}): Row => ({
  id: `w${n}`,
  ticketNumber: n,
  title: `Item ${n}`,
  columnKey: "todo",
  priority: "MEDIUM",
  assigneeId: null,
  teamId: null,
  intervalId: null,
  sortOrder,
  ...extra,
});

function renderBacklog(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const r = render(
    <QueryClientProvider client={qc}>
      <BacklogView orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />
    </QueryClientProvider>,
  );
  return { ...r, qc };
}

const drag = (id: string, over: string) =>
  act(() => h.onDragEnd?.({ active: { id }, over: { id: over } }));
const shown = () => screen.getAllByText(/^FSC-\d+$/).map((el) => el.textContent!.replace("FSC-", "w"));
const saved = () => Object.fromEntries(h.puts.map((p) => [p.id, p.sortOrder]));
const serverOrder = (intervalId: string | null = null) =>
  h.server
    .filter((r) => r.intervalId === intervalId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.ticketNumber - b.ticketNumber)
    .map((r) => r.id);
/** Let the first `n` held saves finish. */
const release = (n = Infinity) =>
  act(async () => {
    h.waiting.splice(0, n).forEach((r) => r());
    await new Promise((r) => setTimeout(r, 0));
  });
const settle = (ms = 30) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

beforeEach(() => {
  Object.assign(h, {
    server: [row(1, 0), row(2, 1), row(3, 2), row(4, 3)],
    puts: [],
    reloads: 0,
    reloadFails: false,
    inFlight: 0,
    maxInFlight: 0,
    hold: false,
    waiting: [],
    refuse: new Set<string>(),
    live: null,
    queryHides: null,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("BacklogView reorder: hidden rows keep their place", () => {
  it("search hides a row: it keeps its place", async () => {
    h.server = [row(1, 0), row(2, 1, { title: "Hidden" }), row(3, 2), row(4, 3)];
    renderBacklog();
    await screen.findByText("Hidden");
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "Item" } });
    await waitFor(() => expect(shown()).toEqual(["w1", "w3", "w4"]));
    drag("w4", "w1");
    await settle();
    expect(serverOrder()).toEqual(["w4", "w2", "w1", "w3"]);
    expect(shown()).toEqual(["w4", "w1", "w3"]);
  });

  it("query bar hides a row: it keeps its place, repeated numbers included", async () => {
    h.server = [row(1, 0), row(2, 1), row(3, 1), row(4, 1)];
    h.queryHides = "w2";
    renderBacklog();
    await screen.findByText("Item 1");
    expect(shown()).toEqual(["w1", "w3", "w4"]);
    drag("w4", "w1");
    await settle();
    expect(serverOrder()).toEqual(["w4", "w2", "w1", "w3"]);
  });

  it("a sprint section: the hidden row keeps its place, other sections are not saved", async () => {
    h.server = [
      row(1, 0, { intervalId: "s1" }),
      row(2, 1, { intervalId: "s1", columnKey: "done" }),
      row(3, 2, { intervalId: "s1" }),
      row(4, 0),
      row(5, 0),
    ];
    renderBacklog();
    await screen.findByText("Item 1");
    act(() => screen.getByRole("checkbox", { name: /hide done/i }).click());
    drag("w3", "w1");
    await settle();
    expect(serverOrder("s1")).toEqual(["w3", "w2", "w1"]);
    expect(saved()).toEqual({ w3: 0, w1: 2 });
  });
});

describe("BacklogView reorder: saving", () => {
  it("saves only rows whose number changed, and writes the loaded list once", async () => {
    h.server = [row(1, 0), row(2, 5), row(3, 9), row(4, 20)];
    const { qc } = renderBacklog();
    await screen.findByText("Item 1");
    const write = vi.spyOn(qc, "setQueryData");
    drag("w2", "w1");
    await settle();
    expect(saved()).toEqual({ w2: 0, w1: 5 });
    expect(h.puts).toHaveLength(2);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("sends the lowest rows first, so a save cut short leaves the section in order", async () => {
    h.server = Array.from({ length: 12 }, (_, i) => row(i + 1, i));
    h.hold = true;
    renderBacklog();
    await screen.findByText("Item 1");
    // w12 to the top: every row moves down one.
    drag("w12", "w1");
    await waitFor(() => expect(h.waiting).toHaveLength(8));
    await release(8);
    expect(h.puts.slice(0, 8).map((p) => p.sortOrder)).toEqual([11, 10, 9, 8, 7, 6, 5, 4]);
    // Cut short after those 8: the saved rows sit below the unsaved ones, so
    // the section still reads in its old order, not a mix of old and new.
    expect(serverOrder()).toEqual(["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9", "w10", "w11", "w12"]);
    h.hold = false;
    await release();
    await settle();
  });

  it("never more than 8 saves in flight", async () => {
    h.server = Array.from({ length: 20 }, (_, i) => row(i + 1, i));
    renderBacklog();
    await screen.findByText("Item 1");
    drag("w20", "w1");
    await settle();
    expect(h.puts).toHaveLength(20);
    expect(h.maxInFlight).toBe(8);
    expect(serverOrder().slice(0, 3)).toEqual(["w20", "w1", "w2"]);
  });

  it("a reload during a save does not change the order on screen, and a second drag then saves the right order", async () => {
    h.server = Array.from({ length: 10 }, (_, i) => row(i + 1, i));
    h.hold = true;
    const { qc } = renderBacklog();
    await screen.findByText("Item 1");
    drag("w10", "w1");
    const want = ["w10", "w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9"];
    await waitFor(() => expect(h.waiting).toHaveLength(8));
    // Three of the eight are saved, then someone else's change reloads the list.
    await release(3);
    await act(() => qc.invalidateQueries());
    expect(shown()).toEqual(want);
    // w9 above w10, worked out from the order on screen.
    drag("w9", "w10");
    h.hold = false;
    await release();
    await settle();
    expect(shown()).toEqual(["w9", ...want.slice(0, 9)]);
    expect(serverOrder()).toEqual(["w9", ...want.slice(0, 9)]);
  });

  it("a second drag waits for the first save, and stays on screen when the first one ends", async () => {
    h.server = [row(1, 0), row(2, 1), row(3, 0, { intervalId: "s1" }), row(4, 1, { intervalId: "s1" })];
    h.hold = true;
    renderBacklog();
    await screen.findByText("Item 1");
    drag("w2", "w1");
    await waitFor(() => expect(h.waiting).toHaveLength(2));
    drag("w4", "w3");
    await settle();
    expect(h.puts.map((p) => p.id).sort()).toEqual(["w1", "w2"]);
    // Both drags on screen while the first is still saving.
    expect(shown()).toEqual(["w2", "w1", "w4", "w3"]);
    await release();
    await waitFor(() => expect(h.waiting).toHaveLength(2));
    expect(h.puts.slice(2).map((p) => p.id).sort()).toEqual(["w3", "w4"]);
    expect(shown()).toEqual(["w2", "w1", "w4", "w3"]);
    await release();
    await settle();
    expect(shown()).toEqual(["w2", "w1", "w4", "w3"]);
    expect(serverOrder("s1")).toEqual(["w4", "w3"]);
  });

  it("one refused row: all other rows are still sent, one error shows, the list reloads", async () => {
    h.server = Array.from({ length: 12 }, (_, i) => row(i + 1, i));
    h.refuse = new Set(["w1", "w2"]);
    renderBacklog();
    await screen.findByText("Item 1");
    const before = h.reloads;
    drag("w12", "w1");
    await settle();
    expect(h.puts).toHaveLength(12);
    expect(h.notifyError).toHaveBeenCalledTimes(1);
    expect(h.notifyError).toHaveBeenCalledWith(expect.any(Error), "Couldn't save the new order.");
    expect(h.reloads).toBe(before + 1);
    // The list now shows what was really saved.
    expect(shown()).toEqual(serverOrder());
  });

  it("the reload after a partly refused save fails: the list still shows what was saved", async () => {
    h.refuse = new Set(["w1"]);
    renderBacklog();
    await screen.findByText("Item 1");
    h.reloadFails = true;
    drag("w4", "w1");
    await settle();
    // w1 keeps 0, w4 is saved as 0: the lower ticket number comes first.
    expect(serverOrder()).toEqual(["w1", "w4", "w2", "w3"]);
    expect(shown()).toEqual(["w1", "w4", "w2", "w3"]);
  });

  it("first save partly refused with a second drag waiting: the second sends the missed rows", async () => {
    h.hold = true;
    h.refuse = new Set(["w1"]);
    renderBacklog();
    await screen.findByText("Item 1");
    drag("w2", "w1");
    await waitFor(() => expect(h.waiting).toHaveLength(2));
    drag("w4", "w3");
    await release();
    await waitFor(() => expect(h.puts.length).toBeGreaterThan(2));
    expect(h.puts.slice(2).map((p) => p.id).sort()).toEqual(["w1", "w3", "w4"]);
    h.refuse = new Set();
    await release();
    await settle();
    expect(serverOrder()).toEqual(["w2", "w1", "w4", "w3"]);
    expect(shown()).toEqual(["w2", "w1", "w4", "w3"]);
  });
});

describe("BacklogView reorder: leaving and coming back", () => {
  // The app's own cache setting: a list loaded in the last 30 s is not reloaded on return.
  const appClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });

  it("coming back mid-save shows the new order", async () => {
    h.hold = true;
    const first = renderBacklog(appClient());
    await screen.findByText("Item 1");
    drag("w4", "w1");
    await waitFor(() => expect(h.waiting).toHaveLength(4));
    first.unmount();
    renderBacklog(first.qc);
    await screen.findByText("Item 1");
    expect(shown()).toEqual(["w4", "w1", "w2", "w3"]);
    h.hold = false;
    await release();
    await settle(100);
    expect(shown()).toEqual(["w4", "w1", "w2", "w3"]);
    expect(serverOrder()).toEqual(["w4", "w1", "w2", "w3"]);
  });

  it("coming back mid-save, a second drag keeps the first one", async () => {
    h.hold = true;
    const first = renderBacklog(appClient());
    await screen.findByText("Item 1");
    drag("w4", "w1");
    await waitFor(() => expect(h.waiting).toHaveLength(4));
    first.unmount();
    renderBacklog(first.qc);
    await screen.findByText("Item 1");
    drag("w3", "w1");
    h.hold = false;
    await release();
    await settle(100);
    await release();
    await settle(100);
    expect(serverOrder()).toEqual(["w4", "w3", "w1", "w2"]);
    expect(shown()).toEqual(["w4", "w3", "w1", "w2"]);
  });
});

describe("BacklogView live updates", () => {
  it("20 live updates in a burst reload the list once", async () => {
    renderBacklog();
    await screen.findByText("Item 1");
    const before = h.reloads;
    vi.useFakeTimers();
    for (let i = 0; i < 20; i++) {
      act(() => h.live?.());
      await act(() => vi.advanceTimersByTimeAsync(50));
    }
    expect(h.reloads).toBe(before);
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(h.reloads).toBe(before + 1);
  });

  it("leaving with a reload waiting marks the list stale", async () => {
    const { qc, unmount } = renderBacklog();
    await screen.findByText("Item 1");
    const before = h.reloads;
    const key = ["org", "acme", "work-items", "p1"];
    act(() => h.live?.());
    expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
    unmount();
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    await new Promise((r) => setTimeout(r, 450));
    expect(h.reloads).toBe(before);
  });

  it("leaving with nothing waiting leaves the list fresh", async () => {
    const { qc, unmount } = renderBacklog();
    await screen.findByText("Item 1");
    unmount();
    expect(qc.getQueryState(["org", "acme", "work-items", "p1"])?.isInvalidated).toBe(false);
  });
});
