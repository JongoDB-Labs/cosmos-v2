// @vitest-environment jsdom
//
// USMCPO-116 — SprintBoard alone (Kanban and Manage sheet stood in for). The
// strip reads the shared sprint-list cache entry, so any read of that key
// updates it; a Manage write bumps the Kanban's `refreshSignal`; a failed
// re-read keeps the old strip under the shared toast; and the board follows
// the first sprint that appears when it had none.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, act, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useSearchParams: () => new URLSearchParams(),
}));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  const toast = Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts);
  return { ...(real as object), toast };
});

type KProps = { initialIntervalId?: string; onIntervalChange?: (id: string | null) => void; refreshSignal?: number };
const h = vi.hoisted(() => ({
  kanban: [] as KProps[],
  mounts: 0,
  onChanged: undefined as undefined | (() => void),
}));
// Stands in for the Kanban: records its props, and echoes its scope back up
// on mount and when `initialIntervalId` changes, as the real one does.
vi.mock("@/components/boards/kanban/kanban-board", async () => {
  const React = await import("react");
  return {
    KanbanBoard: (props: KProps) => {
      h.kanban.push(props);
      React.useEffect(() => {
        h.mounts += 1;
      }, []);
      const { initialIntervalId, onIntervalChange } = props;
      React.useEffect(() => {
        onIntervalChange?.(initialIntervalId ?? null);
      }, [initialIntervalId, onIntervalChange]);
      return <div data-testid="kanban" data-interval={initialIntervalId ?? ""} />;
    },
  };
});
vi.mock("@/components/intervals/intervals-workspace", () => ({
  IntervalsWorkspace: (props: { onChanged?: () => void }) => {
    h.onChanged = props.onChanged;
    return <div data-testid="workspace" />;
  },
}));

import { SprintBoard } from "./sprint-board";
import { REFRESH_FAILED_MESSAGE, resetRefreshFailedNoticeForTests } from "@/hooks/use-refresh-failed-notice";

const KEY = ["org", "acme", "intervals", "p1"];
const sp = (id: string, name: string, number: number, status: string, extra: Record<string, unknown> = {}) => ({
  id, name, number, status, intervalKind: "SPRINT", goal: null, parentId: null, report: null,
  startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-14T00:00:00.000Z", _count: { workItems: 2 }, ...extra,
});
const S1 = sp("s1", "Sprint 1", 1, "ACTIVE");
const S2 = sp("s2", "Sprint 2", 2, "PLANNED", { startDate: "2026-12-15T00:00:00.000Z", endDate: "2026-12-28T00:00:00.000Z" });
const S3 = sp("s3", "Sprint 3", 3, "PLANNED", { startDate: "2026-12-29T00:00:00.000Z", endDate: "2027-01-11T00:00:00.000Z" });

let server: { list: unknown[]; status: number; hold?: Promise<void> };
let reads: number;

