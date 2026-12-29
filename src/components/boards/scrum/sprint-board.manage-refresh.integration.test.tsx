// @vitest-environment jsdom
//
// USMCPO-116 — the real SprintBoard over the real Kanban. Only the Manage
// sheet is stood in for (it captures `onChanged`); `fetch` answers by URL and
// the answers change after the "write". Query mode off, so the filter bar shows.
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

const h = vi.hoisted(() => ({
  onChanged: undefined as undefined | (() => void),
  realtime: undefined as undefined | (() => void),
}));
vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/intervals/intervals-workspace", () => ({
  IntervalsWorkspace: (props: { onChanged?: () => void }) => {
    h.onChanged = props.onChanged;
    return <div data-testid="workspace" />;
  },
}));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: () => <button type="button">New work item</button>,
}));
vi.mock("@/hooks/use-work-item-realtime", () => ({
  useWorkItemRealtime: (_o: string, _p: string, cb: () => void) => {
    h.realtime = cb;
  },
}));
vi.mock("@/hooks/use-realtime-events", () => ({ useRealtimeEvents: () => {} }));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  const toast = Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts);
  return { ...(real as object), toast };
});

import { SprintBoard } from "./sprint-board";
import { REFRESH_FAILED_MESSAGE, resetRefreshFailedNoticeForTests } from "@/hooks/use-refresh-failed-notice";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const S3 = "33333333-3333-4333-8333-333333333333";
const sp = (id: string, name: string, number: number, status: string) => ({
  id, orgId: "o1", projectId: "p1", intervalKind: "SPRINT", number, name, goal: "", status,
  startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", parentId: null, report: null,
  _count: { workItems: 1 },
});
const item = (id: string, title: string, intervalId: string | null) => ({
  id, orgId: "o1", projectId: "p1", workItemTypeId: "t1", title, description: "", columnKey: "todo",
  priority: "MEDIUM", assigneeId: null, assignees: [], parentId: null, intervalId, ticketNumber: 1, tags: [],
  customFields: {}, archivedAt: null, teamId: null, sortOrder: 0,
});
const WAIT = { timeout: 4000 };

let server: { intervals: unknown[]; items: unknown[]; intervalsStatus: number };

beforeEach(() => {
  h.onChanged = undefined;
  h.realtime = undefined;
  toasts.warning.mockClear();
  toasts.dismiss.mockClear();
  resetRefreshFailedNoticeForTests();
  server = {
    intervals: [sp(S1, "Sprint 1", 1, "ACTIVE"), sp(S2, "Sprint 2", 2, "PLANNED"), sp(S3, "Sprint 3", 3, "PLANNED")],
    items: [item("w1", "Unfinished card", S1), item("w3", "Sprint 3 card", S3)],
    intervalsStatus: 200,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.endsWith("/intervals")) {
        if (server.intervalsStatus !== 200) return new Response(JSON.stringify({ error: "boom" }), { status: server.intervalsStatus });
        return new Response(JSON.stringify(server.intervals), { status: 200 });
      }
      let data: unknown = [];
      if (url.endsWith("/boards/b1")) data = { id: "b1", name: "Sprint", type: "SCRUM", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] };
      else if (url.endsWith("/work-items")) data = server.items;
      else if (url.endsWith("/query-language")) data = { enabled: false, canManage: false };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderBoard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  return render(
    <QueryClientProvider client={qc}>
      <SprintBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" />
    </QueryClientProvider>,
  );
}

/** Open the Manage sheet (it mounts the workspace only when open). */
async function openManage() {
  fireEvent.click(screen.getByText("Manage"));
  await screen.findByTestId("workspace");
  expect(h.onChanged).toBeTypeOf("function");
}
const manageWrote = () => act(() => h.onChanged!());
/** The strip's sprint name (the summary heading). */
const stripName = () => document.querySelector("h2[title]")?.textContent;
/** The filter bar's interval choice (behind "More filters" until opened). */
function intervalChoice() {
  const more = screen.queryByText("More filters");
  if (more) act(() => more.click());
  return screen.getByLabelText("Filter by interval").textContent;
}

