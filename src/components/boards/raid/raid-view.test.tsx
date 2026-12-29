// @vitest-environment jsdom
// COSMOS-80 — RAID log: items showed up "Unclassified" with no way to edit,
// drag-and-drop, or create them into a category. This locks the three pieces
// that make the log functional:
//   1. `categorize` / `retag` — the pure reclassify logic behind BOTH the
//      per-card "Categorize" menu (edit) and drag-and-drop.
//   2. The view actually buckets tagged items into their columns (so not
//      "everything Unclassified").
//   3. "New work item" from the RAID log seeds a category preset, so a new entry
//      defaults to a real column instead of Unclassified.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// --- base-ui needs these in jsdom (see memory: testing-base-ui-in-jsdom) ---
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
  // The board's query bar (boards/shared/use-board-query) reads the URL too.
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// Capture the props the RAID log hands the shared create button — that's the
// COSMOS-80 wiring (a seeded category so new entries aren't Unclassified).
const createIssueProps = vi.fn();
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: (props: Record<string, unknown>) => {
    createIssueProps(props);
    return <button type="button">New work item</button>;
  },
}));

const item = (id: string, title: string, tags: string[]) => ({
  id,
  ticketNumber: Number(id.replace(/\D/g, "")) || 1,
  title,
  tags,
  columnKey: "todo",
  priority: "MEDIUM" as const,
  assigneeId: null,
});

const ITEMS = [
  item("i1", "A real risk", ["risk"]),
  item("i2", "A stray dependency", ["backend", "Dependency"]), // case-insensitive
  item("i3", "Loose item", ["backend"]), // no RAID tag → Unclassified
];

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn((url: string) => {
    if (url.endsWith("/work-items")) return Promise.resolve(ITEMS);
    if (url.endsWith("/members")) return Promise.resolve([]);
    return Promise.resolve([]);
  }),
}));

import { RaidView, categorize, retag } from "./raid-view";

describe("categorize", () => {
  it("maps the first RAID tag (case-insensitive) to its column", () => {
    expect(categorize({ tags: ["risk"] })).toBe("risk");
    expect(categorize({ tags: ["backend", "Issue"] })).toBe("issue");
    expect(categorize({ tags: ["ASSUMPTION"] })).toBe("assumption");
  });

  it("returns null (Unclassified) when no tag is a RAID category", () => {
    expect(categorize({ tags: [] })).toBeNull();
    expect(categorize({ tags: ["backend", "frontend"] })).toBeNull();
  });
});

describe("retag", () => {
  it("swaps the RAID tag while preserving every other tag (edit + drag)", () => {
    expect(retag(["backend", "risk"], "issue")).toEqual(["backend", "issue"]);
    expect(retag(["backend"], "risk")).toEqual(["backend", "risk"]);
  });

  it("strips ALL RAID tags case-insensitively when clearing", () => {
    expect(retag(["Risk", "assumption", "keep"], null)).toEqual(["keep"]);
  });
});

const renderRaid = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <RaidView orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />
    </QueryClientProvider>,
  );
};

describe("RaidView", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("buckets tagged items into their columns, not all Unclassified", async () => {
    renderRaid();
    await screen.findByText("A real risk");

    const risks = screen.getByTestId("raid-col-risk");
    const deps = screen.getByTestId("raid-col-dependency");
    const unclassified = screen.getByTestId("raid-col-none");

    expect(within(risks).getByText("A real risk")).toBeInTheDocument();
    expect(within(deps).getByText("A stray dependency")).toBeInTheDocument();
    expect(within(unclassified).getByText("Loose item")).toBeInTheDocument();

    // The reported symptom's negation: a tagged item is NOT dumped in Unclassified.
    expect(within(unclassified).queryByText("A real risk")).toBeNull();
  });

  it("seeds a RAID category on the create dialog (COSMOS-80)", async () => {
    // The category rides on the item's tags, so it now arrives as a seeded
    // label in the shared full dialog rather than a bespoke Category select.
    // What must not regress is that a new RAID entry lands in a real category
    // instead of Unclassified.
    renderRaid();
    await screen.findByText("A real risk");

    expect(createIssueProps).toHaveBeenCalled();
    const props = createIssueProps.mock.calls.at(-1)![0];
    expect(props.initialLabels).toEqual(["risk"]);
  });
});

describe("RaidView colours (USMCPO-110)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  /** A column's header count chip. */
  const countChip = (testId: string) =>
    within(screen.getByTestId(testId)).getByText("1", { selector: "span.rounded-full" }) as HTMLElement;

  it("the Risks count chip reads in --danger on its red tint", async () => {
    renderRaid();
    await screen.findByText("A real risk");
    const chip = countChip("raid-col-risk");
    expect(chip.style.color).toBe("var(--danger)");
    expect(chip.style.backgroundColor).toBe("color-mix(in oklab, rgb(239, 68, 68) 14%, transparent)"); // #ef4444
  });

  it("the Unclassified count chip reads in the neutral ink, on its --text-muted tint", async () => {
    renderRaid();
    await screen.findByText("Loose item");
    const chip = countChip("raid-col-none");
    expect(chip.style.color).toBe("var(--status-neutral-text)");
    expect(chip.style.backgroundColor).toBe("color-mix(in oklab, var(--text-muted) 14%, transparent)");
  });

  it("the priority and status chips on the Risk column's one card read in the neutral ink, on the --text-muted tint", async () => {
    renderRaid();
    await screen.findByText("A real risk");
    // Cards have no test id; the Risk column holds only this card.
    const column = screen.getByTestId("raid-col-risk");
    for (const text of ["Medium", "Todo"]) {
      const chip = within(column).getByText(text, { exact: false, selector: "span.rounded" }) as HTMLElement;
      expect(chip.className).toMatch(/(^|\s)text-\[var\(--status-neutral-text\)\](\s|$)/);
      expect(chip.className).toMatch(/(^|\s)bg-\[color-mix\(in_oklab,var\(--text-muted\)_12%,transparent\)\](\s|$)/);
    }
  });
});

describe("RaidView count chips: label ink on the column's tint (USMCPO-114)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("Assumptions amber, Issues red (the orange tone), Dependencies blue; each tint stays the column colour", async () => {
    renderRaid();
    await screen.findByText("A stray dependency");
    const chip = (key: string, n: string) =>
      within(screen.getByTestId(`raid-col-${key}`)).getByText(n, { selector: "span.rounded-full" }) as HTMLElement;
    const got = [chip("assumption", "0"), chip("issue", "0"), chip("dependency", "1")].map((c) => [
      c.style.color,
      c.style.backgroundColor,
    ]);
    expect(got).toEqual([
      ["var(--status-blocked-text)", "color-mix(in oklab, rgb(245, 158, 11) 14%, transparent)"], // #f59e0b
      ["var(--danger)", "color-mix(in oklab, rgb(249, 115, 22) 14%, transparent)"], // #f97316
      ["var(--status-progress-text)", "color-mix(in oklab, rgb(59, 130, 246) 14%, transparent)"], // #3b82f6
    ]);
  });
});
