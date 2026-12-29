// @vitest-environment jsdom
//
// BUG 635be41c — "cancelled/OBE should scratch out children like DONE does".
//
// `isWorkItemResolved` was written FOR this bug and says so in its own doc: it is for
// "the places that strike out a settled item". It then shipped with ONE call site, the
// card-detail children list, so every other surface kept striking on done-ness alone and
// a Cancelled/OBE row sat unstruck beside struck Done rows — dropped work reading as
// still outstanding. That is this repo's most-repeated defect shape: a correct rule
// nobody calls.
//
// The second describe below is the one that matters most. The fix must NOT widen the
// filter: "Hide done" means delivered, and hiding dropped work behind a control labelled
// "Hide done" would be a new bug. Striking out and hiding are different questions, and
// these specs pin them apart.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: () => <button type="button">New work item</button>,
}));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));

// A real Cancelled lane, with the seeded key and category — the thing the old predicate
// could not see.
const BOARD = {
  id: "b1",
  columns: [
    { id: "c1", key: "todo", name: "To Do", sortOrder: 0, category: "TODO" },
    { id: "c2", key: "done", name: "Done", sortOrder: 1, category: "DONE" },
    { id: "c3", key: "cancelled", name: "Cancelled", sortOrder: 2, category: "CANCELLED" },
  ],
};

const ITEMS = [
  // Highlighted and estimated: the USMCPO-117 specs below read its row style and points chip.
  { id: "w1", ticketNumber: 1, title: "Still open task", columnKey: "todo", priority: "MEDIUM", assigneeId: null, intervalId: null, sortOrder: 0, highlight: "PURPLE", storyPoints: 3 },
  { id: "w2", ticketNumber: 2, title: "Delivered task", columnKey: "done", priority: "MEDIUM", assigneeId: null, intervalId: null, sortOrder: 1 },
  { id: "w3", ticketNumber: 3, title: "Dropped task", columnKey: "cancelled", priority: "MEDIUM", assigneeId: null, intervalId: null, sortOrder: 2 },
];

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn((url: string) => {
    if (url === "/api/v1/me") return Promise.resolve({ id: "me", email: "me@x.com", displayName: "Me" });
    if (url.endsWith("/boards/b1")) return Promise.resolve(BOARD);
    if (url.endsWith("/work-items")) return Promise.resolve(ITEMS);
    if (url.endsWith("/members")) return Promise.resolve([]);
    if (url.endsWith("/intervals")) return Promise.resolve([]);
    return Promise.resolve([]);
  }),
}));

import { BacklogView } from "./backlog-view";
import { PLAIN_ROW, expectedHighlightedRow, rowHighlightStyle } from "@/lib/work-items/highlight-row.testkit";

const renderBacklog = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <BacklogView orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />
    </QueryClientProvider>,
  );
};

/** Is the row's TITLE struck through? Asserted on the element that actually carries it. */
const struck = (title: string) => screen.getByText(title).className.includes("line-through");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BacklogView — a settled row is struck out", () => {
  it("strikes a DONE row (the behaviour the report asked to match)", async () => {
    renderBacklog();
    await screen.findByText("Delivered task");
    expect(struck("Delivered task")).toBe(true);
  });

  it("strikes a CANCELLED row — the bug", async () => {
    renderBacklog();
    await screen.findByText("Dropped task");
    expect(struck("Dropped task")).toBe(true);
  });

  it("CONTROL: leaves an open row alone", async () => {
    // Without this, striking EVERYTHING would pass both specs above.
    renderBacklog();
    await screen.findByText("Still open task");
    expect(struck("Still open task")).toBe(false);
  });
});

describe("BacklogView — striking out is not hiding", () => {
  it("\"Hide done\" hides the delivered row and KEEPS the cancelled one", async () => {
    // The whole point of not widening `isDone`. A control labelled "Hide done" must mean
    // delivered: dropped work is still work someone needs to see and reopen or re-plan.
    renderBacklog();
    await screen.findByText("Delivered task");

    fireEvent.click(screen.getByText("Hide done"));

    expect(screen.queryByText("Delivered task")).toBeNull();
    expect(screen.getByText("Dropped task")).toBeTruthy();
    expect(screen.getByText("Still open task")).toBeTruthy();
    // ...and it is still struck through while visible.
    expect(struck("Dropped task")).toBe(true);
  });
});

// USMCPO-117 B: a resolved row is not faded. Whole-row opacity took its grey
// text and badges under 4.5:1; the strike-through and a grey title say it.
const classes = (el: Element) => el.className.split(/\s+/);
/** The row element: the one that carries the highlight wash. */
const rowOf = (title: string) => {
  const row = screen.getByText(title).closest<HTMLElement>("[class*='group/action']");
  expect(row).not.toBeNull();
  return row!;
};
const faded = (el: Element) => classes(el).filter((c) => /(^|:)opacity-/.test(c));

describe("BacklogView — a resolved row stays readable (USMCPO-117)", () => {
  it("a done and a cancelled row have no fade; the title is struck through and grey", async () => {
    renderBacklog();
    await screen.findByText("Delivered task");
    for (const title of ["Delivered task", "Dropped task"]) {
      expect(faded(rowOf(title)), title).toEqual([]);
      const t = classes(screen.getByText(title));
      expect(t, title).toContain("line-through");
      expect(t, title).toContain("text-[var(--text-muted)]");
      expect(t, title).not.toContain("text-[var(--text)]");
    }
  });

  it("CONTROL: an open row's title is not struck and keeps the text colour", async () => {
    renderBacklog();
    const t = classes(await screen.findByText("Still open task"));
    expect(t).toContain("text-[var(--text)]");
    expect(t).not.toContain("text-[var(--text-muted)]");
    expect(t).not.toContain("line-through");
  });
});

// USMCPO-117 C: the story-point chip and the section's item count are grey-on-
// --border chips, 3.09:1 at worst even on a plain row; they use --text.
describe("BacklogView — points and count chips use the text colour (USMCPO-117)", () => {
  it("the story-point chip", async () => {
    renderBacklog();
    await screen.findByText("Still open task");
    // The row's own chip (the section header has a "3 pts" total with the same title).
    const chip = classes(within(rowOf("Still open task")).getByTitle("3 story points"));
    expect(chip).toContain("text-[var(--text)]");
    expect(chip).not.toContain("text-[var(--text-muted)]");
  });

  it("each section's item count", async () => {
    renderBacklog();
    await screen.findByText("Still open task");
    const counts = [...document.querySelectorAll("section > button span.ml-auto > span")].filter((el) => !el.hasAttribute("title"));
    // Positive control: the count chips are found (one per section), and they are counts.
    expect(counts.length).toBeGreaterThan(0);
    for (const c of counts) {
      expect(c.textContent).toMatch(/^\d+$/);
      expect(classes(c)).toContain("text-[var(--text)]");
      expect(classes(c)).not.toContain("text-[var(--text-muted)]");
    }
  });
});

// USMCPO-117 C, D: the backlog hands each row its highlight style itself.
describe("BacklogView — highlighted rows (USMCPO-117)", () => {
  it("the highlighted row carries the wash and the row tokens; a plain row carries none", async () => {
    renderBacklog();
    await screen.findByText("Still open task");
    expect(rowHighlightStyle(rowOf("Still open task"))).toEqual(expectedHighlightedRow("PURPLE"));
    expect(rowHighlightStyle(rowOf("Delivered task"))).toEqual(PLAIN_ROW);
  });
});
