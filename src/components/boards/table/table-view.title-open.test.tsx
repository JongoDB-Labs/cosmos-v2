// @vitest-environment jsdom
// The title button opens the item's sheet, and only that. It used to start the
// inline title edit while its click bubbled to the row and opened the sheet
// too, so closing the sheet left the row mid-edit (an <input> where the button
// had been) and keyboard focus with nowhere to return.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

// Portal/observer-heavy children; none of them touch the grouping headers.
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: () => null,
}));
const sheet = vi.hoisted(() => ({
  itemId: null as string | null,
  finalFocus: undefined as undefined | (() => unknown),
}));
vi.mock("@/components/work-items/board-item-detail-sheet", () => ({
  BoardItemDetailSheet: (props: { itemId: string | null; finalFocus?: () => unknown }) => {
    sheet.itemId = props.itemId;
    sheet.finalFocus = props.finalFocus;
    return null;
  },
}));
vi.mock("@/components/boards/shared/filter-bar", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/boards/shared/filter-bar")>();
  // Render the `actions` slot through rather than returning null. A converted
  // board puts "New work item", "Group by" and the density toggles INTO this
  // surface, so a stub that drops them removes controls the board still owns
  // and the next reader reports them as missing. `never` rather than
  // ReactNode: the automatic JSX runtime does not put `React` in scope here,
  // and `never` is assignable to ReactNode. Pinned by
  // shared/actions-slot-stubs.arch.test.ts.
  return {
    ...actual,
    FilterBar: ({ actions, notice }: { actions?: unknown; notice?: unknown }) => (
      <>
        {notice as never}
        {actions as never}
      </>
    ),
  };
});

const item = (
  n: number,
  type: { id: string; key: string; name: string },
  columnKey: string,
) => ({
  id: `i${n}`,
  ticketNumber: 100 + n,
  title: `Item ${n}`,
  columnKey,
  workItemTypeId: type.id,
  workItemType: type,
  priority: "MEDIUM",
  assigneeId: null,
  assignees: [],
  intervalId: null,
  storyPoints: null,
  dueDate: null,
  completedAt: null,
  archivedAt: null,
  highlight: null,
  sortOrder: n,
  tags: [],
});

const BUG = { id: "t-bug", key: "BUG", name: "Bug" };
const STORY = { id: "t-story", key: "STORY", name: "Story" };

const ITEMS = [
  // Highlighted (USMCPO-117): the row tests at the bottom read its row style.
  { ...item(1, BUG, "todo"), highlight: "AMBER" },
  item(2, STORY, "todo"),
  item(3, BUG, "done"),
];

const BOARD = {
  id: "b1",
  config: {},
  columns: [
    { key: "todo", name: "To Do", category: "TODO", sortOrder: 0 },
    { key: "done", name: "Done", category: "DONE", sortOrder: 1 },
  ],
};

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn((url: string) => {
    if (url.endsWith("/work-items")) return Promise.resolve(ITEMS);
    if (url.endsWith("/members")) return Promise.resolve([]);
    if (url.endsWith("/intervals")) return Promise.resolve([]);
    if (url.endsWith("/boards")) return Promise.resolve([BOARD]);
    if (url.includes("/boards/")) return Promise.resolve(BOARD);
    return Promise.resolve([]);
  }),
}));

import { TableView } from "./table-view";
import { PLAIN_ROW, expectedHighlightedRow, rowHighlightStyle } from "@/lib/work-items/highlight-row.testkit";

const renderTable = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TableView orgId="o1" projectId="p1" projectKey="P1" boardId="b1" />
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  sheet.itemId = null;
});

describe("TableView title button", () => {
  it("opens the item's sheet without starting an inline edit", async () => {
    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: /Item 2/ }));
    expect(sheet.itemId).toBe("i2");
    // The title cell is still the button, not an edit box.
    expect(screen.queryByDisplayValue("Item 2")).toBeNull();
    expect(screen.getByRole("button", { name: /Item 2/ })).toBeTruthy();
  });

  it("tells the sheet to hand focus back to that row's title button", async () => {
    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: /Item 2/ }));
    // Looked up when the sheet closes, so a re-rendered button is still found.
    expect(sheet.finalFocus?.()).toBe(screen.getByRole("button", { name: /Item 2/ }));
  });
});

// USMCPO-117 C, D: the board table hands each row its highlight style (the
// view's own wiring, no test-supplied rowStyle), and the 5 cells that turn the
// accent colour on hover read --row-accent-text, which a highlighted row sets
// to --text: the accent on the wash fell under 4.5:1.
describe("TableView highlighted rows (USMCPO-117)", () => {
  const rowOf = async (title: string) => {
    const tr = (await screen.findByRole("button", { name: new RegExp(title) })).closest("tr");
    expect(tr).not.toBeNull();
    return tr!;
  };

  it("the highlighted row carries the wash and the row tokens; a plain row carries none", async () => {
    renderTable();
    expect(rowHighlightStyle(await rowOf("Item 1"))).toEqual(expectedHighlightedRow("AMBER"));
    expect(rowHighlightStyle(await rowOf("Item 2"))).toEqual(PLAIN_ROW);
  });

  it("the 5 hover-accent cells use --row-accent-text, and none uses bare hover:text-primary", async () => {
    renderTable();
    for (const title of ["Item 1", "Item 2"]) {
      const tr = await rowOf(title);
      // Every hover text colour that is an accent (the row's ⋯ menu turns
      // --text on hover, which reads on the wash already).
      const hovers = [...tr.querySelectorAll<HTMLElement>("[class*='hover:text-']")]
        .map((el) => el.className.split(/\s+/).filter((c) => c.startsWith("hover:text-") && /primary|accent/.test(c)))
        .filter((cs) => cs.length);
      // Title, status, assignee, points and due date.
      expect(hovers, title).toEqual(Array(5).fill(["hover:text-[var(--row-accent-text,var(--primary))]"]));
    }
  });
});
