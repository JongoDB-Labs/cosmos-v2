// @vitest-environment jsdom
// Plan-drift phantoms: proves the WIRING between lib/boards/plan-drift.ts (whose
// geometry is unit-tested there) and the SVG. The pure function being right does
// not mean the component paints it, in the right order, on the right bar.
//
// Reported: the red phantoms "don't reflect the slipped end dates very well".
// They could not — one ghost covered the WHOLE planned span in a single health
// colour, so a late item just went red end to end and never showed the slip.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  // The board's query bar (boards/shared/use-board-query) reads the URL too.
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// The editing controls (Shift, undo/redo, the row checkboxes) are gated on
// ITEM_UPDATE, and `usePermissions` falls back to VIEWER outside a provider — so
// the default render has none of them. This flag is flipped per describe block,
// leaving every other test on the viewer default it was written against. It
// lives in `vi.hoisted` because the mock factory runs during the import phase,
// before a plain top-level `let` has been initialised.
const perms = vi.hoisted(() => ({ canEdit: false }));
vi.mock("@/components/providers/permissions-provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/providers/permissions-provider")>();
  return {
    ...actual,
    usePermissions: () => ({
      orgId: "o1",
      orgSlug: "acme",
      role: "ADMIN",
      permissions: 0n,
      can: () => perms.canEdit,
    }),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

// Portal/observer-heavy children aren't relevant to the scroll structure.
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: () => null,
}));
// Stubbed down to the one fact the tests care about — WHICH item the view asked
// to open — so "a bar click opens the ticket" is observable without dragging the
// real sheet's portals and observers into every render.
vi.mock("@/components/work-items/card-detail-sheet", () => ({
  CardDetailSheet: ({ item, open }: { item: { id: string } | null; open: boolean }) =>
    open && item ? <div data-testid="detail-sheet">{item.id}</div> : null,
}));
// Use the REAL filter-bar module (so `matchesCustomFieldFilters`, `bareTypeKey`,
// and `emptyFilters` are the genuine implementations the component ships with),
// overriding only the heavy `FilterBar` component — it never renders here.
// Stubbed to keep the filter surface's control tree out of this test, but it
// now HOSTS the board's actions (one band instead of two identical ones --
// ffe324aa). A stub returning null swallows them, and the test then goes green
// while blind to controls it may be exercising. `never` rather than ReactNode:
// the automatic JSX runtime does not put `React` in scope in a test file.
vi.mock("@/components/boards/shared/filter-bar", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/boards/shared/filter-bar")>();
  return { ...actual, FilterBar: ({ actions, notice }: { actions?: unknown; notice?: unknown }) => (
      <>
        {notice as never}
        {actions as never}
      </>
    ) };
});

const item = (n: number, start: string, due: string) => ({
  id: `i${n}`,
  ticketNumber: 100 + n,
  title: `Item ${n}`,
  createdAt: start,
  startDate: start,
  dueDate: due,
  columnKey: "todo",
  workItemType: { key: "TASK", name: "Task" },
  priority: "MEDIUM",
  workCategory: "BUSINESS",
  parentId: null,
  children: [],
  assigneeId: null,
  assignees: [],
  actualStart: null,
  storyPoints: null,
  completedAt: null,
});

const ITEMS = [
  item(1, "2026-01-05", "2026-01-20"),
  item(2, "2026-01-10", "2026-02-01"),
  item(3, "2026-01-15", "2026-01-25"),
];

// The work-items the fetcher mock serves; swapped per describe block so a test
// can opt into the hierarchy without changing the default flat dataset.
let activeItems: unknown[] = ITEMS;
// Dependency edges the Blocked lens reads. Swapped per describe block.
let activeLinks: unknown[] = [];

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn((url: string) => {
    if (url.endsWith("/work-items")) return Promise.resolve(activeItems);
    if (url.endsWith("/members")) return Promise.resolve([]);
    if (url.endsWith("/work-item-links")) return Promise.resolve(activeLinks);
    if (url.endsWith("/intervals")) return Promise.resolve([]);
    if (url.endsWith("/milestones")) return Promise.resolve([]);
    if (url.includes("/boards/"))
      return Promise.resolve({
        id: "b1",
        columns: [
          { key: "todo", category: "TODO" },
          { key: "done", category: "DONE" },
        ],
      });
    return Promise.resolve([]);
  }),
}));

import { TimelineView } from "./timeline-view";

const renderTimeline = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TimelineView orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />
    </QueryClientProvider>,
  );
};


const num = (el: Element, attr: string) => Number(el.getAttribute(attr));

