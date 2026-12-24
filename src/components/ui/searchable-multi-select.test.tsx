// @vitest-environment jsdom
// COSMOS-37 — searchable dropdowns. <SearchableMultiSelect> is the multi-select
// sibling of <SearchableSelect>: the reusable type-ahead dropdown applied to
// large option lists you pick SEVERAL from (e.g. the assignee picker in the
// work-item detail sheet, where an org can have hundreds of members). These
// tests lock its four acceptance criteria:
//   1. exposes a text input that filters the list as the user types
//   2. matches options by their visible label (case-insensitive, substring)
//   3. filtered results stay keyboard-navigable and selectable
//   4. clearing the search restores the full list
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SearchableMultiSelect } from "./searchable-multi-select";

beforeAll(() => {
  // base-ui Combobox needs these in jsdom or the popup won't open.
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView =
    Element.prototype.scrollIntoView || (() => {});
  Element.prototype.hasPointerCapture =
    Element.prototype.hasPointerCapture || (() => false);
  Element.prototype.setPointerCapture =
    Element.prototype.setPointerCapture || (() => {});
  Element.prototype.releasePointerCapture =
    Element.prototype.releasePointerCapture || (() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const OPTIONS = [
  { value: "u1", label: "Ada Lovelace" },
  { value: "u2", label: "Grace Hopper" },
  { value: "u3", label: "Alan Turing" },
  { value: "u4", label: "Katherine Johnson" },
];

function Harness({
  onChange,
  initial = [],
}: {
  onChange?: (v: string[]) => void;
  initial?: string[];
}) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <SearchableMultiSelect
      value={value}
      onValueChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
      options={OPTIONS}
      aria-label="Assignees"
      placeholder="Unassigned"
      searchPlaceholder="Search members…"
    />
  );
}

async function open() {
  const user = userEvent.setup();
  await user.click(screen.getByLabelText("Assignees"));
  // All options visible before any query is typed.
  expect(await screen.findAllByRole("option")).toHaveLength(OPTIONS.length);
  return { user, input: screen.getByPlaceholderText("Search members…") };
}

describe("SearchableMultiSelect", () => {
  it("filters the list as the user types (AC1)", async () => {
    render(<Harness />);
    const { user, input } = await open();

    await user.type(input, "hopper");

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Grace Hopper");
  });

  it("matches by visible label case-insensitively as a substring (AC2)", async () => {
    render(<Harness />);
    const { user, input } = await open();

    // "turing" (lowercase) must match "Alan Turing" (mixed case), matching a
    // substring at the END of the label — not just a prefix.
    await user.type(input, "turing");

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Alan Turing");
  });

  it("keeps filtered results keyboard-navigable and selectable, and allows several (AC3)", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const { user, input } = await open();

    // Filter to one match, highlight it with the keyboard, commit with Enter.
    await user.type(input, "ada");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(["u1"]);

    // Multi-select: the popup stays open and the filter clears, so a second
    // pick can be added to the first (order preserved, newest appended).
    await user.type(input, "katherine");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(["u1", "u4"]);
  });

  it("toggles an already-selected option off (AC3)", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} initial={["u1", "u2"]} />);
    const { user } = await open();

    // Click the already-selected "Ada Lovelace" to remove it; the other stays.
    await user.click(screen.getByRole("option", { name: "Ada Lovelace" }));
    expect(onChange).toHaveBeenLastCalledWith(["u2"]);
  });

  it("restores the full list when the search is cleared (AC4)", async () => {
    render(<Harness />);
    const { user, input } = await open();

    await user.type(input, "ada");
    expect(screen.getAllByRole("option")).toHaveLength(1);

    await user.clear(input);

    expect(screen.getAllByRole("option")).toHaveLength(OPTIONS.length);
  });
});

