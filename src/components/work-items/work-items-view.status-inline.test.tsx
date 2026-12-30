// @vitest-environment jsdom
// COSMOS-30 — quick inline field edits on the org-wide Issues list. Priority and
// assignee were already click-to-edit; STATUS was a read-only badge, so changing
// a ticket's status meant jumping to its board. This locks the new behavior:
//
//   - clicking a row's Status cell opens an inline picker (no navigation),
//   - the options are scoped to THAT item's project (a cross-project union would
//     offer lanes the item's own board doesn't have — an invalid transition the
//     work-item PUT can't reject), and
//   - picking a lane persists it via PUT { columnKey } to the item's project.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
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
for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
  if (!Element.prototype[m]) {
    // @ts-expect-error — no-op pointer-capture stubs for jsdom
    Element.prototype[m] = () => {};
  }
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
  usePathname: () => "/acme/work-items",
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));

// Sibling toolbar/dialog children each load their own data and aren't relevant
// to inline status editing — stub them out so their fetches don't add noise.
vi.mock("@/components/work-items/saved-views-picker", () => ({ SavedViewsPicker: () => null }));
vi.mock("@/components/work-items/save-as-board-dialog", () => ({ SaveAsBoardDialog: () => null }));
vi.mock("@/components/work-items/create-work-item-dialog", () => ({ CreateWorkItemDialog: () => null }));
// The Issues page now opens the SAME full editing sheet the boards use, so
// these inline-edit tests stub that instead of the retired read-only sheet.
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));

// Grant ITEM_UPDATE (and everything else) so the inline editors render; keep the
// real `Permission` bitfield the component imports.
vi.mock("@/components/providers/permissions-provider", async (importActual) => {
  const actual =
    await importActual<typeof import("@/components/providers/permissions-provider")>();
  return {
    ...actual,
    usePermissions: () => ({
      orgId: "o1",
      orgSlug: "acme",
      role: "ADMIN",
      permissions: 0n,
      can: () => true,
    }),
  };
});

vi.mock("@/lib/query/json-fetcher", () => ({ jsonFetch: vi.fn() }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WorkItemsView } from "./work-items-view";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { PLAIN_ROW, expectedHighlightedRow, rowHighlightStyle } from "@/lib/work-items/highlight-row.testkit";

const FACETS = {
  projects: [
    { id: "p1", key: "ENG", name: "Engineering", archived: false },
    { id: "p2", key: "OPS", name: "Operations", archived: false },
  ],
  types: [{ id: "t1", key: "TASK", name: "Task", icon: null, color: null }],
  statuses: [
    { key: "todo", name: "To Do", category: "TODO" },
    { key: "in_progress", name: "In Progress", category: "IN_PROGRESS" },
    { key: "done", name: "Done", category: "DONE" },
    { key: "triage", name: "Triage", category: "TODO" },
  ],
  statusesByProject: {
    p1: [
      { key: "todo", name: "To Do", category: "TODO" },
      { key: "in_progress", name: "In Progress", category: "IN_PROGRESS" },
      { key: "done", name: "Done", category: "DONE" },
    ],
    // A lane unique to the OTHER project — it must NOT appear for an ENG item.
    p2: [{ key: "triage", name: "Triage", category: "TODO" }],
  },
  members: [{ id: "u1", displayName: "Ada Lovelace", avatarUrl: null }],
  labels: [],
  intervals: [],
  managedProjectIds: [],
};

const ROW = {
  id: "w1",
  ticketNumber: 1,
  ticketKey: "ENG-1",
  title: "Wire up the widget",
  columnKey: "todo",
  priority: "MEDIUM" as const,
  type: { id: "t1", key: "TASK", name: "Task", icon: null, color: null },
  project: { id: "p1", key: "ENG", name: "Engineering" },
  assignee: null,
  assignees: [],
  parent: null,
  intervalId: null,
  storyPoints: null,
  tags: [],
  startDate: null,
  dueDate: null,
  completedAt: null,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

function wire() {
  vi.mocked(jsonFetch).mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/work-items/facets")) return Promise.resolve(FACETS);
    if (url.includes("/work-items/search")) {
      return Promise.resolve({ data: [ROW], total: 1 });
    }
    // The saved-views picker (a sibling in the toolbar) loads its own list.
    if (url.includes("/saved-views")) return Promise.resolve([]);
    // The inline PUT (and any other write) resolves OK.
    return Promise.resolve({});
  });
}