const DRIFT_ITEMS = [
  {
    // Planned 05->20 Jan, actually ran 09->27 Jan: BEHIND at both ends — a red
    // shadow on the left, red stripes on the right.
    ...item(1, "2026-01-05", "2026-01-20"),
    id: "behind",
    ticketNumber: 901,
    actualStart: "2026-01-09",
    completedAt: "2026-01-27",
  },
  {
    // Planned 10->25 Jan, actually ran 06->21 Jan: AHEAD at both ends — green
    // stripes on the left, a green shadow on the right.
    ...item(2, "2026-01-10", "2026-01-25"),
    id: "ahead",
    ticketNumber: 902,
    actualStart: "2026-01-06",
    completedAt: "2026-01-21",
  },
  {
    // Finished late with NO recorded start — imported work, and tickets whose
    // actual_start was cleared in bulk. The slip is real and must still show.
    ...item(3, "2026-01-05", "2026-01-20"),
    id: "noStart",
    ticketNumber: 903,
    actualStart: null,
    completedAt: "2026-01-27",
  },
  {
    // NO actuals at all and long past due. The counterweight to `noStart`: the
    // end mark keys off a REAL end, so untouched work stays bare however overdue.
    ...item(4, "2026-01-05", "2026-01-20"),
    id: "untouched",
    ticketNumber: 904,
    actualStart: null,
    completedAt: null,
  },
];

/** There is no toggle any more — the plan is always drawn — so this only has to
 *  render and wait for the rows to arrive. */
async function renderWithPlanDrift() {
  activeItems = DRIFT_ITEMS;
  const utils = renderTimeline();
  await screen.findByText("Work Items");
  await screen.findByTestId("gantt-bar-behind");
  return utils;
}

// Colour answers ONE question — ahead of plan, or behind it. Style answers a
// second, independent one: does the mark lie over the bar, or on bare canvas?
// The old scheme put "started late" (amber) and "finished late" (red) on the
// same axis, so colour could not be read as ahead-vs-behind at all.
describe("TimelineView — drift colour is ahead-vs-behind", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    vi.clearAllMocks();
  });

  it("draws the marks WITHOUT being asked — the plan is not an opt-in", async () => {
    activeItems = DRIFT_ITEMS;
    renderTimeline();
    await screen.findByText("Work Items");
    // No click, and no control to click. A Gantt whose plan is hidden answers
    // none of the questions it exists for, and it was reported as broken three
    // times before the toggle was removed.
    expect(await screen.findByTestId("gantt-drift-red-start-behind")).toBeInTheDocument();
    expect(screen.getByTestId("gantt-drift-red-end-behind")).toBeInTheDocument();
  });

  it("offers no way to turn the plan off — it is part of the chart", async () => {
    await renderWithPlanDrift();
    // The lens row survives; only this control is gone. Guard the premise so
    // this cannot pass simply because the lenses failed to render at all.
    expect(screen.getByRole("button", { name: /^blocked$/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /plan drift/i })).toBeNull();
  });

  it("offers no Enablers lens either", async () => {
    await renderWithPlanDrift();
    expect(screen.getByRole("button", { name: /^blocked$/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^enablers$/i })).toBeNull();
  });

  it("a late start is RED, and ends exactly where the solid bar begins", async () => {
    await renderWithPlanDrift();
    const red = await screen.findByTestId("gantt-drift-red-start-behind");
    const bar = screen.getByTestId("gantt-bar-behind");
    expect(num(red, "x") + num(red, "width")).toBeCloseTo(num(bar, "x"), 1);
    expect(num(red, "x")).toBeLessThan(num(bar, "x"));
  });

  it("an early start is GREEN, and begins at the solid bar's left edge", async () => {
    await renderWithPlanDrift();
    const green = await screen.findByTestId("gantt-drift-green-start-ahead");
    const bar = screen.getByTestId("gantt-bar-ahead");
    expect(num(green, "x")).toBeCloseTo(num(bar, "x"), 1);
    expect(num(green, "width")).toBeGreaterThan(0);
  });

  it("a late finish is RED, covering only planned end -> actual end", async () => {
    await renderWithPlanDrift();
    const red = await screen.findByTestId("gantt-drift-red-end-behind");
    const bar = screen.getByTestId("gantt-bar-behind");
    expect(num(red, "x")).toBeGreaterThan(num(bar, "x"));
    expect(num(red, "width")).toBeLessThan(num(bar, "width"));
  });

  it("an early finish is GREEN, and starts where the solid bar stops", async () => {
    await renderWithPlanDrift();
    const green = await screen.findByTestId("gantt-drift-green-end-ahead");
    const bar = screen.getByTestId("gantt-bar-ahead");
    expect(num(green, "x")).toBeCloseTo(num(bar, "x") + num(bar, "width"), 1);
  });

  it("never puts amber on the chart — the colour is gone", async () => {
    await renderWithPlanDrift();
    await screen.findByTestId("gantt-drift-red-start-behind");
    expect(document.querySelectorAll('[data-testid*="amber"]').length).toBe(0);
    const marks = Array.from(document.querySelectorAll('[data-testid^="gantt-drift-"]'));
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) {
      expect(m.getAttribute("fill")).not.toContain("#f59e0b");
    }
  });
});

