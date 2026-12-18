// @vitest-environment jsdom
/**
 * A board filter the server settles (`blocked`, `linkedTo`) is asked again
 * when a link changes (USMCPO-78). Runs the real `useBoardQuery` beside the
 * component, so a change of that hook's cache key fails here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";

const url = vi.hoisted(() => ({ cql: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(url.cql ? { cql: url.cql } : {}),
  usePathname: () => "/acme/projects/ENG/boards/b1",
}));
vi.mock("@/lib/query/json-fetcher", async (actual) => ({ ...(await actual<object>()), jsonFetch: vi.fn() }));

const live = vi.hoisted(() => ({
  handlers: {} as Record<string, (data: unknown) => void>,
  resync: undefined as (() => void) | undefined,
}));
vi.mock("@/hooks/use-realtime-events", () => ({
  useRealtimeEvents: (_org: string, handlers: typeof live.handlers, opts?: { onResync?: () => void }) => {
    live.handlers = handlers;
    live.resync = opts?.onResync;
  },
}));

import { useBoardQuery } from "./use-board-query";
import { BoardIdsLiveRefresh } from "./board-ids-live-refresh";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { FIELDS } from "@/lib/query/fields";

const ROWS = ["a", "b"].map((id) => ({ id, projectId: "p1", priority: "HIGH", updatedAt: "2026-01-01T00:00:00Z" }));
/** The ids the server answers now, the answers held back, and the requests so far. */
let serverIds: string[] = [];
let holds: Promise<void>[] = [];
let requests = 0;
let qc: QueryClient;

function Board() {
  const query = useBoardQuery({ orgId: "o1", projectId: "p1", rows: ROWS });
  return (
    <p data-testid="cards" data-pending={query.pending}>
      {ROWS.filter(query.keep).map((r) => r.id).join(",")}
    </p>
  );
}
const open = () =>
  render(
    <QueryClientProvider client={qc}>
      <BoardIdsLiveRefresh orgId="o1" projectId="p1" />
      <Board />
    </QueryClientProvider>,
  );
const cards = () => screen.getByTestId("cards").textContent;
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const emit = (type: string, projectId = "p1") => act(() => live.handlers[type]?.({ projectId }));
/** Longer than the component's wait, so a request that was going to start has started. */
const settle = () => sleep(650);
const hold = () => {
  let release!: () => void;
  holds.push(new Promise((r) => (release = r)));
  return () => act(() => release());
};

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  url.cql = "blocked = true";
  live.handlers = {};
  live.resync = undefined;
  serverIds = ["a"];
  holds = [];
  requests = 0;
  vi.mocked(jsonFetch).mockImplementation((async (path: string) => {
    if (path.endsWith("/query-language")) return { enabled: true };
    if (path.endsWith("/cql/schema")) return { version: 1, fields: FIELDS, customFields: [], functions: [] };
    if (path.endsWith("/cql/validate")) return { valid: true, diagnostics: [] };
    if (path.endsWith("/cql/predicate")) {
      return { where: url.cql.startsWith("priority") ? { priority: "HIGH" } : { incomingLinks: { some: { type: "BLOCKS" } } } };
    }
    if (path.endsWith("/work-items/query")) {
      requests += 1;
      const answer = { ids: [...serverIds] };
      await holds.shift();
      return answer;
    }
    return [];
  }) as never);
});
afterEach(() => {
  notifyManager.setScheduler((cb) => setTimeout(cb, 0));
  cleanup();
  qc.clear();
});

