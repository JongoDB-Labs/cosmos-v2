// @vitest-environment jsdom
//
// The Schedule Slippage card and the list it opens, on the mounted board: they
// show one number, the list groups by status, and both follow the data while
// the list is open.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "acme" }),
  usePathname: () => "/acme/projects/ACME/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("react-grid-layout", () => ({
  GridLayout: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  verticalCompactor: () => [],
  noCompactor: () => [],
}));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));

import { DashboardView } from "./dashboard-view";
import { addDays, localDayKey } from "./widgets/widget-parts";

const day = (n: number) => `${addDays(localDayKey(new Date()), n)}T00:00:00.000Z`;

const item = (ticketNumber: number, columnKey: string, dueDate: string | null) => ({
  id: `w${ticketNumber}`, title: `Ticket ${ticketNumber}`, ticketNumber, columnKey, dueDate,
  priority: "MEDIUM", storyPoints: null, completedAt: null, intervalId: null, assigneeId: null,
  createdById: "u1", workCategory: "BUSINESS", tags: [], customFields: {},
});

const TODO = { key: "todo", name: "To Do", category: "TODO", sortOrder: 1 };
const DOING = { key: "doing", name: "Doing", category: "IN_PROGRESS", sortOrder: 2 };
const BACKLOG = { key: "backlog", name: "Backlog", category: "TODO", sortOrder: 0 };
const CANCELLED = { key: "cancelled-2", name: "Cancelled", category: "CANCELLED", sortOrder: 9 };

let items: ReturnType<typeof item>[];
let statuses: unknown[];
let config: Record<string, unknown>;
/** Set to hold the next statuses answer back until it is released. */
let hold: Promise<void> | null;
let statusReads: string[];
let statusesFail: boolean;