beforeEach(() => {
  h.kanban.length = 0;
  h.mounts = 0;
  h.onChanged = undefined;
  reads = 0;
  server = { list: [S1, S2, S3], status: 200 };
  toasts.warning.mockClear();
  toasts.dismiss.mockClear();
  resetRefreshFailedNoticeForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      reads += 1;
      if (server.hold) await server.hold;
      if (server.status !== 200) return new Response(JSON.stringify({ error: "boom" }), { status: server.status });
      return new Response(JSON.stringify(server.list), { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderBoard(qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })) {
  const r = render(
    <QueryClientProvider client={qc}>
      <SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />
    </QueryClientProvider>,
  );
  return { ...r, qc };
}
const last = () => h.kanban[h.kanban.length - 1];
const heading = () => screen.getByRole("heading", { level: 2 });

describe("SprintBoard — Manage changes reach the strip and the board (USMCPO-116)", () => {
  it("a Manage write bumps the Kanban's refreshSignal (the sheet has to be open to mount)", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    const before = last().refreshSignal ?? 0;
    fireEvent.click(screen.getByRole("button", { name: /Manage/ }));
    await screen.findByTestId("workspace");
    expect(typeof h.onChanged).toBe("function");
    act(() => h.onChanged!());
    await waitFor(() => expect(last().refreshSignal).toBeGreaterThan(before));
  });

  it("a write to the shared cache entry changes the strip's name, status and dates", async () => {
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    expect(heading().textContent).toBe("Sprint 1");
    act(() => {
      qc.setQueryData(KEY, [
        sp("s1", "Sprint One", 1, "COMPLETED", { startDate: "2026-11-02T00:00:00.000Z", endDate: "2026-11-20T00:00:00.000Z" }),
        S2,
        S3,
      ]);
    });
    await waitFor(() => expect(heading().textContent).toBe("Sprint One"));
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.getByText(/Nov 2 – Nov 20/)).toBeTruthy();
  });

  it("a failed re-read keeps the old strip and raises the shared toast", async () => {
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    server.status = 500;
    await act(() =>
      qc.fetchQuery({ queryKey: KEY, queryFn: async () => { throw new Error("boom"); }, staleTime: 0 }).catch(() => null),
    );
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith(REFRESH_FAILED_MESSAGE, expect.anything()));
    expect(heading().textContent).toBe("Sprint 1");
  });

  it("no sprint yet: when the first sprint appears, the strip and the board follow it", async () => {
    server.list = [];
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    expect(screen.getByText(/No active sprint/)).toBeTruthy();
    expect(last().initialIntervalId).toBeUndefined();
    act(() => {
      qc.setQueryData(KEY, [sp("n1", "First Sprint", 1, "ACTIVE")]);
    });
    await waitFor(() => expect(heading().textContent).toBe("First Sprint"));
    await waitFor(() => expect(last().initialIntervalId).toBe("n1"));
  });

  it("delete the only sprint, then a new one starts: the board follows the new one", async () => {
    server.list = [S1];
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    await waitFor(() => expect(last().initialIntervalId).toBe("s1"));
    act(() => {
      qc.setQueryData(KEY, []);
    });
    await waitFor(() => expect(last().initialIntervalId).toBeUndefined());
    act(() => {
      qc.setQueryData(KEY, [sp("n2", "Sprint 2", 2, "ACTIVE")]);
    });
    await waitFor(() => expect(last().initialIntervalId).toBe("n2"));
    expect(heading().textContent).toBe("Sprint 2");
  });

  it("a deleted scoped sprint: the board moves to the active sprint", async () => {
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    fireEvent.click(screen.getByRole("button", { name: /Sprint 3/ }));
    await waitFor(() => expect(last().initialIntervalId).toBe("s3"));
    act(() => {
      qc.setQueryData(KEY, [S1, S2]);
    });
    await waitFor(() => expect(last().initialIntervalId).toBe("s1"));
  });
});

describe("SprintBoard — review follow-ups (USMCPO-116)", () => {
  it("warm cache, then the sprint-list read is refused (403): the strip shows no sprints, not the cached ones", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    qc.setQueryData(KEY, [sp("old", "Old Sprint", 1, "ACTIVE")]);
    server.status = 403;
    renderBoard(qc);
    await screen.findByTestId("kanban");
    expect(screen.queryAllByText("Old Sprint")).toHaveLength(0);
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.getByText(/No active sprint/)).toBeTruthy();
    expect(last().initialIntervalId).toBeUndefined();
  });

  it("the Kanban's own control switches to all items while a sprint is shown: the strip follows, it does not snap back", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    await waitFor(() => expect(last().initialIntervalId).toBe("s1"));
    act(() => last().onIntervalChange!(null));
    await new Promise((r) => setTimeout(r, 20));
    expect(last().initialIntervalId).toBeUndefined();
    expect(screen.getByText(/No active sprint/)).toBeTruthy();
  });
});

describe("SprintBoard — controls (USMCPO-116)", () => {
  it("an explicit All items stays All items when the list changes", async () => {
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    await waitFor(() => expect(last().initialIntervalId).toBe("s1"));
    fireEvent.click(screen.getByRole("button", { name: /All items/ }));
    await waitFor(() => expect(last().initialIntervalId).toBeUndefined());
    act(() => {
      qc.setQueryData(KEY, [sp("s1", "Sprint One", 1, "ACTIVE"), S2, S3]);
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(last().initialIntervalId).toBeUndefined();
    expect(screen.getByText(/No active sprint/)).toBeTruthy();
  });

  it("an older list in the cache: mounting reads fresh, and the Kanban mounts only after, from the fresh list", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    qc.setQueryData(KEY, [sp("old", "Old Sprint", 1, "ACTIVE")]);
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    renderBoard(qc);
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.queryByTestId("kanban")).toBeNull();
    release();
    await screen.findByTestId("kanban");
    expect(h.kanban[0].initialIntervalId).toBe("s1");
  });

  it("a failed first read, then a second read of the key that stays pending: the Kanban stays mounted", async () => {
    server.status = 500;
    const { qc } = renderBoard();
    await screen.findByTestId("kanban");
    expect(h.mounts).toBe(1);
    void qc.fetchQuery({ queryKey: KEY, queryFn: () => new Promise(() => {}), staleTime: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("kanban")).toBeTruthy();
    expect(h.mounts).toBe(1);
  });
});