describe("TimelineView — drift style is overlay-vs-bare-canvas", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    vi.clearAllMocks();
  });

  it("marks that lie ON the bar are STRIPED, and paint after it", async () => {
    await renderWithPlanDrift();
    const green = await screen.findByTestId("gantt-drift-green-start-ahead");
    const red = screen.getByTestId("gantt-drift-red-end-behind");
    expect(green.getAttribute("fill")).toBe("url(#timeline-drift-green)");
    expect(red.getAttribute("fill")).toBe("url(#timeline-drift-red)");
    // SVG has no z-index: later siblings paint on top.
    const aheadBar = screen.getByTestId("gantt-bar-ahead");
    const behindBar = screen.getByTestId("gantt-bar-behind");
    expect(aheadBar.compareDocumentPosition(green) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(behindBar.compareDocumentPosition(red) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("marks on BARE CANVAS are flat shadows, and paint before the bar", async () => {
    await renderWithPlanDrift();
    const red = await screen.findByTestId("gantt-drift-red-start-behind");
    const green = screen.getByTestId("gantt-drift-green-end-ahead");
    // A flat colour, NOT a pattern — there is nothing underneath to show through.
    expect(red.getAttribute("fill")).not.toContain("url(");
    expect(green.getAttribute("fill")).not.toContain("url(");
    const behindBar = screen.getByTestId("gantt-bar-behind");
    const aheadBar = screen.getByTestId("gantt-bar-ahead");
    expect(red.compareDocumentPosition(behindBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(green.compareDocumentPosition(aheadBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the two stripe patterns are a matched pair, differing only in colour", async () => {
    await renderWithPlanDrift();
    const g = document.getElementById("timeline-drift-green")!;
    const r = document.getElementById("timeline-drift-red")!;
    for (const attr of ["width", "height", "patternTransform", "patternUnits"]) {
      expect(g.getAttribute(attr)).toBe(r.getAttribute(attr));
    }
    const gl = g.querySelectorAll("line");
    const rl = r.querySelectorAll("line");
    expect(gl.length).toBe(1);
    expect(rl.length).toBe(1);
    for (const attr of ["x1", "y1", "x2", "y2", "stroke-width"]) {
      expect(gl[0].getAttribute(attr)).toBe(rl[0].getAttribute(attr));
    }
    expect(gl[0].getAttribute("stroke")).not.toBe(rl[0].getAttribute("stroke"));
  });
});

describe("TimelineView — one opacity for the plan, and no stray outlines", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    vi.clearAllMocks();
  });

  it("every bare-canvas mark shares ONE opacity with the un-started planned bar", async () => {
    await renderWithPlanDrift();
    await screen.findByTestId("gantt-drift-red-start-behind");
    const shadows = [
      screen.getByTestId("gantt-drift-red-start-behind"),
      screen.getByTestId("gantt-drift-green-end-ahead"),
      // `untouched` has no actuals, so its bar IS the plan and is drawn the same.
      screen.getByTestId("gantt-bar-untouched"),
    ].map((el) => Number(el.getAttribute("opacity")));
    expect(new Set(shadows).size).toBe(1);
    // A shadow, not a solid: lighter than the real bar it sits beside.
    const solid = Number(screen.getByTestId("gantt-bar-behind").getAttribute("opacity"));
    expect(shadows[0]).toBeLessThan(solid);
  });

  it("no drift mark carries a border of any kind", async () => {
    await renderWithPlanDrift();
    await screen.findByTestId("gantt-drift-red-start-behind");
    const marks = Array.from(document.querySelectorAll('[data-testid^="gantt-drift-"]'));
    expect(marks.length).toBeGreaterThanOrEqual(4);
    for (const m of marks) {
      // Outlines are reserved for blocked and the critical chain. A dashed edge
      // here competed with them and said nothing of its own.
      expect(m.getAttribute("stroke")).toBe("none");
      expect(m.getAttribute("stroke-dasharray")).toBeNull();
    }
  });

  it("the un-started planned bar is a shadow, not a dashed outline", async () => {
    await renderWithPlanDrift();
    const bar = await screen.findByTestId("gantt-bar-untouched");
    expect(bar.getAttribute("stroke-dasharray")).toBeNull();
    expect(Number(bar.getAttribute("opacity"))).toBeLessThan(1);
  });
});

describe("TimelineView — a finish with no recorded start", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    vi.clearAllMocks();
  });

  it("shows the slip", async () => {
    await renderWithPlanDrift();
    const red = await screen.findByTestId("gantt-drift-red-end-noStart");
    const bar = screen.getByTestId("gantt-bar-noStart");
    expect(screen.queryByTestId("gantt-drift-red-start-noStart")).toBeNull();
    expect(screen.queryByTestId("gantt-drift-green-start-noStart")).toBeNull();
    expect(num(red, "x")).toBeGreaterThan(num(bar, "x"));
  });

  it("an item nobody has touched stays bare, however overdue", async () => {
    await renderWithPlanDrift();
    // Guard the premise: the sibling slip must be on screen, or this passes
    // simply because the lens never drew anything at all.
    await screen.findByTestId("gantt-drift-red-end-noStart");
    for (const c of ["red", "green"]) {
      for (const e of ["start", "end"]) {
        expect(screen.queryByTestId(`gantt-drift-${c}-${e}-untouched`)).toBeNull();
      }
    }
  });
});

