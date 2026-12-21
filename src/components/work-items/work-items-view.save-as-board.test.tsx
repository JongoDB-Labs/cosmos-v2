// @vitest-environment jsdom
//
// "Save as board" lives in the Issues TOOLBAR, beside "Save filter" — not in
// the results header, where it used to be.
//
// Two things were wrong with the old placement, and this file pins both:
//
//   1. it sat inside the `rows.length > 0` branch, so a filter matching
//      nothing RIGHT NOW could not be turned into a board at all — though a
//      board is a live view over the query and an empty one is valid;
//   2. it sat below the query bar in a muted count row, nowhere near the
//      control that builds the filter.
//
// Every test here renders with ZERO matching rows, which is exactly the state
// the old code showed no button in.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
}

let params = new URLSearchParams();
const routerReplace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: routerReplace, refresh: vi.fn() }),
  useSearchParams: () => params,
  usePathname: () => "/acme/work-items",
}));
vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
vi.mock("next/dynamic", () => ({ default: () => () => <textarea aria-label="Query" /> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));
vi.mock("@/components/work-items/create-work-item-dialog", () => ({ CreateWorkItemDialog: () => null }));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));

// Stand in for the dialog and record what it was handed, so the seeded name is
// observable without driving the real form.
const seen = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock("@/components/work-items/save-as-board-dialog", () => ({
  SaveAsBoardDialog: (props: Record<string, unknown>) => {
    seen.props = props;
    return props.open ? <div data-testid="board-dialog" /> : null;
  },
}));

const can = vi.fn(() => true);
vi.mock("@/components/providers/permissions-provider", async (importActual) => {
  const actual = await importActual<typeof import("@/components/providers/permissions-provider")>();
  return { ...actual, usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "MEMBER", permissions: 0n, can }) };
});
vi.mock("@/lib/query/json-fetcher", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn() };
});

import { WorkItemsView } from "./work-items-view";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";
import { Permission } from "@/lib/rbac/permissions";
import { noteNavigationStart } from "@/lib/nav/pending-navigation";

/** Forget any navigation a test started: one to the current page never counts as leaving. */
const resetNavigation = () => noteNavigationStart(window.location.href);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };
const FACETS = {
  projects: [{ id: "p1", key: "ENG", name: "Engineering", archived: false, sector: null }],
  types: [], statuses: [], statusesByProject: {}, members: [], labels: [], intervals: [], managedProjectIds: [],
};

/** Zero matching rows throughout: the state the old button vanished in. */
function serve(cqlOn = true) {
  vi.mocked(jsonFetch).mockImplementation((async (url: string) => {
    if (url.endsWith("/facets")) return FACETS;
    if (url.endsWith("/query-language")) return { enabled: cqlOn, canManage: false };
    if (url.endsWith("/cql/schema")) return SCHEMA;
    if (url.endsWith("/cql/validate")) return { valid: true, query: { v: 1, where: null }, diagnostics: [] };
    if (url.includes("/cql/suggest")) return { items: [] };
    if (url.includes("/search")) return { data: [], total: 0 };
    if (url.endsWith("/saved-views")) return [];
    return [];
  }) as never);
}

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WorkItemsView orgId="o1" orgSlug="acme" />
    </QueryClientProvider>,
  );
}

const boardButton = () => screen.queryByRole("button", { name: /Save as board/i });

beforeEach(() => {
  params = new URLSearchParams();
  resetNavigation();
  seen.props = null;
  can.mockImplementation(() => true);
  serve();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetNavigation();
});