// USMCPO-96: `longLabels`, as on <SearchableSelect>. The trigger shows only the
// first `maxLabels` picks plus "+N", so its tooltip lists every pick.
describe("SearchableMultiSelect longLabels (USMCPO-96)", () => {
  const LONG = "W".repeat(80);
  const TEAMS = [
    { value: "t-alpha", label: "Alpha" },
    { value: "t-bravo", label: "Bravo" },
    { value: "t-long", label: LONG },
    { value: "t-desc", label: `D${LONG}`, description: "Team with a note" },
  ];
  const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);

  function LongHarness({ longLabels, value }: { longLabels?: boolean; value: string[] }) {
    const [v, setV] = useState<string[]>(value);
    return <SearchableMultiSelect value={v} onValueChange={setV} options={TEAMS} aria-label="Team values" longLabels={longLabels} />;
  }

  async function openTeam() {
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Team values"));
    const option = await screen.findByRole("option", { name: LONG });
    const popup = screen.getByRole("listbox").parentElement as HTMLElement;
    return { option, popup };
  }

  it("with longLabels: the tooltip holds every pick, the long one included", () => {
    render(<LongHarness longLabels value={["t-alpha", "t-bravo", "t-long"]} />);
    const value = screen.getByLabelText("Team values").querySelector("span[title]");
    expect(value).not.toBeNull();
    expect(value).toHaveAttribute("title", `Alpha, Bravo, ${LONG}`);
    // The visible text still stops at maxLabels.
    expect(value).toHaveTextContent("Alpha, Bravo +1");
  });

  it("with longLabels: the popup has a steady, wider width and rows wrap", async () => {
    render(<LongHarness longLabels value={["t-long"]} />);
    const { option, popup } = await openTeam();
    const c = cls(popup);
    expect(c).toContain("w-[max(var(--anchor-width),min(20rem,calc(100vw-2rem)))]");
    expect(c).toContain("min-w-[12rem]");
    expect(c).not.toContain("w-(--anchor-width)");
    const text = [...option.querySelectorAll("span")].filter((s) => s.textContent === LONG).pop();
    expect(cls(text ?? null)).toEqual(expect.arrayContaining(["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"]));
    expect(cls(text ?? null)).not.toContain("line-clamp-1");
  });

  // USMCPO-106: on a short screen the list shrinks to the room under the
  // search box (popup is a column, list can shrink), so its end stays reachable.
  it("the popup is a column and the list can shrink inside it", async () => {
    render(<LongHarness value={["t-long"]} />);
    const { popup } = await openTeam();
    expect(cls(popup)).toEqual(expect.arrayContaining(["flex", "flex-col", "max-h-(--available-height)", "overflow-hidden"]));
    expect(cls(screen.getByRole("listbox"))).toEqual(expect.arrayContaining(["min-h-0", "flex-1", "overflow-y-auto"]));
  });

  // USMCPO-106: rows wrap (both row shapes) and the tooltip lists every pick by
  // default; only the wider list stays behind `longLabels`.
  it("without longLabels: tooltip holds every pick, rows wrap, popup stays trigger-wide", async () => {
    render(<LongHarness value={["t-alpha", "t-bravo", "t-long"]} />);
    const value = screen.getByLabelText("Team values").querySelector("span[title]");
    expect(value).toHaveAttribute("title", `Alpha, Bravo, ${LONG}`);
    expect(value).toHaveTextContent("Alpha, Bravo +1");
    const { option, popup } = await openTeam();
    expect(cls(popup)).toContain("w-(--anchor-width)");
    expect(cls(popup)).not.toContain("w-[max(var(--anchor-width),min(20rem,calc(100vw-2rem)))]");
    const wraps = ["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"];
    const text = [...option.querySelectorAll("span")].filter((s) => s.textContent === LONG).pop();
    expect(cls(text ?? null)).toEqual(expect.arrayContaining(wraps));
    expect(cls(text ?? null)).not.toContain("line-clamp-1");
    // The row with a description is built differently; its label wraps too.
    const described = screen.getByRole("option", { name: `D${LONG}` });
    const label = [...described.querySelectorAll("span")].filter((s) => s.textContent === `D${LONG}`).pop();
    expect(cls(label ?? null)).toEqual(expect.arrayContaining(wraps));
    expect(cls(label ?? null)).not.toContain("line-clamp-1");
  });
});