// A milestone is a DATE, not a span, so it cannot carry striped or shadow spans.
// It drifts the only way a point can: it moves.
describe("TimelineView — milestone drift", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    vi.clearAllMocks();
  });

  const MILESTONES = [
    { ...item(1, "2026-01-20", "2026-01-20"), id: "slipped", ticketNumber: 950, actualStart: null, completedAt: "2026-01-27" },
    { ...item(2, "2026-02-10", "2026-02-10"), id: "onTime", ticketNumber: 951, actualStart: null, completedAt: "2026-02-10" },
  ];

  async function renderMilestones() {
    activeItems = MILESTONES;
    renderTimeline();
    await screen.findByText("Work Items");
  }

  it("marks where it was planned and joins it to where it landed", async () => {
    await renderMilestones();
    await screen.findByTestId("gantt-milestone-planned-slipped");
    const connector = screen.getByTestId("gantt-milestone-drift-red-slipped");
    // The connector runs from the planned date forward to the actual one.
    expect(num(connector, "x2")).toBeGreaterThan(num(connector, "x1"));
  });

  it("a milestone that landed on its date shows no drift at all", async () => {
    await renderMilestones();
    await screen.findByTestId("gantt-milestone-planned-slipped");
    expect(screen.queryByTestId("gantt-milestone-planned-onTime")).toBeNull();
    expect(screen.queryByTestId("gantt-milestone-drift-red-onTime")).toBeNull();
    expect(screen.queryByTestId("gantt-milestone-drift-green-onTime")).toBeNull();
  });
});

// The axis is built from the PLANNED dates while the bars and marks are drawn
// from the ACTUAL ones. When an item started earlier than anything was planned,
// the two disagree and the bar lands LEFT of the axis origin, where the
// outermost <svg> clips it away.
describe("TimelineView — the axis covers what is actually drawn", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    vi.clearAllMocks();
  });

  const EARLY_ITEMS = [
    {
      ...item(1, "2026-01-20", "2026-02-01"),
      id: "veryEarly",
      ticketNumber: 950,
      actualStart: "2026-01-05",
      completedAt: "2026-01-28",
    },
  ];

  async function renderEarly() {
    activeItems = EARLY_ITEMS;
    renderTimeline();
    await screen.findByText("Work Items");
  }

  it("never lays a bar out left of the axis origin", async () => {
    await renderEarly();
    const bar = await screen.findByTestId("gantt-bar-veryEarly");
    expect(num(bar, "x")).toBeGreaterThanOrEqual(0);
  });

  it("never lays a drift mark left of the axis origin", async () => {
    await renderEarly();
    const green = await screen.findByTestId("gantt-drift-green-start-veryEarly");
    expect(num(green, "x")).toBeGreaterThanOrEqual(0);
  });

  it("lays NOTHING out left of the axis origin, whatever the drift", async () => {
    activeItems = [
      { ...item(1, "2026-01-20", "2026-02-01"), id: "early", ticketNumber: 951, actualStart: "2026-01-05", completedAt: "2026-01-28" },
      { ...item(2, "2026-01-22", "2026-02-05"), id: "late", ticketNumber: 952, actualStart: "2026-01-30", completedAt: "2026-02-20" },
      { ...item(3, "2026-01-25", "2026-02-10"), id: "planOnly", ticketNumber: 953 },
    ];
    renderTimeline();
    await screen.findByText("Work Items");
    await screen.findByTestId("gantt-drift-green-start-early");

    const drawn = Array.from(
      document.querySelectorAll('[data-testid^="gantt-bar-"], [data-testid^="gantt-drift-"]'),
    );
    // Guard the premise: if the fixture stopped producing marks this would range
    // over bars alone and pass while proving nothing.
    expect(drawn.length).toBeGreaterThanOrEqual(5);
    const offscreen = drawn
      .filter((el) => Number(el.getAttribute("x")) < 0)
      .map((el) => `${el.getAttribute("data-testid")}@x=${el.getAttribute("x")}`);
    expect(offscreen).toEqual([]);
  });
});