describe("Issues — Save as board placement", () => {
  it("is offered even though NOTHING matches (the old header button was not)", async () => {
    renderView();
    // The empty state really is on screen — so this is the zero-row branch.
    await screen.findByText("No work items yet");
    await waitFor(() => expect(boardButton()).not.toBeNull());
  });

  it("sits in the same toolbar row as Save filter", async () => {
    renderView();
    // "Save filter" only exists once cqlOn has resolved, which is strictly
    // later than the facets that reveal the board button — so wait on the LATER
    // of the two or this races and reports a missing sibling.
    const saveFilter = await screen.findByRole("button", { name: "Save filter" });
    expect(boardButton()).not.toBeNull();
    expect(boardButton()!.parentElement).toBe(saveFilter.parentElement);
  });

  it("is offered with the legacy filter bar too (CQL off)", async () => {
    serve(false);
    renderView();
    // Wait for something only the LEGACY bar renders, so "no Save filter"
    // below cannot pass merely because cqlOn had not resolved yet.
    await screen.findByLabelText("Saved views");
    // The board button waits on the facets, which can land after the legacy
    // bar: wait for it rather than assert on the same tick.
    await waitFor(() => expect(boardButton()).not.toBeNull());
    expect(screen.queryByRole("button", { name: "Save filter" })).toBeNull();
    // And the CQL schema was never even asked for.
    expect(vi.mocked(jsonFetch).mock.calls.some((c) => String(c[0]).endsWith("/cql/schema"))).toBe(false);
  });

  it("opens the dialog with NO seeded name (the Saved menu seeds; the toolbar must not inherit it)", async () => {
    renderView();
    await waitFor(() => expect(boardButton()).not.toBeNull());
    await userEvent.click(boardButton()!);
    await screen.findByTestId("board-dialog");
    expect(seen.props!.defaultName).toBe("");
  });

  it("control: no board-create permission and no managed project → no button", async () => {
    can.mockImplementation(((p: unknown) => p !== Permission.BOARD_CREATE) as never);
    renderView();
    await screen.findByText("No work items yet");
    // Positive control: wait until the toolbar is fully settled (Save filter
    // is the last of these to appear), so "no board button" is a real absence
    // and not a snapshot taken too early.
    await screen.findByRole("button", { name: "Save filter" });
    expect(boardButton()).toBeNull();
  });
  // jsdom has no layout engine, so the overflow itself cannot be measured here.
  // The class IS the invariant: every control in this row is a Button, and
  // buttonVariants carries `shrink-0 whitespace-nowrap`, so without flex-wrap
  // the row overflows its container instead of reflowing — and with
  // justify-end the overflow leaves by the START edge, hiding the leftmost
  // controls. Asserting the class is narrow, and it is the thing that breaks.
  it("the toolbar row can wrap, so a sixth control cannot push the others off-screen", async () => {
    renderView();
    const saveFilter = await screen.findByRole("button", { name: "Save filter" });
    const row = saveFilter.parentElement!;
    expect(row.className).toContain("flex-wrap");
    expect(row.className).toContain("justify-end");
    // Control: this is really the row under test — it holds both controls.
    expect(row.contains(boardButton()!)).toBe(true);
  });
});

/**
 * The other way "Save as board" disappears: the facets request fails.
 *
 * Both it and "New item" are gated on `facets.projects.length > 0`, so a failed
 * facets load removes them — while the CQL query bar, built from the static
 * field registry, renders perfectly. The page therefore looks whole and simply
 * has no way to save a board, which from outside is identical to the feature not
 * existing. The legacy filter bar surfaced this; the CQL bar said nothing.
 */
