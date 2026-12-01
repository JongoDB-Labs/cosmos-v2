// @vitest-environment jsdom
//
// The "Link work items" picker keeps its list when a background refresh fails
// (a blip should not wipe what the user is choosing from), but a refresh that
// says access is gone (401/403) must show the error: the cached list is no
// longer the user's to act on.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MilestonesTimeline } from "./milestones-timeline";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/milestones",
  useParams: () => ({ orgSlug: "acme" }),
}));
vi.mock("@/lib/query/use-org-mutation", () => ({
  useOrgMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/query/keys", () => ({ useOrgQueryKey: (...k: unknown[]) => k }));

const MILESTONE = {
  id: "m1", orgId: "o1", projectId: "p1", title: "Loaded milestone", description: null,
  dueDate: "2026-12-01T12:00:00.000Z", status: "UPCOMING", autoStatus: false, completedAt: null,
  ownerId: null, sortOrder: 0, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
  links: [],
};
const ITEM = { id: "wi-1", title: "Pickable item" };

/** Work-items reads answer `itemsStatus`; everything else succeeds. */
let itemsStatus = 200;
function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/work-items") && itemsStatus !== 200) {
        return {
          ok: false,
          status: itemsStatus,
          statusText: "Error",
          text: async () => "",
        } as unknown as Response;
      }
      const body = u.endsWith("/milestones") ? [MILESTONE] : u.endsWith("/work-items") ? [ITEM] : [];
      return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(body) } as unknown as Response;
    }),
  );
}

async function openPicker() {
  itemsStatus = 200;
  stubFetch();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MilestonesTimeline orgId="o1" projectId="p1" />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Link work items" }, { timeout: 5000 }));
  await screen.findByText("Pickable item");
  return qc;
}

async function refreshItemsWith(qc: QueryClient, status: number) {
  itemsStatus = status;
  await act(async () => {
    await qc.refetchQueries({ queryKey: ["work-items"] });
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("milestone link dialog — failed refresh", () => {
  it("keeps the list when a refresh fails with a server error", async () => {
    const qc = await openPicker();
    await refreshItemsWith(qc, 500);
    expect(screen.getByText("Pickable item")).toBeTruthy();
    expect(screen.queryByText("Failed to load work items.")).toBeNull();
  });

  it.each([401, 403])("shows the error when a refresh returns %i", async (status) => {
    const qc = await openPicker();
    await refreshItemsWith(qc, status);
    await waitFor(() => expect(screen.getByText("Failed to load work items.")).toBeTruthy());
    expect(screen.queryByText("Pickable item")).toBeNull();
  });

  it("stays hidden after lost access when the next refresh fails differently, until one succeeds", async () => {
    const qc = await openPicker();
    await refreshItemsWith(qc, 403);
    await waitFor(() => expect(screen.getByText("Failed to load work items.")).toBeTruthy());
    await refreshItemsWith(qc, 500);
    // Let the 500 render (the cached list is still there).
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText("Failed to load work items.")).toBeTruthy();
    expect(screen.queryByText("Pickable item")).toBeNull();
    await refreshItemsWith(qc, 200);
    await screen.findByText("Pickable item");
  });

  it("a 404 on refresh hides the list too", async () => {
    const qc = await openPicker();
    await refreshItemsWith(qc, 404);
    await waitFor(() => expect(screen.getByText("Failed to load work items.")).toBeTruthy());
    expect(screen.queryByText("Pickable item")).toBeNull();
  });
});