// The Blocked lens reads BLOCKS / BLOCKED_BY edges — that part was always right.
// What was missing is that `isBlocked` only ever reached the PLANNED bar's
// stroke, so work that had actually started — which is most of what gets blocked
// — showed no outline at all, only the surrounding dimming.
describe("TimelineView — the Blocked lens outlines started work too", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  const BLOCKED_ITEMS = [
    // Underway: has an actual start, so it renders as the SOLID actual bar.
    { ...item(1, "2026-01-05", "2026-01-20"), id: "underway", ticketNumber: 960, actualStart: "2026-01-06" },
    // Untouched: renders as the planned phantom bar.
    { ...item(2, "2026-01-05", "2026-01-20"), id: "notStarted", ticketNumber: 961 },
    // The thing doing the blocking. Not itself blocked.
    { ...item(3, "2026-01-05", "2026-01-20"), id: "blocker", ticketNumber: 962 },
  ];

  async function renderBlocked() {
    activeItems = BLOCKED_ITEMS;
    activeLinks = [
      { id: "l1", type: "BLOCKS", sourceItemId: "blocker", targetItemId: "underway" },
      { id: "l2", type: "BLOCKS", sourceItemId: "blocker", targetItemId: "notStarted" },
    ];
    renderTimeline();
    await screen.findByText("Work Items");
    fireEvent.click(screen.getByRole("button", { name: /^blocked$/i }));
  }

  it("outlines a blocked item that has ALREADY STARTED", async () => {
    await renderBlocked();
    const bar = await screen.findByTestId("gantt-bar-underway");
    expect(bar.getAttribute("stroke")).toBe("var(--status-critical)");
    expect(num(bar, "stroke-width")).toBe(2.5);
  });

  it("still outlines a blocked item that has not started", async () => {
    await renderBlocked();
    const bar = await screen.findByTestId("gantt-bar-notStarted");
    expect(bar.getAttribute("stroke")).toBe("var(--status-critical)");
    expect(num(bar, "stroke-width")).toBe(2.5);
  });

  it("leaves an unblocked item's outline alone", async () => {
    await renderBlocked();
    const bar = await screen.findByTestId("gantt-bar-blocker");
    expect(bar.getAttribute("stroke")).not.toBe("var(--status-critical)");
  });
});

describe("TimelineView — lens dimming does not compound", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  it("two active lenses dim to the STRONGEST factor, not the product of both", async () => {
    activeItems = [
      { ...item(1, "2026-01-05", "2026-01-20"), id: "plain", ticketNumber: 970 },
      { ...item(2, "2026-01-05", "2026-01-20"), id: "other", ticketNumber: 971 },
      { ...item(3, "2026-01-05", "2026-01-20"), id: "bystander", ticketNumber: 972 },
    ];
    // `plain` is blocked, so the Blocked lens dims everything else by 0.35.
    // `bystander` is hovered and links to nothing, so its dependency
    // neighbourhood is itself alone and `other` sits outside it: 0.22.
    //
    // BOTH therefore apply to `other`. Multiplied that is 0.077; the strongest
    // single factor is 0.22. Hovering `plain` would NOT work — `other` blocks
    // it, so it IS in the neighbourhood and never dims. That confounded the
    // first draft of this test.
    activeLinks = [{ id: "l1", type: "BLOCKS", sourceItemId: "other", targetItemId: "plain" }];
    renderTimeline();
    await screen.findByText("Work Items");

    const bar = () => screen.getByTestId("gantt-bar-other");
    const base = Number(bar().getAttribute("opacity"));

    // Hover FIRST. The Dependencies toggle invalidates the links query, and the
    // rows do not come back inside this harness — so anything that has to be
    // queried after that click cannot be found. `hoveredItem` is component
    // state and survives the toggle, which is all the dim needs.
    fireEvent.mouseOver(screen.getByTestId("gantt-bar-bystander"));
    fireEvent.click(screen.getByRole("button", { name: /^blocked$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^dependencies$/i }));
    const dimmed = Number(bar().getAttribute("opacity"));

    expect(dimmed).toBeLessThan(base);
    expect(dimmed).toBeCloseTo(base * 0.22, 5);
    expect(dimmed).not.toBeCloseTo(base * 0.35 * 0.22, 5);
  });
});

