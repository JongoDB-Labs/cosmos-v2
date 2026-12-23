// @vitest-environment jsdom
//
// The Issues query bar: the Filters chips and the search box edit the one
// query text, CQL runs what's typed, and Filters refuses (with a reason) a query
// chips can't show instead of rewriting it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import userEvent from "@testing-library/user-event";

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

// CodeMirror is the editor's business (and e2e's); here CQL is a stand-in
// that exposes the same contract: value, onChange, onRun.
vi.mock("next/dynamic", () => ({
  default: () =>
    function Editor(p: { value: string; onChange: (v: string) => void; onRun: (v: string) => void }) {
      return (
        <textarea
          aria-label="Query"
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && p.onRun((e.target as HTMLTextAreaElement).value)}
        />
      );
    },
}));
vi.mock("@/lib/query/json-fetcher", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn(async () => ({ items: [] })) };
});

import { QueryBuilder } from "./query-builder";
import { jsonFetch, FetchError } from "@/lib/query/json-fetcher";
import { FIELDS } from "@/lib/query/fields";
import { lineCol } from "@/lib/query/errors";
import { parseCql } from "@/lib/query/parser";
import { typecheck } from "@/lib/query/typecheck";
import { FUNCTIONS } from "@/lib/query/functions";
import type { CqlClientSchema, QueryMode } from "./use-cql";

const SCHEMA = {
  version: 1,
  fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })),
  customFields: [],
  functions: [...FUNCTIONS],
} as CqlClientSchema;

const onCqlChange = vi.fn();
const onModeChange = vi.fn();
const onRunFilter = vi.fn();

type Extra = { savedFilters?: { id: string; name: string }[] };

function Harness({ initial, mode = null, savedFilters }: { initial: string; mode?: QueryMode | null } & Extra) {
  const [cql, setCql] = useState(initial);
  return (
    <QueryBuilder
      orgId="o1"
      schema={SCHEMA}
      cql={cql}
      onCqlChange={(t) => {
        onCqlChange(t);
        setCql(t);
      }}
      mode={mode}
      onModeChange={onModeChange}
      savedFilters={savedFilters}
      onRunFilter={savedFilters ? onRunFilter : undefined}
    />
  );
}