beforeEach(() => {
  items = [item(1, "todo", day(-1)), item(2, "backlog", day(-5)), item(3, "todo", day(-3)), item(4, "todo", day(0))];
  statuses = [BACKLOG, TODO];
  config = {};
  hold = null;
  statusReads = [];
  statusesFail = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      const path = u.split("?")[0];
      let body: unknown = [];
      if (path.endsWith("/statuses")) {
        statusReads.push(u);
        body = statuses;
        if (hold) await hold;
        if (statusesFail) return new Response("{}", { status: 500 });
      } else if (path.endsWith("/boards/b1")) {
        // Backlog has no column here, as when someone deleted it.
        body = { id: "b1", name: "Health", type: "DASHBOARD", config, columns: [{ id: "c1", ...TODO }, { id: "c2", ...DOING }] };
      } else if (path.endsWith("/my-layout")) body = { layout: null };
      else if (path.endsWith("/interval-changes")) body = { changes: [], truncated: false };
      else if (path.endsWith("/query-language")) body = { enabled: false, canManage: false };
      else if (path.endsWith("/work-items")) body = items;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderBoard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  render(
    <QueryClientProvider client={qc}>
      <DashboardView orgId="o1" projectId="p1" projectKey="ACME" boardId="b1" />
    </QueryClientProvider>,
  );
  return qc;
}
const expectCard = (n: number) =>
  waitFor(() => {
    const cards = screen.getAllByTestId("metric-schedule-slippage");
    cards.forEach((c) => expect(c).toHaveTextContent(new RegExp(`^${n}$`)));
  });
const openList = async () => {
  fireEvent.click(screen.getAllByRole("button", { name: /Schedule Slippage/ })[0]);
  return screen.findByRole("dialog");
};
const headings = (dialog: HTMLElement) =>
  within(dialog).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
const refetchItems = (qc: QueryClient) =>
  act(() => qc.invalidateQueries({ queryKey: ["org", "acme", "work-items"] }));

/** Long enough for a read that should NOT happen to show up. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

describe("the Schedule Slippage card and its list", () => {
  it("opens the same number, grouped by status, with the archived statuses asked for", async () => {
    renderBoard();
    await expectCard(3);
    expect(screen.queryByText("Overdue")).toBeNull();
    expect(statusReads[0]).toContain("archived=true");

    const dialog = await openList();
    expect(dialog).toHaveTextContent("Schedule Slippage · 3 items");
    expect(headings(dialog)).toEqual(["Backlog · 1", "To Do · 2"]);
    expect(within(dialog).getAllByRole("button", { name: /ACME-/ }).map((b) => b.textContent)).toEqual([
      "ACME-2Ticket 2todo",
      "ACME-3Ticket 3todo",
      "ACME-1Ticket 1todo",
    ]);
  });

  it.each([
    [/Total Items/, "All items · 4 items", 4],
    [/In Progress/, "In Progress · 1 item", 1],
  ])("leaves the %s list flat", async (card, title, rows) => {
    items[3].columnKey = "doing";
    renderBoard();
    await expectCard(3);
    fireEvent.click(screen.getAllByRole("button", { name: card })[0]);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(title);
    expect(within(dialog).queryAllByRole("heading", { level: 3 })).toHaveLength(0);
    expect(within(dialog).getAllByRole("button", { name: /ACME-/ })).toHaveLength(rows);
  });

  it("labels a row with its status's own category when no column has that status", async () => {
    statuses = [...statuses, { key: "review", name: "Review", category: "IN_PROGRESS", sortOrder: 5 }];
    items = [...items, item(5, "review", day(-2))];
    renderBoard();
    await expectCard(4);
    const row = within(await openList()).getByRole("button", { name: /ACME-5/ });
    expect(row).toHaveTextContent("in progress");
  });

  it("narrows the card and its list together when the board is filtered", async () => {
    renderBoard();
    await expectCard(3);
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "Ticket 2" } });
    await expectCard(1);
    expect(headings(await openList())).toEqual(["Backlog · 1"]);
  });

  it("follows a refresh while the list is open", async () => {
    const qc = renderBoard();
    await expectCard(3);
    const dialog = await openList();

    items = items.filter((i) => i.ticketNumber !== 3);
    await refetchItems(qc);
    await expectCard(2);
    expect(dialog).toHaveTextContent("Schedule Slippage · 2 items");
    expect(headings(dialog)).toEqual(["Backlog · 1", "To Do · 1"]);
  });

  it("stops counting an item cancelled into a status the cached list lacks", async () => {
    const qc = renderBoard();
    await expectCard(3);
    expect(statusReads).toHaveLength(1);

    items = items.map((i) => (i.ticketNumber === 1 ? { ...i, columnKey: "cancelled-2" } : i));
    statuses = [BACKLOG, TODO, CANCELLED];
    await refetchItems(qc);
    await expectCard(2);
    expect(statusReads).toHaveLength(2);
  });

  it("keeps an item in a status nobody describes, under Other, and asks only once", async () => {
    items = [...items, item(5, "mystery", day(-2))];
    const qc = renderBoard();
    await expectCard(4);
    const dialog = await openList();
    expect(headings(dialog)).toEqual(["Backlog · 1", "To Do · 2", "Other · 1"]);
    expect(within(dialog).getByRole("button", { name: /ACME-5/ })).toHaveTextContent("mystery");

    await waitFor(() => expect(statusReads).toHaveLength(2));
    await refetchItems(qc);
    await refetchItems(qc);
    await settle();
    expect(statusReads).toHaveLength(2);
  });

  it("asks again on the next read of the items when that one read failed", async () => {
    const qc = renderBoard();
    await expectCard(3);

    items = items.map((i) => (i.ticketNumber === 1 ? { ...i, columnKey: "cancelled-2" } : i));
    statuses = [BACKLOG, TODO, CANCELLED];
    statusesFail = true;
    await refetchItems(qc);
    await waitFor(() => expect(statusReads).toHaveLength(2));
    // The failure alone does not ask again.
    await settle();
    expect(statusReads).toHaveLength(2);
    await expectCard(3);

    statusesFail = false;
    await refetchItems(qc);
    await expectCard(2);
    expect(statusReads).toHaveLength(3);
  });

  it("waits for a statuses read already under way instead of starting another", async () => {
    const qc = renderBoard();
    await expectCard(3);
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    items = items.map((i) => (i.ticketNumber === 1 ? { ...i, columnKey: "cancelled-2" } : i));
    statuses = [BACKLOG, TODO, CANCELLED];
    act(() => void qc.invalidateQueries({ queryKey: ["org", "acme", "statuses"] }));
    await waitFor(() => expect(statusReads).toHaveLength(2));
    await refetchItems(qc);
    await settle();
    expect(statusReads).toHaveLength(2);

    await act(async () => release());
    await expectCard(2);
    expect(statusReads).toHaveLength(2);
  });

  it("leaves a failed first read to the Retry button", async () => {
    statusesFail = true;
    renderBoard();
    const retry = await screen.findByRole("button", { name: /try again|retry/i });
    await settle();
    expect(statusReads).toHaveLength(1);

    statusesFail = false;
    fireEvent.click(retry);
    await expectCard(3);
    expect(statusReads).toHaveLength(2);
  });

  it("draws no number until the statuses have loaded", async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    renderBoard();
    await waitFor(() => expect(statusReads).toHaveLength(1));
    await settle();
    expect(screen.queryAllByTestId("metric-schedule-slippage")).toHaveLength(0);

    await act(async () => release());
    await expectCard(3);
  });

  it("gives saved widgets the number the card would show", async () => {
    // Finished, in a status no column has: late to anything that reads columns only.
    statuses = [...statuses, { key: "shipped", name: "Shipped", category: "DONE", sortOrder: 5 }];
    items = [...items, item(5, "shipped", day(-2))];
    const layout = { x: 0, y: 0, w: 4, h: 4 };
    config = {
      widgets: [
        { id: "c", type: "counter", config: { metric: "overdue" }, layout },
        { id: "k", type: "kpi-card", config: { metric: "overdue" }, layout: { ...layout, x: 4 } },
        { id: "g", type: "gauge", config: { metric: "overdue" }, layout: { ...layout, x: 8 } },
      ],
    };
    renderBoard();
    await waitFor(() => expect(screen.getAllByTestId("widget-value-c")[0]).toHaveTextContent(/^3$/));
    // The KPI draws the same card as the stock panel, under the same label.
    expect(screen.getAllByTestId("metric-schedule-slippage")[0]).toHaveTextContent(/^3$/);
    expect(screen.getAllByText("3 of 5 past due").length).toBeGreaterThan(0);
  });
});
