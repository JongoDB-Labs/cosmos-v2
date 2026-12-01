// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describeRefreshError } from "@/hooks/refresh-error-kit";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
  usePathname: () => "/acme/work-items",
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));
vi.mock("@/components/work-items/saved-views-picker", () => ({ SavedViewsPicker: () => null }));
vi.mock("@/components/work-items/save-as-board-dialog", () => ({ SaveAsBoardDialog: () => null }));
vi.mock("@/components/work-items/create-work-item-dialog", () => ({ CreateWorkItemDialog: () => null }));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  return { ...(real as object), toast: Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts) };
});

import { WorkItemsView } from "./work-items-view";

const FACETS = {
  projects: [{ id: "p1", key: "ENG", name: "Engineering", archived: false }],
  types: [{ id: "t1", key: "TASK", name: "Task", icon: null, color: null }],
  statuses: [{ key: "todo", name: "To Do", category: "TODO" }],
  statusesByProject: { p1: [{ key: "todo", name: "To Do", category: "TODO" }] },
  members: [],
  labels: [],
  intervals: [],
  managedProjectIds: [],
};

const ROW = {
  id: "w1", ticketNumber: 1, ticketKey: "ENG-1", title: "Loaded issue row", columnKey: "todo",
  priority: "MEDIUM", type: { id: "t1", key: "TASK", name: "Task", icon: null, color: null },
  project: { id: "p1", key: "ENG", name: "Engineering" }, assignee: null, assignees: [], parent: null,
  intervalId: null, storyPoints: null, tags: [], startDate: null, dueDate: null, completedAt: null,
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};

const isSearch = (u: string) => u.includes("/work-items/search");
const respond = (u: string): unknown => {
  if (isSearch(u)) return { data: [ROW], total: 1 };
  if (u.includes("/work-items/facets")) return FACETS;
  if (u.includes("/query-language")) return { enabled: false, canManage: false };
  return [];
};

describeRefreshError({
  name: "Issues (WorkItemsView)",
  view: () => <WorkItemsView orgId="o1" orgSlug="acme" />,
  content: "Loaded issue row",
  reads: { search: isSearch },
  respond,
  toasts,
});

describe("Issues: a query the server refuses (400)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("replaces even loaded rows with LoadError: the query itself can't run", async () => {
    let status = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (status !== 200 && isSearch(url)) {
          return new Response(JSON.stringify({ error: "bad query" }), { status });
        }
        return new Response(JSON.stringify({ data: respond(url) }), { status: 200 });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <WorkItemsView orgId="o1" orgSlug="acme" />
      </QueryClientProvider>,
    );
    await screen.findAllByText("Loaded issue row", {}, { timeout: 5000 });

    status = 400;
    await act(() => qc.invalidateQueries());
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).not.toBeNull());
    expect(screen.queryAllByText("Loaded issue row")).toHaveLength(0);
  });
});
