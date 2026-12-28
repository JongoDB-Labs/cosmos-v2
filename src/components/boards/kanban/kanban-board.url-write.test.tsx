// @vitest-environment jsdom
//
// USMCPO-73: the board's delayed filters -> URL write must not undo a move to
// another page that is still waiting for the server. It waits, and lands if the
// move never happens.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { noteNavigationStart } from "@/lib/nav/pending-navigation";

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

const BOARD = "/acme/projects/P1/boards/b1";
const h = vi.hoisted(() => ({ replace: vi.fn(), search: new URLSearchParams() }));

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: h.replace, refresh: vi.fn() };
  return {
    usePathname: () => "/acme/projects/P1/boards/b1",
    useRouter: () => router,
    useSearchParams: () => h.search,
  };
});
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => ({ active: false }), useTeamLayout: () => ({ teamLayout: false }) }));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({ NewWorkItemButton: () => null }));

import { KanbanBoard } from "./kanban-board";

const ITEM = {
  id: "w1", orgId: "o1", projectId: "p1", workItemTypeId: "t1", title: "First item", description: "",
  columnKey: "todo", priority: "MEDIUM", assigneeId: null, assignees: [], parentId: null, intervalId: null,
  ticketNumber: 1, tags: [], customFields: {}, archivedAt: null, teamId: null, sortOrder: 1,
};

beforeEach(() => {
  // A new object each time, as Next does: the guard compares identity.
  window.history.replaceState({}, "", BOARD);
  h.replace.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      let body: unknown = [];
      if (url.endsWith("/boards/b1")) body = { id: "b1", name: "Board", type: "KANBAN", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] };
      else if (url.endsWith("/work-items")) body = [ITEM];
      else if (url.endsWith("/query-language")) body = { enabled: false, canManage: false };
      return new Response(JSON.stringify({ data: body }), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("KanbanBoard: filters -> URL while a move to another page is pending", () => {
  it("waits for the move, and writes once it is cancelled", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <KanbanBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" />
      </QueryClientProvider>,
    );
    await screen.findByText("First item");
    fireEvent.change(screen.getByPlaceholderText("Search tickets..."), { target: { value: "item" } });
    noteNavigationStart("/acme/elsewhere");
    await new Promise((r) => setTimeout(r, 700)); // past the 200 ms debounce
    expect(h.replace).not.toHaveBeenCalled();

    window.history.replaceState({}, "", BOARD);
    await waitFor(() => expect(h.replace).toHaveBeenCalled());
    expect(String(h.replace.mock.calls[0][0])).toBe(`${BOARD}?q=item`);
  });
});