// With the lens on, the plan is part of the thing you are pointing at. A shadow
// sits on bare canvas BESIDE the bar, so the pointer reaches it without passing
// through the bar — and it is exactly the part a user aims at to ask "how far
// off was this?". It used to be inert, so hovering it showed nothing.
describe("TimelineView — the shadow is part of the bar's hit area", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  // NOTE on what each assertion buys: jsdom does no hit-testing, so a dispatched
  // mouseOver fires even on a `pointer-events: none` element. The event proves the
  // handler is WIRED; the pointer-events assertion proves the pointer can reach
  // it at all. A test with only the former passes on a mark nobody can hover —
  // confirmed by mutation.
  it("hovering a bare-canvas shadow opens the same overlay as the bar", async () => {
    await renderWithPlanDrift();
    const shadow = await screen.findByTestId("gantt-drift-red-start-behind");
    // Scoped to the overlay, NOT to the text: the row-label column renders
    // "FSC-901" too, so a bare text probe passes before anything is hovered.
    expect(screen.queryByTestId("gantt-hover-card")).toBeNull();

    fireEvent.mouseOver(shadow);
    const card = screen.getByTestId("gantt-hover-card");
    expect(card).toHaveTextContent("FSC-901");
  });

  it("hovering the solid bar opens it too — the shadow did not steal the bar", async () => {
    await renderWithPlanDrift();
    const bar = await screen.findByTestId("gantt-bar-behind");
    fireEvent.mouseOver(bar);
    expect(screen.getByTestId("gantt-hover-card")).toHaveTextContent("FSC-901");
  });

  it("shadows take the pointer; STRIPES do not", async () => {
    await renderWithPlanDrift();
    const shadow = await screen.findByTestId("gantt-drift-red-start-behind");
    const stripe = screen.getByTestId("gantt-drift-red-end-behind");
    // The stripe lies ON the bar, which already handles hover AND click. Letting
    // it take the pointer would swallow the click that opens the ticket.
    expect(shadow.style.pointerEvents).not.toBe("none");
    expect(stripe.style.pointerEvents).toBe("none");
  });
});

describe("TimelineView — a milestone's drift is hoverable too", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  const MOVED = [
    { ...item(1, "2026-01-20", "2026-01-20"), id: "moved", ticketNumber: 960, actualStart: null, completedAt: "2026-01-27" },
  ];

  async function renderMoved() {
    activeItems = MOVED;
    renderTimeline();
    await screen.findByText("Work Items");
  }

  it("opens the overlay from the diamond where it was PLANNED", async () => {
    await renderMoved();
    const planned = await screen.findByTestId("gantt-milestone-planned-moved");
    // The pointer has to be able to REACH it — see the note above on why the
    // event alone proves nothing here.
    expect(planned.style.pointerEvents).not.toBe("none");
    expect(screen.queryByTestId("gantt-hover-card")).toBeNull();
    fireEvent.mouseOver(planned);
    expect(screen.getByTestId("gantt-hover-card")).toHaveTextContent("FSC-960");
  });

  it("gives the 2px connector a hit area as tall as the row", async () => {
    await renderMoved();
    const hit = await screen.findByTestId("gantt-milestone-drift-hit-moved");
    const visible = screen.getByTestId("gantt-milestone-drift-red-moved");
    // Widening the MARK to make it hoverable would shout louder than a milestone
    // that moved a few days deserves, so only the hit area grows.
    expect(num(hit, "stroke-width")).toBeGreaterThan(num(visible, "stroke-width"));
    expect(hit.getAttribute("stroke")).toBe("transparent");
    expect(hit.style.pointerEvents).not.toBe("none");
    fireEvent.mouseOver(hit);
    expect(screen.getByTestId("gantt-hover-card")).toHaveTextContent("FSC-960");
  });
});

// Bar geometry falls back to createdAt -> createdAt + 7 days when dates are
// missing, which draws an ordinary week-long bar out of two values nobody
// entered. On imported work that is a wall of invented plans, and it is
// indistinguishable from a real one.
describe("TimelineView — an item with no dates says so", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  const undated = (id: string, over: Record<string, unknown> = {}) => ({
    ...item(1, "2026-01-05", "2026-01-20"),
    id,
    ticketNumber: 970,
    startDate: null,
    dueDate: null,
    actualStart: null,
    completedAt: null,
    ...over,
  });

  async function renderItems(items: unknown[]) {
    activeItems = items;
    renderTimeline();
    await screen.findByText("Work Items");
  }

  it("draws a point and the words, not a week-long bar", async () => {
    await renderItems([undated("nodates")]);
    const el = await screen.findByTestId("gantt-bar-nodates");
    expect(el.getAttribute("data-undated")).toBe("true");
    // No width-bearing rect: a span is exactly what it must not imply.
    expect(el.querySelector("rect")).toBeNull();
    expect(el.querySelector("circle")).not.toBeNull();
    expect(el).toHaveTextContent("No dates");
  });

  it("a normal item is untouched by it", async () => {
    await renderItems([undated("nodates"), { ...item(2, "2026-01-05", "2026-01-20"), id: "dated", ticketNumber: 971 }]);
    const dated = await screen.findByTestId("gantt-bar-dated");
    expect(dated.getAttribute("data-undated")).toBeNull();
    expect(num(dated, "width")).toBeGreaterThan(0);
  });

  it("knowing WHEN IT FINISHED is knowing something — not undated", async () => {
    await renderItems([undated("finished", { completedAt: "2026-01-27" })]);
    const el = await screen.findByTestId("gantt-bar-finished");
    expect(el.getAttribute("data-undated")).toBeNull();
  });

  it("knowing WHEN IT STARTED is knowing something — not undated", async () => {
    await renderItems([undated("started", { actualStart: "2026-01-09" })]);
    const el = await screen.findByTestId("gantt-bar-started");
    expect(el.getAttribute("data-undated")).toBeNull();
  });

  it("still opens the overlay, so the item stays reachable", async () => {
    await renderItems([undated("nodates")]);
    const el = await screen.findByTestId("gantt-bar-nodates");
    expect(screen.queryByTestId("gantt-hover-card")).toBeNull();
    fireEvent.mouseOver(el);
    expect(screen.getByTestId("gantt-hover-card")).toHaveTextContent("FSC-970");
  });
});