function renderBar(initial: string, mode: QueryMode | null = null, extra: Extra = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Harness initial={initial} mode={mode} {...extra} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    /* none */
  }
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("QueryBuilder — Filters", () => {
  it("shows one chip per clause, and the free text in the search box", () => {
    renderBar('assignee = me AND priority IN (HIGH, CRITICAL) AND text ~ "login"');
    expect(screen.getByRole("button", { name: "Filters" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("group", { name: "Filter: Assignee" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Filter: Priority" })).toBeTruthy();
    // `text ~` is the box, not a chip.
    expect(screen.queryByRole("group", { name: "Filter: Text" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Search work items" }) as HTMLInputElement).value).toBe("login");
  });

  it("removing a chip prints the rest of the query", () => {
    renderBar("assignee = me AND priority IN (HIGH, CRITICAL)");
    fireEvent.click(screen.getByRole("button", { name: "Remove filter: Priority" }));
    expect(onCqlChange).toHaveBeenLastCalledWith("assignee = me");
    expect(screen.queryByRole("group", { name: "Filter: Priority" })).toBeNull();
  });

  it("the search box writes `text ~` and keeps the chips and ORDER BY", () => {
    renderBar("assignee = me ORDER BY due ASC");
    const box = screen.getByRole("textbox", { name: "Search work items" });
    fireEvent.change(box, { target: { value: "login page" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onCqlChange).toHaveBeenLastCalledWith('assignee = me AND text ~ "login page" ORDER BY due ASC');
  });

  it("Match any turns the chips into an OR", () => {
    renderBar("assignee = me AND priority = HIGH");
    fireEvent.click(screen.getByRole("button", { name: "Match any" }));
    expect(onCqlChange).toHaveBeenLastCalledWith("assignee = me OR priority = HIGH");
  });

  it("changing a chip's operator rewrites only that clause", async () => {
    const user = userEvent.setup();
    renderBar("assignee = me AND priority IN (HIGH, CRITICAL)");
    const chip = screen.getByRole("group", { name: "Filter: Priority" });
    await user.click(within(chip).getByRole("combobox", { name: "Priority operator" }));
    await user.click(await screen.findByRole("option", { name: "is none of" }));
    expect(onCqlChange).toHaveBeenLastCalledWith("assignee = me AND priority NOT IN (HIGH, CRITICAL)");
  });
});

describe("QueryBuilder — Filters is refused, with a reason, when chips can't show the query", () => {
  it("disables Filters and opens CQL for OR across groups", () => {
    const text = "priority = HIGH OR (assignee = me AND due < now())";
    renderBar(text);
    const basic = screen.getByRole("button", { name: "Filters" }) as HTMLButtonElement;
    expect(basic.disabled).toBe(true);
    expect(basic.title).toMatch(/mixes AND and OR/);
    // Points at the group, where it was written.
    expect(basic.title).toContain(`(col ${lineCol(text, text.indexOf("(")).column})`);
    expect(screen.getByRole("button", { name: "CQL" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Query" })).toBeTruthy();
  });

  it("history operators stay in CQL even when Filters was asked for", () => {
    renderBar("status WAS Done", "basic");
    expect((screen.getByRole("button", { name: "Filters" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("textbox", { name: "Query" })).toBeTruthy();
  });
});

describe("QueryBuilder — CQL", () => {
  it("runs only on Run query, not per keystroke", () => {
    renderBar("assignee = me", "advanced");
    const editor = screen.getByRole("textbox", { name: "Query" });
    fireEvent.change(editor, { target: { value: "assignee = me AND priority = HIGH" } });
    expect(onCqlChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Run query" }));
    expect(onCqlChange).toHaveBeenLastCalledWith("assignee = me AND priority = HIGH");
  });

  it("switching to Filters remembers the choice for next time", () => {
    renderBar("assignee = me", "advanced");
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    expect(onModeChange).toHaveBeenLastCalledWith("basic");
    expect(window.localStorage.getItem("cosmos:issues:query-mode")).toBe("basic");
  });

  it("the syntax help's examples are all valid CQL, and picking one fills the editor", () => {
    renderBar("", "advanced");
    fireEvent.click(screen.getByRole("button", { name: "Syntax help" }));
    const region = screen.getByRole("region", { name: "Query syntax" });
    const examples = within(region).getAllByRole("button");
    expect(examples.length).toBeGreaterThan(4);
    for (const b of examples) {
      const q = b.querySelector("code")!.textContent!;
      const p = parseCql(q);
      expect(p.diagnostics, q).toEqual([]);
      expect(typecheck(p.query, { customFields: [] }, q, p.spans).diagnostics.filter((d) => d.severity === "error"), q).toEqual([]);
    }
    fireEvent.click(examples[0]);
    expect((screen.getByRole("textbox", { name: "Query" }) as HTMLTextAreaElement).value).toBe(examples[0].querySelector("code")!.textContent);
  });

  it("the syntax help's prose keeps a readable line length however wide the page is", () => {
    // Work Items and boards run full width. Uncapped, each paragraph here was
    // one line of ~280 characters on a 2560px window.
    renderBar("", "advanced");
    fireEvent.click(screen.getByRole("button", { name: "Syntax help" }));
    const paragraphs = within(screen.getByRole("region", { name: "Query syntax" })).getAllByText(
      (_, el) => el?.tagName === "P",
    );
    expect(paragraphs.length).toBeGreaterThan(0);
    for (const p of paragraphs) expect(p.classList.contains("max-w-prose"), p.textContent ?? "").toBe(true);
  });

  it("Format tidies the draft without running it", () => {
    renderBar("", "advanced");
    const editor = screen.getByRole("textbox", { name: "Query" });
    fireEvent.change(editor, { target: { value: "assignee=me and priority in (high,critical)" } });
    fireEvent.click(screen.getByRole("button", { name: "Format" }));
    expect((editor as HTMLTextAreaElement).value).toBe("assignee = me AND priority IN (high, critical)");
    expect(onCqlChange).not.toHaveBeenCalled();
  });

  it("Ask AI fills the editor with the query and never runs it", async () => {
    vi.mocked(jsonFetch).mockImplementation((async (url: string) =>
      String(url).endsWith("/cql/ai") ? { cql: "assignee = me AND type = Bug", diagnostics: [] } : { items: [] }) as never);
    renderBar("assignee = me", "advanced");
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Describe the filter" }), { target: { value: "my bugs" } });
    fireEvent.click(screen.getByRole("button", { name: "Build query" }));
    expect(await screen.findByText(/Check the query in the editor, then Run query/)).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Query" }) as HTMLTextAreaElement).value).toBe("assignee = me AND type = Bug");
    const call = vi.mocked(jsonFetch).mock.calls.find(([u]) => String(u).endsWith("/cql/ai"))!;
    expect(JSON.parse(String((call[1] as RequestInit).body)).prompt).toBe("my bugs");
    expect(onCqlChange).not.toHaveBeenCalled();
  });

  it("Ask AI says why when the assistant can't help, and leaves the draft alone", async () => {
    vi.mocked(jsonFetch).mockImplementation((async (url: string) => {
      if (String(url).endsWith("/cql/ai")) throw new FetchError(503, { error: { code: "AI_UNAVAILABLE", message: "The assistant couldn't build a query just now." } }, "x");
      return { items: [] };
    }) as never);
    renderBar("assignee = me", "advanced");
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Describe the filter" }), { target: { value: "my bugs" } });
    fireEvent.click(screen.getByRole("button", { name: "Build query" }));
    expect(await screen.findByText("The assistant couldn't build a query just now.")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Query" }) as HTMLTextAreaElement).value).toBe("assignee = me");
  });

  it("Clear empties the query", () => {
    renderBar("assignee = me", "advanced");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onCqlChange).toHaveBeenLastCalledWith("");
  });

  it("keeps Clear and Run as a query as buttons in the row here, off a board", () => {
    // A board's bar puts Clear inside the box and the suggestion under it
    // (board-query-bar.one-row.test.tsx). This page keeps both as they were.
    renderBar("assignee = me");
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear search and filters" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Search work items" }), { target: { value: "priority = high" } });
    const run = screen.getByRole("button", { name: "Run as a query" });
    expect(run.closest('[aria-live="polite"]')).toBeNull();
    fireEvent.click(run);
    expect(onCqlChange).toHaveBeenLastCalledWith("priority = high");
  });
});

// ── FR ad579c82 ──────────────────────────────────────────────────────────────
// "i'm not sure what the difference between basic and advanced is. i should
// simply be able to add the filters from the dropdown on the right or
// search/save filters in the search bar"

/** Make "Add filter" offer a person, which commits a chip in one click. */
function offerPeople() {
  vi.mocked(jsonFetch).mockImplementation((async (url: string) =>
    String(url).includes("/cql/suggest")
      ? { items: [{ label: "me", insert: "me", kind: "function" }] }
      : { items: [] }) as never);
}

describe("QueryBuilder — adding a filter beside the CQL editor", () => {
  it("offers Add filter on a query Filters refuses, and ANDs the new clause onto it", async () => {
    const user = userEvent.setup();
    offerPeople();
    // Positive control: this is exactly the case that used to have NO filter
    // dropdown — chips refuse it, so the bar is forced into the CQL editor.
    renderBar("status WAS Done AFTER -7d", "basic");
    expect((screen.getByRole("button", { name: "Filters" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(await screen.findByRole("combobox", { name: "Add filter" }));
    await user.click(await screen.findByRole("option", { name: "Assignee: me" }));

    expect(onCqlChange).toHaveBeenLastCalledWith("status WAS Done AFTER -7d AND assignee = me");
  });

  it("does not offer a field the query already constrains", async () => {
    const user = userEvent.setup();
    offerPeople();
    renderBar("status WAS Done AFTER -7d", "basic");
    await user.click(await screen.findByRole("combobox", { name: "Add filter" }));
    // Priority is free; Status is already in the query and would make a second
    // condition on one field — which chips then refuse outright.
    expect(await screen.findByRole("option", { name: "Priority" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Status" })).toBeNull();
  });
});

describe("QueryBuilder — finding a saved filter from the search box", () => {
  const FILTERS = [
    { id: "f1", name: "My open bugs" },
    { id: "f2", name: "Release blockers" },
  ];

  it("offers a saved filter whose name matches what is typed, and runs it", () => {
    renderBar("", null, { savedFilters: FILTERS });
    const box = screen.getByRole("textbox", { name: "Search work items" });
    fireEvent.change(box, { target: { value: "open bu" } });

    const hit = screen.getByRole("button", { name: "My open bugs" });
    expect(screen.queryByRole("button", { name: "Release blockers" })).toBeNull();

    fireEvent.click(hit);
    expect(onRunFilter).toHaveBeenLastCalledWith({ id: "f1", name: "My open bugs" });
    // Offering a filter must not also run the text as a search.
    expect(onCqlChange).not.toHaveBeenCalled();
  });

  it("stays quiet for one character, and for text matching no filter", () => {
    renderBar("", null, { savedFilters: FILTERS });
    const box = screen.getByRole("textbox", { name: "Search work items" });
    fireEvent.change(box, { target: { value: "m" } });
    expect(screen.queryByRole("button", { name: "My open bugs" })).toBeNull();
    fireEvent.change(box, { target: { value: "login page" } });
    expect(screen.queryByRole("button", { name: "My open bugs" })).toBeNull();
  });

  it("offers nothing where there are no saved filters to run", () => {
    renderBar("", null);
    fireEvent.change(screen.getByRole("textbox", { name: "Search work items" }), { target: { value: "open bugs" } });
    expect(screen.queryByRole("button", { name: "My open bugs" })).toBeNull();
  });
});

/**
 * The "Add filter" catalogue is 48 bare labels in one flat list, and the filter
 * box matched the label ONLY — <SearchableSelect> ignored `searchText` outright.
 * So the words people type reached nothing: `pi` is the field's id but its label
 * is "Program increment", and `interval`/`iteration` are Sprint's registry
 * aliases. Asked as "why don't we just have an interval filter that I can
 * choose, specific intervals, such as named PIs, sprints, or phases" — the
 * fields were all there, unfindable.
 *
 * Driven through the rendered dropdown rather than against chipFields, because
 * the catalogue was correct all along; the search over it was not.
 */
describe("QueryBuilder — finding a field by the word you'd type", () => {
  async function openAddFilter() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Add filter" }));
    return { user, input: await screen.findByPlaceholderText("Field or person…") };
  }
  const optionNames = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");

  it("finds Sprint by its aliases, and Program increment by its id", async () => {
    renderBar("");
    const { user, input } = await openAddFilter();

    await user.type(input, "interval");
    // Sprint (alias `interval`) and Interval kind, whose label carries the word.
    expect(optionNames().join("|")).toContain("Sprint");

    await user.clear(input);
    await user.type(input, "iteration");
    expect(optionNames().join("|")).toContain("Sprint");

    await user.clear(input);
    await user.type(input, "pi");
    expect(optionNames().join("|")).toContain("Program increment");
  });

  it("finds Interval kind by a value it accepts, so `phase` lands somewhere", async () => {
    renderBar("");
    const { user, input } = await openAddFilter();

    await user.type(input, "phase");
    expect(optionNames().join("|")).toContain("Interval kind");
  });

  it("explains a field whose name does not: Ancestor says what it means", async () => {
    renderBar("");
    const { user, input } = await openAddFilter();

    await user.type(input, "ancestor");
    const rows = optionNames();
    expect(rows.join("|")).toContain("Ancestor");
    // The registry description now rides along under the label.
    expect(rows.join("|")).toMatch(/any depth/i);
  });

  it("still matches a plain label, and still says so when nothing matches", async () => {
    renderBar("");
    const { user, input } = await openAddFilter();

    await user.type(input, "Priority");
    expect(optionNames().join("|")).toContain("Priority");

    await user.clear(input);
    await user.type(input, "zzzznotafield");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });
});

describe("variant", () => {
  // The `inline` variant exists so a board's chrome band does not draw framing
  // inside framing: the band already supplies `px-4 py-2` and a bottom border,
  // and the card's own `p-3` plus border measured 26 of that band's 147
  // vertical pixels on prod (ffe324aa).
  //
  // Asserting the EFFECT, not the prop. `board-query-bar.compact.test.tsx`
  // checks that the board PASSES `variant="inline"`; on its own that would pass
  // happily while the variant did nothing, which is how a flag ends up
  // declared and unwired. A mutation that made `inline` draw the card again
  // left both suites green until this existed.
  const rootOf = (c: HTMLElement) => c.firstElementChild as HTMLElement;

  /** The builder's chips call useQuery, so it needs a client like renderBar's. */
  const renderVariant = (variant?: "card" | "inline") => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <QueryBuilder
          orgId="o1"
          schema={SCHEMA}
          cql=""
          onCqlChange={() => {}}
          mode={null}
          onModeChange={() => {}}
          variant={variant}
        />
      </QueryClientProvider>,
    );
  };

  it("draws a bordered, padded card by default", () => {
    const { container } = renderVariant();
    // Token checks, not substring or regex: "border" is a token here, while
    // `border-[var(--border)]` is a colour that merely contains the word. The
    // same distinction cost three wrong answers elsewhere in this change.
    const tokens = rootOf(container).className.split(/\s+/);
    expect(tokens).toContain("p-3");
    expect(tokens).toContain("border");
  });

  it("draws neither padding nor a border when inline", () => {
    const { container } = renderVariant("inline");
    const tokens = rootOf(container).className.split(/\s+/);
    expect(tokens).not.toContain("p-3");
    // `border` as a whole token: `border-[var(--border)]` contains the string
    // "border" but is a colour, not a border width. A substring check here
    // would pass on the card variant too.
    expect(tokens).not.toContain("border");
  });

  it("keeps the controls either way", () => {
    // The compaction must not have been bought by dropping anything.
    for (const variant of ["card", "inline"] as const) {
      const { container, unmount } = renderVariant(variant);
      expect(container.querySelector('[role="group"]')).toBeTruthy();
      unmount();
    }
  });
});

// USMCPO-96: below 640px the Filters row takes its own line, so a Team chip
// capped at 192px has room (sharing the line with the toggle and Clear left it
// ~145px at 390). Not on a board (`trailing`), whose row is `display: contents`.
describe("QueryBuilder — the Filters row at phone width (USMCPO-96)", () => {
  const rowOf = () => screen.getByRole("textbox", { name: "Search work items" }).closest("div.flex-wrap") as HTMLElement;
  it("off a board, the row takes a full line below 640px", () => {
    renderBar("assignee = me");
    expect((rowOf().getAttribute("class") ?? "").split(/\s+/)).toContain("max-sm:basis-full");
  });
  it("on a board (trailing), the row stays display: contents", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <QueryBuilder orgId="o1" schema={SCHEMA} cql="assignee = me" onCqlChange={vi.fn()} mode={null} onModeChange={vi.fn()} trailing={<span />} />
      </QueryClientProvider>,
    );
    const box = screen.getByRole("textbox", { name: "Search work items" });
    for (let el: HTMLElement | null = box; el; el = el.parentElement) {
      expect((el.getAttribute("class") ?? "").split(/\s+/)).not.toContain("max-sm:basis-full");
    }
    expect(document.querySelector(".contents")).not.toBeNull();
  });
});
