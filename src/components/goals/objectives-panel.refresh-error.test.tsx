// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { REFRESH_FAILED_MESSAGE, resetRefreshFailedNoticeForTests } from "@/hooks/use-refresh-failed-notice";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/goals",
  useRouter: () => ({ push: () => {} }),
}));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  return { ...(real as object), toast: Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts) };
});

import { ObjectivesPanel } from "./objectives-panel";

const OBJECTIVE = {
  id: "o-1", title: "Loaded objective", committed: true, progress: 40, intervalId: "int-1",
  status: "ACTIVE", keyResults: [],
};
const INTERVALS = [{ id: "int-1", name: "Sprint 1", goal: null }];

const failing: Record<"objectives" | "intervals", number | undefined> = { objectives: undefined, intervals: undefined };

beforeEach(() => {
  failing.objectives = undefined;
  failing.intervals = undefined;
  resetRefreshFailedNoticeForTests();
  toasts.warning.mockClear();
  toasts.dismiss.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      const read = u.endsWith("/objectives") ? "objectives" : u.endsWith("/intervals") ? "intervals" : null;
      if (read && failing[read]) {
        return new Response(JSON.stringify({ error: `HTTP ${failing[read]}` }), { status: failing[read] });
      }
      const body = read === "objectives" ? [OBJECTIVE] : read === "intervals" ? INTERVALS : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <ObjectivesPanel orgId="o1" projectId="p1" />
    </QueryClientProvider>,
  );
  return Object.assign(qc, { container: view.container });
}
const tryAgain = () => screen.queryByRole("button", { name: "Try again" });

describe("ObjectivesPanel: a failed background refresh", () => {
  for (const read of ["objectives", "intervals"] as const) {
    it(`keeps the loaded panel and shows the toast when the ${read} refresh fails (500)`, async () => {
      const qc = renderPanel();
      await screen.findByText("Loaded objective", {}, { timeout: 5000 });

      failing[read] = 500;
      await act(() => qc.invalidateQueries());
      await vi.waitFor(() =>
        expect(toasts.warning).toHaveBeenCalledWith(REFRESH_FAILED_MESSAGE, expect.anything()),
      );
      expect(screen.getByText("Loaded objective")).toBeTruthy();
      expect(tryAgain()).toBeNull();

      failing[read] = undefined;
      await act(() => qc.invalidateQueries());
      await vi.waitFor(() => expect(toasts.dismiss).toHaveBeenCalled());
      expect(screen.getByText("Loaded objective")).toBeTruthy();
    });

    it(`hides the panel when the ${read} refresh is refused (403)`, async () => {
      const qc = renderPanel();
      await screen.findByText("Loaded objective", {}, { timeout: 5000 });

      failing[read] = 403;
      await act(() => qc.invalidateQueries());
      await vi.waitFor(() => expect(screen.queryByText("Loaded objective")).toBeNull());
      expect(tryAgain()).toBeNull();
    });
  }

  it("a first load refused with 403 hides the panel (permission denied)", async () => {
    failing.intervals = 403;
    const { container } = renderPanel();
    // Not the skeleton, not a LoadError: nothing at all.
    await vi.waitFor(() => expect(container.innerHTML).toBe(""), { timeout: 5000 });
    expect(tryAgain()).toBeNull();
  });

  it("a first load that fails with 500 is a LoadError, and Try again recovers", async () => {
    failing.objectives = 500;
    renderPanel();
    await vi.waitFor(() => expect(tryAgain()).not.toBeNull(), { timeout: 5000 });

    failing.objectives = undefined;
    fireEvent.click(tryAgain()!);
    await screen.findByText("Loaded objective", {}, { timeout: 5000 });
    expect(tryAgain()).toBeNull();
  });
});