describe("BoardIdsLiveRefresh", () => {
  it.each(["work-item-link.created", "work-item-link.deleted", "work-item.deleted"])(
    "%s: the board asks once more and shows the new answer",
    async (type) => {
      open();
      await waitFor(() => expect(cards()).toBe("a"));
      expect(requests).toBe(1);
      serverIds = ["b"];
      emit(type);
      await waitFor(() => expect(cards()).toBe("b"), { timeout: 2000 });
      await settle();
      expect(requests).toBe(2);
    },
  );

  it("ignores another project's event", async () => {
    open();
    await waitFor(() => expect(cards()).toBe("a"));
    emit("work-item-link.created", "p2");
    await settle();
    expect(requests).toBe(1);
    emit("work-item-link.created");
    await settle();
    expect(requests).toBe(2);
  });

  it("asks once for a burst of 50 events", async () => {
    open();
    await waitFor(() => expect(cards()).toBe("a"));
    for (let i = 0; i < 50; i++) emit("work-item-link.created");
    await settle();
    expect(requests).toBe(2);
  });

  it("asks again after the stream reconnects", async () => {
    open();
    await waitFor(() => expect(cards()).toBe("a"));
    act(() => live.resync?.());
    await settle();
    expect(requests).toBe(2);
  });

  it("an event during the first load: one more request, after that load ends", async () => {
    const release = hold();
    open();
    await waitFor(() => expect(requests).toBe(1));
    serverIds = ["b"];
    emit("work-item-link.created");
    await settle();
    expect(requests).toBe(1);
    release();
    await waitFor(() => expect(cards()).toBe("b"));
    await settle();
    expect(requests).toBe(2);
  });

  it("an event during a refresh: waits for it, then one more request", async () => {
    open();
    await waitFor(() => expect(cards()).toBe("a"));
    const release = hold();
    emit("work-item-link.created");
    await settle();
    expect(requests).toBe(2);
    serverIds = ["b"];
    emit("work-item-link.created");
    await settle();
    expect(requests).toBe(2);
    release();
    await waitFor(() => expect(cards()).toBe("b"));
    await settle();
    expect(requests).toBe(3);
  });

  it("a refresh that starts and ends before React hears of it still gets its follow-up", async () => {
    open();
    await waitFor(() => expect(cards()).toBe("a"));
    // A busy main thread: React Query's render notifications wait for a manual flush.
    const queued: (() => void)[] = [];
    notifyManager.setScheduler((cb) => void queued.push(cb));
    const release = hold();
    const running = qc.refetchQueries({ queryKey: ["org", "acme", "board-ids", "p1"] });
    await act(async () => {
      await Promise.resolve();
    });
    expect(requests).toBe(2);
    // The link changes while that refresh runs, so its answer is old.
    serverIds = ["b"];
    emit("work-item-link.created");
    await settle();
    expect(requests).toBe(2);
    release();
    await act(async () => {
      await running;
    });
    notifyManager.setScheduler((cb) => setTimeout(cb, 0));
    act(() => queued.splice(0).forEach((cb) => cb()));
    await waitFor(() => expect(cards()).toBe("b"));
    await settle();
    expect(requests).toBe(3);
  });

  it("coming back to the board asks again, inside the 30 seconds an answer stays fresh", async () => {
    const first = open();
    await waitFor(() => expect(cards()).toBe("a"));
    first.unmount();
    serverIds = ["b"];
    open();
    await waitFor(() => expect(cards()).toBe("b"));
    await settle();
    expect(requests).toBe(2);
  });

  it("coming back while the last visit's load still runs: one more request after it", async () => {
    const release = hold();
    const first = open();
    await waitFor(() => expect(requests).toBe(1));
    first.unmount();
    serverIds = ["b"];
    open();
    await settle();
    expect(requests).toBe(1);
    release();
    await waitFor(() => expect(cards()).toBe("b"));
    await settle();
    expect(requests).toBe(2);
  });

  it.each([
    ["no filter", ""],
    ["a filter the browser decides alone", "priority = HIGH"],
  ])("%s: an event sends no request", async (_name, cql) => {
    url.cql = cql;
    open();
    await waitFor(() => expect(cards()).toBe("a,b"));
    emit("work-item-link.created");
    await settle();
    expect(requests).toBe(0);
  });
});