// Green means "ahead of plan". That is a claim about how the work turned out,
// so it cannot be made for work that has not finished. A running item's
// remaining plan is drawn neutrally — the bar's own colour — not green.
describe("TimelineView — a running item makes no claim about its end", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  const RUNNING = [
    // Planned 05->20 Jan, began 11 Jan, still going. Well inside its plan.
    { ...item(1, "2026-01-05", "2026-01-20"), id: "running", ticketNumber: 980, actualStart: "2026-01-11", completedAt: null },
    // Same shape, but finished early. This one HAS earned its green.
    { ...item(2, "2026-01-05", "2026-01-20"), id: "finishedEarly", ticketNumber: 981, actualStart: "2026-01-11", completedAt: "2026-01-15" },
  ];

  async function renderRunning() {
    activeItems = RUNNING;
    renderTimeline();
    await screen.findByText("Work Items");
    await screen.findByTestId("gantt-bar-running");
  }

  it("draws NO green for work still in flight", async () => {
    await renderRunning();
    expect(screen.queryByTestId("gantt-drift-green-end-running")).toBeNull();
    expect(screen.queryByTestId("gantt-drift-red-end-running")).toBeNull();
  });

  it("draws the remaining plan in the bar's OWN colour instead", async () => {
    await renderRunning();
    const planned = await screen.findByTestId("gantt-planned-running");
    const bar = screen.getByTestId("gantt-bar-running");
    // Same hue as the bar, at the shadow opacity — a plan, not a verdict.
    expect(planned.getAttribute("fill")).toBe(bar.getAttribute("fill"));
    expect(Number(planned.getAttribute("opacity"))).toBeLessThan(
      Number(bar.getAttribute("opacity")),
    );
    // It starts where the BAR starts, not where the plan did: this item began
    // late, so the plan's head belongs to the red mark. The neutral span is
    // what is left of the plan after the drift has taken its share.
    expect(num(planned, "x")).toBeCloseTo(num(bar, "x"), 1);
    expect(num(planned, "width")).toBeGreaterThan(0);
    const red = screen.getByTestId("gantt-drift-red-start-running");
    expect(num(red, "x") + num(red, "width")).toBeCloseTo(num(planned, "x"), 1);
  });

  it("an OVERDUE running item overruns its plan visibly, with no red", async () => {
    // This fixture is planned for January and still running today, so the solid
    // bar runs far past the end of the planned span. That overrun is the signal
    // — no colour is claimed, because the work has not finished and "how late
    // did it end" is not yet a question with an answer.
    await renderRunning();
    const planned = screen.getByTestId("gantt-planned-running");
    const bar = screen.getByTestId("gantt-bar-running");
    expect(num(bar, "x") + num(bar, "width")).toBeGreaterThan(
      num(planned, "x") + num(planned, "width"),
    );
    expect(screen.queryByTestId("gantt-drift-red-end-running")).toBeNull();
  });

  it("a late START is still reported — that date HAS happened", async () => {
    await renderRunning();
    expect(await screen.findByTestId("gantt-drift-red-start-running")).toBeInTheDocument();
  });

  it("the moment it completes early, green appears", async () => {
    await renderRunning();
    // Positive control for the two assertions above: the same probe DOES find
    // green on a sibling that actually finished.
    expect(await screen.findByTestId("gantt-drift-green-end-finishedEarly")).toBeInTheDocument();
  });
});