describe("SprintBoard + Kanban: a Manage write updates the board without a reload (USMCPO-116)", () => {
  it("rename: the strip and the filter bar show the new name", async () => {
    renderBoard();
    await screen.findByText("Unfinished card", undefined, WAIT);
    expect(intervalChoice()).toContain("Sprint 1");
    await openManage();
    server.intervals = [sp(S1, "Sprint One", 1, "ACTIVE"), sp(S2, "Sprint 2", 2, "PLANNED"), sp(S3, "Sprint 3", 3, "PLANNED")];
    manageWrote();
    await waitFor(() => expect(stripName()).toBe("Sprint One"), WAIT);
    await waitFor(() => expect(intervalChoice()).toContain("Sprint One"), WAIT);
  });

  it("complete: the strip shows Completed and the moved card leaves the board", async () => {
    renderBoard();
    await screen.findByText("Unfinished card", undefined, WAIT);
    await openManage();
    server.intervals = [sp(S1, "Sprint 1", 1, "COMPLETED"), sp(S2, "Sprint 2", 2, "PLANNED"), sp(S3, "Sprint 3", 3, "PLANNED")];
    server.items = [item("w1", "Unfinished card", S2), item("w3", "Sprint 3 card", S3)];
    manageWrote();
    await waitFor(() => expect(screen.getAllByText("Completed").length).toBeGreaterThan(0), WAIT);
    expect(stripName()).toBe("Sprint 1");
    await waitFor(() => expect(screen.queryByText("Unfinished card")).toBeNull(), WAIT);
  });

  it("delete of the scoped sprint: the board moves to the active sprint", async () => {
    renderBoard();
    await screen.findByText("Unfinished card", undefined, WAIT);
    fireEvent.click(screen.getByRole("button", { name: /Sprint 3/ }));
    await screen.findByText("Sprint 3 card", undefined, WAIT);
    await waitFor(() => expect(screen.queryByText("Unfinished card")).toBeNull());
    await openManage();
    server.intervals = [sp(S1, "Sprint 1", 1, "ACTIVE"), sp(S2, "Sprint 2", 2, "PLANNED")];
    server.items = [item("w1", "Unfinished card", S1), item("w3", "Sprint 3 card", null)];
    manageWrote();
    await waitFor(() => expect(stripName()).toBe("Sprint 1"), WAIT);
    await screen.findByText("Unfinished card", undefined, WAIT);
    expect(screen.queryByText("Sprint 3 card")).toBeNull();
  });

  it("first sprint on an empty board: once a read brings it, the strip shows it Active and the board only its card", async () => {
    server.intervals = [];
    server.items = [item("w9", "Loose card", null)];
    renderBoard();
    await screen.findByText("Loose card", undefined, WAIT);
    expect(screen.getByText(/No active sprint/)).toBeTruthy();
    // The Manage button needs a sprint, so this is the recovery path: the
    // board's next read (here a live update) brings the new sprint and card.
    server.intervals = [sp(S1, "First Sprint", 1, "ACTIVE")];
    server.items = [item("w9", "Loose card", null), item("w1", "Sprint card", S1)];
    act(() => h.realtime!());
    await waitFor(() => expect(stripName()).toBe("First Sprint"), WAIT);
    expect(screen.getAllByText("Active").length).toBeGreaterThan(0);
    await screen.findByText("Sprint card", undefined, WAIT);
    await waitFor(() => expect(screen.queryByText("Loose card")).toBeNull(), WAIT);
  });

  it("a failed sprint-list re-read keeps the old strip under the toast; the next good write clears it", async () => {
    renderBoard();
    await screen.findByText("Unfinished card", undefined, WAIT);
    await openManage();
    server.intervalsStatus = 500;
    manageWrote();
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith(REFRESH_FAILED_MESSAGE, expect.anything()), WAIT);
    expect(stripName()).toBe("Sprint 1");
    server.intervalsStatus = 200;
    server.intervals = [sp(S1, "Sprint One", 1, "ACTIVE"), sp(S2, "Sprint 2", 2, "PLANNED"), sp(S3, "Sprint 3", 3, "PLANNED")];
    manageWrote();
    await waitFor(() => expect(stripName()).toBe("Sprint One"), WAIT);
    await waitFor(() => expect(toasts.dismiss).toHaveBeenCalled(), WAIT);
  });
});