function renderView() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <WorkItemsView orgId="o1" orgSlug="acme" />
    </QueryClientProvider>,
  );
}

/** The parsed body of the inline quick-edit PUT for w1, or null if it never fired. */
function itemPutBody() {
  const call = vi
    .mocked(jsonFetch)
    .mock.calls.find(
      ([url, init]) =>
        String(url).includes("/projects/p1/work-items/w1") &&
        (init as RequestInit | undefined)?.method === "PUT",
    );
  if (!call) return null;
  const body = (call[1] as RequestInit).body;
  return typeof body === "string" ? JSON.parse(body) : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  wire();
});
afterEach(cleanup);

describe("WorkItemsView — inline status edit (COSMOS-30)", () => {
  it("opens a project-scoped status picker and persists the pick via columnKey", async () => {
    renderView();

    // Row loaded.
    await screen.findByText("ENG-1");

    // The Status cell is now an inline editor, not a plain badge.
    const trigger = screen.getByRole("button", { name: /change status$/i });
    fireEvent.click(trigger);

    // Options are scoped to ENG's board: its lanes appear…
    const inProgress = await screen.findByRole("menuitem", { name: "In Progress" });
    expect(screen.getByRole("menuitem", { name: "To Do" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Done" })).toBeInTheDocument();
    // …but a lane that only exists on the OTHER project's board does not, so a
    // user can't pick an invalid transition for this item.
    expect(screen.queryByRole("menuitem", { name: "Triage" })).not.toBeInTheDocument();

    // Pick a new lane — it persists to the item's own project via columnKey.
    fireEvent.click(inProgress);

    await waitFor(() => expect(itemPutBody()).toEqual({ columnKey: "in_progress" }));
  });

  it("does not re-persist when the current status is re-selected", async () => {
    renderView();
    await screen.findByText("ENG-1");

    fireEvent.click(screen.getByRole("button", { name: /change status$/i }));
    // Re-pick the lane the item is already in.
    fireEvent.click(await screen.findByRole("menuitem", { name: "To Do" }));

    // No-op: the cell short-circuits when the value is unchanged.
    await new Promise((r) => setTimeout(r, 0));
    expect(itemPutBody()).toBeNull();
  });
});

// The same inline-edit pattern (AC: "extensible to other fields such as assignee
// and priority") already applies to the Priority and Assignee cells. Status was
// the only field locked by a test; these cover the other two so a regression of
// either quick-edit is caught (COSMOS-30).
describe("WorkItemsView — inline priority & assignee edit (COSMOS-30)", () => {
  it("opens a priority picker and persists the pick", async () => {
    renderView();
    await screen.findByText("ENG-1");

    // The Priority cell is an inline editor, not a plain badge.
    fireEvent.click(screen.getByRole("button", { name: /change priority$/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "High" }));

    await waitFor(() => expect(itemPutBody()).toEqual({ priority: "HIGH" }));
  });

  it("does not re-persist when the current priority is re-selected", async () => {
    renderView();
    await screen.findByText("ENG-1");

    fireEvent.click(screen.getByRole("button", { name: /change priority$/i }));
    // The row is already MEDIUM — re-picking it must be a no-op.
    fireEvent.click(await screen.findByRole("menuitem", { name: "Medium" }));

    await new Promise((r) => setTimeout(r, 0));
    expect(itemPutBody()).toBeNull();
  });

  it("opens an assignee picker and persists the pick via assigneeId", async () => {
    renderView();
    await screen.findByText("ENG-1");

    // The Assignee cell is editable once the org has members to pick from.
    fireEvent.click(screen.getByRole("button", { name: /change assignee$/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Ada Lovelace" }));

    await waitFor(() => expect(itemPutBody()).toEqual({ assigneeId: "u1" }));
  });

  it("does not re-persist when the item is already unassigned and Unassigned is re-selected", async () => {
    renderView();
    await screen.findByText("ENG-1");

    fireEvent.click(screen.getByRole("button", { name: /change assignee$/i }));
    // The row starts unassigned — re-picking "Unassigned" must be a no-op.
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unassigned" }));

    await new Promise((r) => setTimeout(r, 0));
    expect(itemPutBody()).toBeNull();
  });
});

// WCAG 2.5.3 Label in Name: the trigger used to be aria-labelled "Change
// status" over a "To Do" badge, so its name hid the value it shows (axe
// label-content-name-mismatch, 3 per row on the real page) and a screen reader
// never heard the current status. The name must CONTAIN what the cell shows.
describe("WorkItemsView — inline-edit triggers are named by what they show (WCAG 2.5.3)", () => {
  /** Lowercase letters and digits only, so spacing and punctuation don't matter. */
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

  it.each([
    ["status", "To Do"],
    ["priority", "MEDIUM"],
    ["assignee", "Unassigned"],
  ])("the %s trigger's name holds its visible value %j, then the action", async (field, shown) => {
    renderView();
    await screen.findByText("ENG-1");

    let name = "";
    const trigger = screen.getByRole("button", {
      name: (computed) => {
        if (!new RegExp(`change ${field}$`, "i").test(computed)) return false;
        name = computed;
        return true;
      },
    });
    // What a sighted user sees: the cell's text without the screen-reader-only part.
    const visible = Array.from(trigger.childNodes)
      .filter((n) => !(n instanceof HTMLElement && n.classList.contains("sr-only")))
      .map((n) => n.textContent ?? "")
      .join("");
    // Positive control: the visible text is the value we expect, so the
    // containment check below is about a real value, not an empty string.
    expect(squash(visible)).toBe(squash(shown));
    expect(squash(name)).toContain(squash(visible));
    expect(squash(name).startsWith(squash(shown))).toBe(true);
  });
});

// "To Do , change status": the value sat in a Badge (`inline-flex`) and the
// action in a separate sr-only span, and a name computed from content puts a
// space around every child that is not `display: inline`. So the comma was
// spoken after a pause, as its own word. jsdom loads no Tailwind, so the badge
// is plain inline here and the old markup read correctly; the two utility rules
// the cell's content really uses are supplied below so the test sees what the
// browser sees.
describe("WorkItemsView — an inline-edit trigger's name is one run of words", () => {
  let style: HTMLStyleElement;
  beforeEach(() => {
    style = document.createElement("style");
    style.textContent = ".inline-flex { display: inline-flex; } .flex { display: flex; }";
    document.head.appendChild(style);
  });
  afterEach(() => style.remove());

  /** The trigger whose name ends with `change <field>`, and that name. */
  function trigger(field: string) {
    let name = "";
    const el = screen.getByRole("button", {
      name: (computed) => {
        if (!computed.endsWith(`change ${field}`)) return false;
        name = computed;
        return true;
      },
    });
    return { el, name };
  }

  it.each([
    ["status", "To Do, change status"],
    ["priority", "MEDIUM, change priority"],
    ["assignee", "Unassigned, change assignee"],
  ])("the %s trigger is named %j", async (field, expected) => {
    renderView();
    await screen.findByText("ENG-1");
    const { el, name } = trigger(field);
    if (field !== "assignee") {
      // Positive control: the badge really is inline-flex here, so the old
      // markup's stray space would show up in this name.
      const badge = Array.from(el.querySelectorAll("span")).find((s) => s.className.includes("inline-flex"));
      expect(badge && getComputedStyle(badge).display).toBe("inline-flex");
    }
    expect(name).toBe(expected);
  });

  it("an assigned row's trigger says the person's name, not their avatar initial", async () => {
    const ada = { id: "u1", displayName: "Ada Lovelace", avatarUrl: null };
    vi.mocked(jsonFetch).mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/work-items/facets")) return Promise.resolve(FACETS);
      if (url.includes("/work-items/search")) {
        return Promise.resolve({ data: [{ ...ROW, assignee: ada, assignees: [ada] }], total: 1 });
      }
      if (url.includes("/saved-views")) return Promise.resolve([]);
      return Promise.resolve({});
    });
    renderView();
    await screen.findByText("ENG-1");
    const { el, name } = trigger("assignee");
    // Positive control: the cell shows the initial as well as the name.
    expect(el.textContent).toContain("A");
    expect(el.querySelector('[data-slot="avatar-fallback"]')?.textContent).toBe("A");
    expect(name).toBe("Ada Lovelace, change assignee");
  });
});

// USMCPO-117 C, D: a highlighted row's wash changes what reads well on it. The
// view must hand the row style to the table (no test-supplied rowStyle here:
// this is the Issues view's own wiring), and the two cells that would put a
// tint or the accent colour on the wash read the row's tokens instead.
describe("WorkItemsView — highlighted rows (USMCPO-117)", () => {
  const PLAIN = { ...ROW, id: "w2", ticketNumber: 2, ticketKey: "ENG-2", title: "Plain row", highlight: null };
  beforeEach(() => {
    vi.mocked(jsonFetch).mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/work-items/facets")) return Promise.resolve(FACETS);
      if (url.includes("/work-items/search")) {
        return Promise.resolve({ data: [{ ...ROW, highlight: "RED" }, PLAIN], total: 2 });
      }
      if (url.includes("/saved-views")) return Promise.resolve([]);
      return Promise.resolve({});
    });
  });

  it("the highlighted row carries the wash and the row tokens; a plain row carries none", async () => {
    renderView();
    const key = await screen.findByText("ENG-1");
    const row = key.closest("tr");
    const plain = screen.getByText("ENG-2").closest("tr");
    expect(row).not.toBeNull();
    expect(plain).not.toBeNull();
    expect(rowHighlightStyle(row!)).toEqual(expectedHighlightedRow("RED"));
    expect(rowHighlightStyle(plain!)).toEqual(PLAIN_ROW);
  });

  it("the inline-edit button's hover fill and the Key column read the row tokens", async () => {
    renderView();
    const key = await screen.findByText("ENG-1");
    const classes = (el: Element) => el.className.split(/\s+/);
    expect(classes(key)).toContain("text-[var(--row-accent-text,var(--primary))]");
    expect(classes(key)).not.toContain("text-[var(--primary)]");
    const buttons = screen.getAllByRole("button", { name: /change (status|priority|assignee)$/i });
    // Positive control: both rows' three inline editors are here.
    expect(buttons.length).toBe(6);
    for (const b of buttons) {
      expect(classes(b)).toContain("hover:bg-[var(--row-hover-tint,var(--primary-tint))]");
      expect(classes(b)).not.toContain("hover:bg-[var(--primary-tint)]");
    }
  });
});

// USMCPO-117 B: "updating…" shows only while a refetch is in flight, so it is
// checked in the source. It is grey already; a fade on top took it under 4.5:1.
describe("WorkItemsView — the count bar's \"updating…\" is not faded (USMCPO-117)", () => {
  it("the line that renders it has no opacity class", () => {
    const src = readFileSync(join(process.cwd(), "src/components/work-items/work-items-view.tsx"), "utf8");
    const lines = src.split("\n").filter((l) => l.includes("updating…") && !/^\s*(\/\/|\*|\{\/\*)/.test(l));
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatch(/<span\b/);
    expect(lines[0]).not.toMatch(/opacity-|\/\d+\b/);
  });
});