// The hover card follows the same rule as the marks: "early" and "late" are
// verdicts on finished work. Reading today as an end told every in-flight
// ticket it was "31d ahead of plan" when it was simply not due yet.
describe("TimelineView — the hover card claims no verdict before the work ends", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  const card = () => screen.getByTestId("gantt-hover-card");

  async function hover(id: string, items: unknown[]) {
    activeItems = items;
    renderTimeline();
    await screen.findByText("Work Items");
    fireEvent.mouseOver(await screen.findByTestId(`gantt-bar-${id}`));
  }

  const running = (due: string, id: string) => [
    { ...item(1, "2026-01-05", due), id, ticketNumber: 990, actualStart: "2026-01-06", completedAt: null },
  ];

  it("says how long is LEFT, never how far ahead, while running", async () => {
    // Due far in the future: the old wording called this "ahead of plan".
    await hover("open", running("2099-01-01", "open"));
    expect(card()).not.toHaveTextContent(/ahead/i);
    expect(card()).not.toHaveTextContent(/early/i);
    expect(card()).toHaveTextContent(/\d+d left/);
  });

  it("says PAST DUE for an overdue item still running — a fact about today", async () => {
    await hover("late", running("2026-01-20", "late"));
    expect(card()).toHaveTextContent(/\d+d past due/);
    // Still no verdict on the finish: it has not finished.
    expect(card()).not.toHaveTextContent(/finished/i);
  });

  it("gives the verdict the moment it completes EARLY", async () => {
    await hover("early", [
      { ...item(1, "2026-01-05", "2026-01-20"), id: "early", ticketNumber: 991, actualStart: "2026-01-06", completedAt: "2026-01-15" },
    ]);
    expect(card()).toHaveTextContent(/Finished 5d early/);
  });

  it("gives the verdict the moment it completes LATE", async () => {
    await hover("slipped", [
      { ...item(1, "2026-01-05", "2026-01-20"), id: "slipped", ticketNumber: 992, actualStart: "2026-01-06", completedAt: "2026-01-27" },
    ]);
    expect(card()).toHaveTextContent(/Finished 7d late/);
  });

  it("says finished on plan when it landed exactly", async () => {
    await hover("exact", [
      { ...item(1, "2026-01-05", "2026-01-20"), id: "exact", ticketNumber: 993, actualStart: "2026-01-06", completedAt: "2026-01-20" },
    ]);
    expect(card()).toHaveTextContent(/Finished on plan/);
  });
});

// USMCPO-110: the lens chips and the hover card's status text use the readable
// inks (--danger, the -text tokens), not the fill colours.
describe("TimelineView — status text colours (USMCPO-110)", () => {
  afterEach(() => {
    cleanup();
    activeItems = ITEMS;
    activeLinks = [];
    vi.clearAllMocks();
  });

  it("an active lens chip: the two red lenses read in --danger, Hide done in the green text ink", async () => {
    renderTimeline();
    await screen.findByText("Work Items");
    const chip = (name: string) => {
      const b = screen.getByRole("button", { name });
      if (b.getAttribute("aria-pressed") !== "true") fireEvent.click(b);
      return screen.getByRole("button", { name }) as HTMLElement;
    };
    for (const [name, ink] of [
      ["Critical path", "var(--danger)"],
      ["Blocked", "var(--danger)"],
      ["Hide done", "var(--status-done-text)"],
    ] as const) {
      const b = chip(name);
      expect([name, b.style.color, b.style.backgroundColor]).toEqual([name, ink, `color-mix(in srgb, ${ink} 12%, transparent)`]);
    }
  });

  it("the Dependencies lens chip: the blue text ink on its own sky tint and border (USMCPO-114)", async () => {
    renderTimeline();
    await screen.findByText("Work Items");
    const b = screen.getByRole("button", { name: "Dependencies" });
    if (b.getAttribute("aria-pressed") !== "true") fireEvent.click(b);
    const on = screen.getByRole("button", { name: "Dependencies" }) as HTMLElement;
    // jsdom writes the literal #0ea5e9 back as rgb().
    expect([on.style.color, on.style.backgroundColor, on.style.borderColor]).toEqual([
      "var(--status-progress-text)",
      "color-mix(in srgb, rgb(14, 165, 233) 12%, transparent)",
      "rgb(14, 165, 233)",
    ]);
  });

  async function hover(items: unknown[], id: string) {
    activeItems = items;
    renderTimeline();
    await screen.findByText("Work Items");
    fireEvent.mouseOver(await screen.findByTestId(`gantt-bar-${id}`));
    return screen.getByTestId("gantt-hover-card");
  }

  it("the hover card's Enabler label is the review text ink on the enabler tint", async () => {
    const card = await hover([{ ...item(1, "2026-01-05", "2026-01-20"), id: "en", workCategory: "ENABLER" }], "en");
    const label = [...card.querySelectorAll("span")].find((s) => s.textContent?.trim() === "Enabler") as HTMLElement;
    expect(label.className).toMatch(/(^|\s)text-\[var\(--status-review-text\)\](\s|$)/);
    expect(label.className).toMatch(/(^|\s)bg-\[var\(--type-enabler\)\]\/15(\s|$)/);
  });

  it("'Finished Nd late' is --danger and 'Started Nd late' the amber text ink", async () => {
    const card = await hover(
      [{ ...item(1, "2026-01-05", "2026-01-20"), id: "late", actualStart: "2026-01-08", completedAt: "2026-01-24" }],
      "late",
    );
    const line = (re: RegExp) => [...card.querySelectorAll("p")].find((p) => re.test(p.textContent ?? "")) as HTMLElement;
    expect(line(/Finished \d+d late/).className).toMatch(/(^|\s)text-danger(\s|$)/);
    expect(line(/Started \d+d late/).className).toMatch(/(^|\s)text-\[var\(--status-blocked-text\)\](\s|$)/);
  });
});