describe("Issues — when filter options fail to load, the page says so", () => {
  function serveWithBrokenFacets() {
    vi.mocked(jsonFetch).mockImplementation((async (url: string) => {
      if (url.endsWith("/facets")) throw new Error("facets 500");
      if (url.endsWith("/query-language")) return { enabled: true, canManage: false };
      if (url.endsWith("/cql/schema")) return SCHEMA;
      if (url.endsWith("/cql/validate")) return { valid: true, query: { v: 1, where: null }, diagnostics: [] };
      if (url.includes("/cql/suggest")) return { items: [] };
      if (url.includes("/search")) return { data: [], total: 0 };
      if (url.endsWith("/saved-views")) return [];
      return [];
    }) as never);
  }

  it("names the controls it costs, instead of dropping them silently", async () => {
    serveWithBrokenFacets();
    renderView();

    const msg = await screen.findByText(/Couldn't load filter options/i);
    expect(msg.textContent).toMatch(/New item/);
    expect(msg.textContent).toMatch(/Save as board/);
    // And it is honest that the query itself still works.
    expect(msg.textContent).toMatch(/query still runs/i);
  });

  it("the board button really is gone in that state — the notice is the only signal", async () => {
    serveWithBrokenFacets();
    renderView();

    await screen.findByText(/Couldn't load filter options/i);
    expect(boardButton()).toBeNull();
  });

  it("offers a retry that re-requests the facets", async () => {
    serveWithBrokenFacets();
    renderView();

    await screen.findByText(/Couldn't load filter options/i);
    const before = vi.mocked(jsonFetch).mock.calls.filter(([u]) => String(u).endsWith("/facets")).length;
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        vi.mocked(jsonFetch).mock.calls.filter(([u]) => String(u).endsWith("/facets")).length,
      ).toBeGreaterThan(before),
    );
  });

  it("says nothing at all when the facets load fine", async () => {
    serve();
    renderView();

    await screen.findByRole("button", { name: "Save filter" });
    expect(screen.queryByText(/Couldn't load filter options/i)).toBeNull();
  });
});

/**
 * Where a control SITS, relative to the thing it acts on.
 *
 * 2.505.0 made "Save as board" exist in every state, which the block above
 * pins. It did not make it findable: it landed in a right-aligned row of six
 * identically-styled outline buttons ABOVE the query bar, mixed in with
 * controls that do something else entirely. Reported again, with a screenshot,
 * as the buttons being present but not noticed.
 *
 * The split this pins is semantic, not cosmetic:
 *   - ABOVE the query bar live the INPUTS — the Saved menu, and the Watching
 *     and Archived quick-filters. They change WHICH items you are looking at.
 *   - BELOW the query bar live the ACTIONS on what you just built — Save
 *     filter, Save as board, Export CSV. They act on the query as it stands.
 *
 * Direction matters, so each assertion has its opposite as a control: proving
 * a button FOLLOWS the editor is worthless unless something else is shown to
 * PRECEDE it.
 */
const follows = (a: Element, b: Element) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("Issues — query actions sit with the query", () => {
  // Anchor on "Add filter" rather than the CQL textarea: the editor only
  // renders in text mode, and this harness (like the default) is in builder
  // mode, so a textarea anchor silently fails to find anything.
  const queryBar = () => screen.getByRole("combobox", { name: "Add filter" });

  it("puts Save filter, Save as board and Export CSV BELOW the query bar", async () => {
    renderView();
    const saveFilter = await screen.findByRole("button", { name: "Save filter" });

    expect(follows(queryBar(), saveFilter)).toBe(true);
    expect(follows(queryBar(), boardButton()!)).toBe(true);
    expect(follows(queryBar(), screen.getByRole("link", { name: /Export CSV/i }))).toBe(true);
  });

  it("control: the quick-filters stay ABOVE it, so the check above has a direction", async () => {
    renderView();
    await screen.findByRole("button", { name: "Save filter" });

    // Same comparison, opposite expectation — if `follows` were broken, or the
    // query bar were last in the DOM, both of these could not hold at once.
    expect(follows(queryBar(), screen.getByRole("button", { name: /Watching/i }))).toBe(false);
    expect(follows(queryBar(), screen.getByRole("button", { name: /Archived/i }))).toBe(false);
  });

  it("groups the three of them in one row", async () => {
    renderView();
    const saveFilter = await screen.findByRole("button", { name: "Save filter" });
    const row = saveFilter.parentElement!;

    expect(boardButton()!.parentElement).toBe(row);
    expect(screen.getByRole("link", { name: /Export CSV/i }).parentElement).toBe(row);
    // Same overflow invariant as the row it came from: these are Buttons, and
    // buttonVariants carries `shrink-0 whitespace-nowrap`, so without
    // flex-wrap the row overflows rather than reflowing.
    expect(row.className).toContain("flex-wrap");
  });

  it("offers 'New work item' on an org with no issues at all", async () => {
    // The first-run dead end: the results header held the ONLY "New work item"
    // button on the page and rendered only when `rows.length > 0`, while the
    // empty state offers "Clear filters" and nothing else — and not even that
    // unless a filter is active. A brand-new org therefore saw "No issues yet"
    // with no way to create the first one from this page.
    renderView();
    await screen.findByText("No work items yet");
    await waitFor(() => expect(screen.queryByRole("button", { name: /New work item/i })).not.toBeNull());
  });

  it("control: no create permission → still no New work item button", async () => {
    can.mockImplementation(((p: unknown) => p !== Permission.ITEM_CREATE) as never);
    renderView();
    await screen.findByText("No work items yet");
    await screen.findByRole("button", { name: "Save filter" });
    expect(screen.queryByRole("button", { name: /New work item/i })).toBeNull();
  });
});

/**
 * The third door: `/work-items?filter=<id>&saveBoard=1`.
 *
 * "How do I save a filter as a board?" has now been asked three times about a
 * shipped feature, because both existing doors are on this page — a toolbar
 * button acting on the query bar, and an action inside the saved-filters
 * dropdown. The project's "Filters" tab, where someone looking at their filters
 * actually is, listed them with no actions at all.
 *
 * That tab now links here rather than growing its own copy of the dialog, its
 * CQL validation and its project gating. So this deep link has to do exactly
 * what picking "Save as board…" in the dropdown does: run the filter, open the
 * dialog, and seed the new board's name from the filter it came from.
 */
describe("Issues — the ?saveBoard=1 deep link", () => {
  const FILTER = { id: "f1", name: "Blocked this sprint", cql: "status = Blocked", visibility: "PRIVATE", mine: true, canEdit: true, canDelete: true, ownerName: "Dana" };

  function serveWithFilter() {
    serve();
    const base = vi.mocked(jsonFetch).getMockImplementation()!;
    vi.mocked(jsonFetch).mockImplementation((async (url: string, ...rest: unknown[]) => {
      if (url.endsWith("/saved-views/f1")) return FILTER;
      return (base as (u: string, ...r: unknown[]) => unknown)(url, ...rest);
    }) as never);
  }

  it("opens the board dialog", async () => {
    params = new URLSearchParams("filter=f1&saveBoard=1");
    serveWithFilter();
    renderView();
    expect(await screen.findByTestId("board-dialog")).toBeTruthy();
  });

  it("seeds the board's name from the filter, as the dropdown action does", async () => {
    params = new URLSearchParams("filter=f1&saveBoard=1");
    serveWithFilter();
    renderView();
    await screen.findByTestId("board-dialog");
    expect(seen.props!.defaultName).toBe("Blocked this sprint");
  });

  it("control: the same filter WITHOUT the param does not open the dialog", async () => {
    // Otherwise this suite would pass against a page that opens the dialog for
    // any ?filter= link — which would ambush anyone following a shared filter.
    params = new URLSearchParams("filter=f1");
    serveWithFilter();
    renderView();
    await screen.findByRole("button", { name: "Save filter" });
    expect(screen.queryByTestId("board-dialog")).toBeNull();
  });

  // USMCPO-85: while a click to another page waits for the server, the strip's
  // router.replace would throw that click away. So the link waits.
  it("waits while a move to another page is pending: no dialog, no address write", async () => {
    params = new URLSearchParams("filter=f1&saveBoard=1");
    serveWithFilter();
    noteNavigationStart("/acme/inbox");
    renderView();
    await screen.findByRole("button", { name: "Save filter" });
    await waitFor(() =>
      expect(vi.mocked(jsonFetch).mock.calls.some((c) => String(c[0]).endsWith("/saved-views/f1"))).toBe(true),
    );
    await sleep(700);
    expect(screen.queryByTestId("board-dialog")).toBeNull();
    expect(routerReplace).not.toHaveBeenCalled();

    resetNavigation(); // the move is cancelled
    expect(await screen.findByTestId("board-dialog")).toBeTruthy();
    expect(routerReplace).toHaveBeenCalled();
  });

  it("control: no board-create permission → the deep link opens nothing", async () => {
    can.mockImplementation(((p: unknown) => p !== Permission.BOARD_CREATE) as never);
    params = new URLSearchParams("filter=f1&saveBoard=1");
    serveWithFilter();
    renderView();
    await screen.findByRole("button", { name: "Save filter" });
    expect(screen.queryByTestId("board-dialog")).toBeNull();
  });
});
