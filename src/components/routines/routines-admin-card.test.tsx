// @vitest-environment jsdom
//
// The admin card's Pause: an admin can pause any routine, including one its
// owner or the system already paused (the admin's pause takes over, so the
// owner can't lift it). Resume shows only on an admin's own pause.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RoutinesAdminCard } from "./routines-admin-card";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/acme/settings/agent-policy", useParams: () => ({ orgSlug: "acme" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ORG = "org-1";
const routine = (id: string, pausedBy: "OWNER" | "ADMIN" | "SYSTEM" | null) => ({
  id,
  name: `routine ${id}`,
  check: "STALE",
  cron: "0 8 * * *",
  timezone: "UTC",
  nextRunAt: "2026-12-02T08:00:00.000Z",
  pausedAt: pausedBy ? "2026-12-01T08:00:00.000Z" : null,
  pausedReason: pausedBy ? "paused" : null,
  pausedBy,
  owner: { id: "u1", displayName: "Owner" },
  lastRun: null,
});

function mockFetch() {
  const list = { enabled: true, routines: [routine("free", null), routine("owner", "OWNER"), routine("system", "SYSTEM"), routine("admin", "ADMIN")] };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = !init?.method || init.method === "GET" ? list : JSON.parse(String(init.body ?? "{}"));
    return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => JSON.stringify(body) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RoutinesAdminCard", () => {
  it("offers Pause on routines the owner or the system paused, and Resume only on an admin's pause", async () => {
    const fetchMock = mockFetch();
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RoutinesAdminCard orgId={ORG} /></QueryClientProvider>);
    const row = async (id: string) => (await screen.findByText(`routine ${id}`)).closest("li") as HTMLElement;

    for (const id of ["free", "owner", "system"]) expect(within(await row(id)).getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(within(await row("admin")).getByRole("button", { name: "Resume" })).toBeInTheDocument();

    fireEvent.click(within(await row("owner")).getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => u === `/api/v1/orgs/${ORG}/routines/owner` && i?.method === "PATCH")).toBe(true));
    const call = fetchMock.mock.calls.find(([u, i]) => u === `/api/v1/orgs/${ORG}/routines/owner` && i?.method === "PATCH")!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ paused: true });
  });
});
