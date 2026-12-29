// @vitest-environment jsdom
//
// USMCPO-109 B3, the real SprintBoard over the real KanbanBoard (the other
// sprint-board suites mock the Kanban): each pick changes the cards and the
// strip's points, the points never show another scope's numbers, and a sprint
// change made inside the board (the filter bar) shows the new sprint's points.
import { Profiler } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";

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
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const h = vi.hoisted(() => ({
  items: [] as unknown[],
  realtime: null as null | (() => void),
  // Called on every React commit of the board (a Profiler), so a test can
  // sample what each render drew, not only what a DOM observer happens to see.
  onCommit: null as null | (() => void),
}));

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/intervals/intervals-workspace", () => ({ IntervalsWorkspace: () => null }));
vi.mock("@/hooks/use-work-item-realtime", () => ({
  useWorkItemRealtime: (_o: string, _p: string, cb: () => void) => {
    h.realtime = cb;
  },
}));

import { SprintBoard } from "./sprint-board";
import { LayoutBoardProvider, TeamLayoutProvider } from "@/components/projects/team-layout-context";
import { EMPTY_TEAM_LAYOUT_PREFS } from "@/lib/projects/team-layout";

const PI = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const B = "33333333-3333-4333-8333-333333333333";
const interval = (id: string, name: string, intervalKind: string, parentId: string | null, number: number) => ({
  id, orgId: "o1", projectId: "p1", intervalKind, number, name, goal: "", status: "ACTIVE",
  startDate: "2026-01-01T00:00:00.000Z", endDate: "2026-12-31T00:00:00.000Z", parentId, report: null,
});
const INTERVALS = [interval(PI, "PI 1", "PROGRAM_INCREMENT", null, 1), interval(A, "Sprint A", "SPRINT", PI, 2), interval(B, "Sprint B", "SPRINT", PI, 3)];
const STATUSES = [
  { key: "todo", category: "TODO" },
  { key: "done", category: "DONE" },
];
const item = (id: string, title: string, intervalId: string, columnKey: string, storyPoints: number | null) => ({
  id, orgId: "o1", projectId: "p1", workItemTypeId: "t1", title, description: "", columnKey, priority: "MEDIUM",
  assigneeId: null, assignees: [], parentId: null, intervalId, ticketNumber: Number(id.slice(1)), tags: [],
  customFields: {}, archivedAt: null, teamId: null, sortOrder: Number(id.slice(1)), storyPoints,
});
const ITEMS = [
  item("w1", "A todo", A, "todo", 3),
  item("w2", "A done", A, "done", 2),
  item("w3", "B todo", B, "todo", 8),
];

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      let body: unknown = [];
      if (url.endsWith("/boards/b1"))
        body = {
          id: "b1", name: "Sprint board", type: "SCRUM", config: {},
          columns: [
            { id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" },
            { id: "c2", key: "done", name: "Done", sortOrder: 1, category: "DONE" },
          ],
        };
      else if (url.endsWith("/work-items")) body = h.items;
      else if (url.endsWith("/intervals")) body = INTERVALS;
      else if (url.endsWith("/statuses?archived=true")) body = STATUSES;
      else if (url.endsWith("/query-language")) body = { enabled: false, canManage: false };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

function renderBoard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Profiler id="board" onRender={() => h.onCommit?.()}>
        <TeamLayoutProvider teamLayout orgId="o1" projectId="p1" teams={[]} initialPrefs={EMPTY_TEAM_LAYOUT_PREFS}>
          <LayoutBoardProvider boardType="SCRUM" boardTeamId={null}>
            <SprintBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" />
          </LayoutBoardProvider>
        </TeamLayoutProvider>
      </Profiler>
    </QueryClientProvider>,
  );
}

/** The strip's sprint button: the one <h2> that holds a button. */
const sprintButton = () =>
  screen
    .getAllByRole("heading", { level: 2 })
    .map((el) => within(el).queryByRole("button"))
    .find((b): b is HTMLElement => !!b)!;
const points = () => screen.queryByText(/ pts$/)?.textContent?.match(/(\d+ of \d+ pts)$/)?.[1] ?? null;
async function pick(name: RegExp | string) {
  fireEvent.click(sprintButton());
  const pop = await screen.findByRole("dialog", { name: "Sprints" });
  fireEvent.click(within(pop).getByRole("button", { name }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull());
}

beforeEach(() => {
  h.items = ITEMS;
  h.realtime = null;
  h.onCommit = null;
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SprintBoard + real KanbanBoard: points follow the shown sprint", () => {
  it("each pick and All items changes the cards; A → B → A shows each sprint's points", async () => {
    renderBoard();
    expect(await screen.findByText("A todo")).toBeTruthy();
    expect(sprintButton().textContent).toBe("Sprint A");
    await waitFor(() => expect(points()).toBe("2 of 5 pts"));
    expect(screen.queryByText("B todo")).toBeNull();

    await pick("Sprint B");
    expect(await screen.findByText("B todo")).toBeTruthy();
    expect(screen.queryByText("A todo")).toBeNull();
    await waitFor(() => expect(points()).toBe("0 of 8 pts"));

    await pick("Sprint A");
    expect(await screen.findByText("A todo")).toBeTruthy();
    await waitFor(() => expect(points()).toBe("2 of 5 pts"));

    await pick(/All items/);
    expect(await screen.findByText("B todo")).toBeTruthy();
    expect(screen.getByText("A todo")).toBeTruthy();
    expect(points()).toBeNull();
  });

  it("A → All items → a status change → A never shows A's old points", async () => {
    renderBoard();
    await waitFor(() => expect(points()).toBe("2 of 5 pts"));
    await pick(/All items/);
    h.items = ITEMS.map((i) => (i.id === "w1" ? { ...i, columnKey: "done" } : i));
    h.realtime!();
    await waitFor(() => expect(screen.getAllByText("A todo")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 700));
    // From here on, every commit: never A's old "2 of 5 pts".
    const seen: (string | null)[] = [];
    h.onCommit = () => seen.push(points());
    await pick("Sprint A");
    await waitFor(() => expect(points()).toBe("5 of 5 pts"));
    h.onCommit = null;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain("2 of 5 pts");
  });

  it("same sprint: a live refresh with new numbers replaces the shown points", async () => {
    renderBoard();
    await waitFor(() => expect(points()).toBe("2 of 5 pts"));
    h.items = ITEMS.map((i) => (i.id === "w1" ? { ...i, columnKey: "done" } : i));
    h.realtime!();
    await waitFor(() => expect(points()).toBe("5 of 5 pts"));
  });

  it("a sprint change from the filter bar's interval select shows the new sprint and its points", async () => {
    renderBoard();
    await waitFor(() => expect(points()).toBe("2 of 5 pts"));
    const more = screen.queryByRole("button", { name: /More filters/ });
    if (more && !screen.queryByRole("combobox", { name: "Filter by interval" })) fireEvent.click(more);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Filter by interval" }));
    await user.click(await screen.findByRole("option", { name: /Sprint B/ }));
    await waitFor(() => expect(sprintButton().textContent).toBe("Sprint B"));
    await waitFor(() => expect(points()).toBe("0 of 8 pts"));
  });
});
