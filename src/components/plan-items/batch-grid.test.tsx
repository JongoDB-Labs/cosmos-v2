// @vitest-environment jsdom
//
// The items grid. Proves:
//   - a paste that would make the plan too big to save is refused, and the plan is unchanged;
//   - a paste into a row with nothing set (even a cleared field) replaces that row;
//   - typed tags get the same limits a save checks (length, count, repeats);
//   - row checks show under their field once it was edited (or a save came back),
//     linked by aria-describedby, and never beside the server's finding for that field;
//   - a row with dates that gets another sprint offers Refill dates; clearing a sprint does not;
//   - "Set team for rows with no team" fills only those rows, and is off when every row has one;
//   - focus after Add, Enter and Remove;
//   - an existing item found by search becomes the row's parent, and can be cleared.
import { describe, it, expect, vi, afterEach, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { BatchGrid, DefaultTeam, type BatchGridProps } from "./batch-grid";
import type { BatchRefs } from "./api";
import type { Row } from "@/lib/work-items/batch/editor";
import type { BatchFinding } from "@/lib/openapi/schemas/work-item-batch";
import { BATCH_MAX_TAGS, BATCH_TAG_MAX } from "@/lib/openapi/schemas/work-item-batch";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/acme/projects/PLN/plan-items/b" }));

beforeAll(() => {
  // base-ui Combobox needs these in jsdom or the popup won't open.
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
  Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture || (() => false);
  Element.prototype.setPointerCapture = Element.prototype.setPointerCapture || (() => {});
  Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture || (() => {});
});

const refs: BatchRefs = {
  types: [],
  teams: [],
  people: [],
  intervals: [],
  sprintAccess: true,
  projectAccess: true,
  parents: [],
};

function grid(rows: Row[]) {
  const onChange = vi.fn();
  render(<BatchGrid rows={rows} refs={refs} piIntervalId={null} unit="points" findings={new Map()} onChange={onChange} />);
  return onChange;
}

const paste = (el: HTMLElement, text: string) =>
  fireEvent.paste(el, { clipboardData: { getData: () => text } });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("BatchGrid paste", () => {
  it("refuses a paste too large to save, and leaves the plan as it was", () => {
    const onChange = grid([{ tempId: "a", title: "First" }]);
    const long = "x".repeat(9_000);
    const text = ["Title\tDescription", ...Array.from({ length: 240 }, (_, i) => `Item ${i}\t${long}`)].join("\n");
    paste(screen.getByRole("textbox", { name: "Title, First" }), text);
    expect(onChange).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/too large to save/));
  });

  it("adds a paste of normal size", () => {
    const onChange = grid([{ tempId: "a", title: "First" }]);
    paste(screen.getByRole("textbox", { name: "Title, First" }), "One\nTwo");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].map((r: Row) => r.title)).toEqual(["First", "One", "Two"]);
  });

  it("replaces a row whose fields were all cleared", () => {
    const onChange = grid([{ tempId: "a", title: "", workItemTypeId: undefined, tags: [], description: "" }]);
    paste(screen.getAllByRole("textbox", { name: /^Title/ })[0], "One\nTwo");
    expect(onChange.mock.calls[0][0].map((r: Row) => r.title)).toEqual(["One", "Two"]);
  });
});

describe("BatchGrid tags", () => {
  it("clips each tag, drops repeats and keeps at most the allowed number", () => {
    const onChange = grid([{ tempId: "a", title: "First" }]);
    const input = screen.getByRole("textbox", { name: "Tags, First" });
    const typed = ["y".repeat(BATCH_TAG_MAX + 10), "dup", "dup", ...Array.from({ length: BATCH_MAX_TAGS + 5 }, (_, i) => `t${i}`)];
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: typed.join(", ") } });
    fireEvent.blur(input);
    const { tags } = onChange.mock.calls[0][0][0] as Row;
    expect(tags).toHaveLength(BATCH_MAX_TAGS);
    expect(tags![0]).toHaveLength(BATCH_TAG_MAX);
    expect(new Set(tags).size).toBe(tags!.length);
  });
});

const TEAM = "00000000-0000-4000-8000-0000000000e1";
const TEAM2 = "00000000-0000-4000-8000-0000000000e2";
const S1 = "00000000-0000-4000-8000-0000000000c1";
const S2 = "00000000-0000-4000-8000-0000000000c2";
const ITEM = "00000000-0000-4000-8000-0000000000f1";
const EPIC = "00000000-0000-4000-8000-0000000000b1";

const richRefs: BatchRefs = {
  ...refs,
  types: [{ id: EPIC, key: "plan.epic", name: "Epic", defaultParentTypeKey: null }],
  teams: [{ id: TEAM, name: "Core" }, { id: TEAM2, name: "Web" }],
  intervals: [
    { id: S1, name: "Sprint 1", kind: "SPRINT", parentId: null, status: "PLANNING", startDate: "2027-01-04T00:00:00.000Z", endDate: "2027-01-15T00:00:00.000Z" },
    { id: S2, name: "Sprint 2", kind: "SPRINT", parentId: null, status: "PLANNING", startDate: "2027-01-18T00:00:00.000Z", endDate: "2027-01-29T00:00:00.000Z" },
  ],
};

/** The grid holding its own rows, as the editor does. */
function Live({ initial, ...props }: { initial: Row[] } & Partial<BatchGridProps>) {
  const [rows, setRows] = useState(initial);
  return (
    <BatchGrid
      rows={rows}
      refs={richRefs}
      piIntervalId={null}
      unit="points"
      findings={new Map()}
      {...props}
      onChange={(next) => {
        setRows(next);
        props.onChange?.(next);
      }}
    />
  );
}

const withQuery = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

async function pick(label: string, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("BatchGrid row checks", () => {
  it("shows a field's check only after that field is edited, linked by aria-describedby", () => {
    render(<Live initial={[{ tempId: "a", title: "First" }]} />);
    const title = screen.getByRole("textbox", { name: "Title, First" });
    // The row has no type, but that field wasn't touched: nothing shows yet.
    expect(screen.queryByText("Pick a type.")).toBeNull();
    fireEvent.change(title, { target: { value: "" } });
    const msg = screen.getByText("Give this item a title.");
    expect(screen.getByRole("textbox", { name: "Title, row 1" })).toHaveAttribute("aria-describedby", msg.id);
    expect(screen.queryByText("Pick a type.")).toBeNull();
  });

  it("start after due shows under Start once a date was edited", () => {
    render(<Live initial={[{ tempId: "a", title: "First", workItemTypeId: EPIC, startDate: "2027-01-10" }]} />);
    expect(screen.queryByText("The start date is after the due date.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Due, First"), { target: { value: "2027-01-05" } });
    const msg = screen.getByText("The start date is after the due date.");
    expect(screen.getByLabelText("Start, First")).toHaveAttribute("aria-describedby", msg.id);
  });

  it("after a save came back, every check shows", () => {
    render(<Live initial={[{ tempId: "a", title: "First", storyPoints: 1.5 }]} revealChecks />);
    expect(screen.getByText("Pick a type.")).toBeInTheDocument();
    expect(screen.getByText(/whole number/)).toBeInTheDocument();
  });

  it("is not shown when the server's findings already name that row and field", () => {
    const server: BatchFinding = { tempId: "a", field: "title", level: "error", code: "title_required", message: "Server says: title" };
    render(<Live initial={[{ tempId: "a", title: "" }]} findings={new Map([["a", [server]]])} revealChecks />);
    expect(screen.queryByText("Give this item a title.")).toBeNull();
    // Other fields still get theirs.
    expect(screen.getByText("Pick a type.")).toBeInTheDocument();
  });
});

describe("BatchGrid refill", () => {
  it("a row with dates that gets another sprint offers its dates; the offer holds the row, sprint and dates", async () => {
    const onRefillOffer = vi.fn();
    render(<Live initial={[{ tempId: "a", title: "First", intervalId: S1, startDate: "2027-01-05", dueDate: "2027-01-10" }]} onRefillOffer={onRefillOffer} />);
    await pick("Sprint, First", "Sprint 2");
    expect(onRefillOffer).toHaveBeenCalledWith({ tempId: "a", intervalId: S2, startDate: "2027-01-05", dueDate: "2027-01-10" });
  });

  it("a row with no dates gets the sprint's dates, and no offer", async () => {
    const onRefillOffer = vi.fn();
    const onChange = vi.fn();
    render(<Live initial={[{ tempId: "a", title: "First" }]} onRefillOffer={onRefillOffer} onChange={onChange} />);
    await pick("Sprint, First", "Sprint 2");
    expect(onRefillOffer).not.toHaveBeenCalled();
    expect(onChange.mock.calls.at(-1)![0][0]).toMatchObject({ intervalId: S2, startDate: "2027-01-18", dueDate: "2027-01-29" });
  });

  it("clearing a sprint offers nothing and keeps the dates", async () => {
    const onRefillOffer = vi.fn();
    const onChange = vi.fn();
    render(<Live initial={[{ tempId: "a", title: "First", intervalId: S1, startDate: "2027-01-05", dueDate: "2027-01-10" }]} onRefillOffer={onRefillOffer} onChange={onChange} />);
    await pick("Sprint, First", "No sprint");
    expect(onRefillOffer).not.toHaveBeenCalled();
    expect(onChange.mock.calls.at(-1)![0][0]).toMatchObject({ intervalId: null, startDate: "2027-01-05", dueDate: "2027-01-10" });
  });
});

describe("BatchGrid default team", () => {
  it("fills only rows with no team, as one edit", async () => {
    const onChange = vi.fn();
    render(<Live initial={[{ tempId: "a", title: "A" }, { tempId: "b", title: "B", teamId: TEAM2 }, { tempId: "c", title: "C", teamId: null }]} onChange={onChange} />);
    await pick("Set team for rows with no team", "Core");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].map((r: Row) => r.teamId)).toEqual([TEAM, TEAM2, TEAM]);
  });

  it("is off when every row has a team", () => {
    render(<Live initial={[{ tempId: "a", title: "A", teamId: TEAM }]} />);
    expect(screen.getByRole("combobox", { name: "Set team for rows with no team" })).toBeDisabled();
  });
});

describe("BatchGrid focus", () => {
  it("Add item and Enter focus the new row's title", async () => {
    render(<Live initial={[{ tempId: "a", title: "First" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Title, row 2" })).toHaveFocus());
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Title, First" }), { key: "Enter" });
    // Inserted right after First: the new blank row is row 2 now.
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Title, row 2" })).toHaveFocus());
    expect(screen.getAllByRole("textbox", { name: /^Title, / })).toHaveLength(3);
  });

  it("Remove focuses the next row's title, else the previous one, else Add item", async () => {
    render(<Live initial={[{ tempId: "a", title: "A" }, { tempId: "b", title: "B" }, { tempId: "c", title: "C" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove B" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Title, C" })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Remove C" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Title, A" })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Remove A" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add item" })).toHaveFocus());
  });
});

describe("BatchGrid existing parent", () => {
  it("a search result becomes the row's parent; it can be cleared", async () => {
    const find = vi.fn(async (q: string) => (q === "12" ? [{ id: ITEM, ticketNumber: 12, title: "Payments", workItemTypeId: EPIC }] : []));
    const onChange = vi.fn();
    withQuery(<Live initial={[{ tempId: "a", title: "First" }]} parentSearch={{ batchId: "b", find }} projectKey="PLN" onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Find existing parent, First" }), { target: { value: "12" } });
    const choice = await screen.findByRole("button", { name: /PLN-12 Payments/ });
    expect(find).toHaveBeenCalledWith("12", expect.anything());
    fireEvent.click(choice);
    expect(onChange.mock.calls.at(-1)![0][0].parent).toEqual({ itemId: ITEM });
    expect(screen.getByText("Under PLN-12 Payments")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear parent, First" }));
    expect(onChange.mock.calls.at(-1)![0][0].parent).toBeNull();
  });

  it("a row moved under an existing item takes its own rows along, and the tree is redrawn", async () => {
    const find = vi.fn(async () => [{ id: ITEM, ticketNumber: 12, title: "Payments", workItemTypeId: EPIC }]);
    const onChange = vi.fn();
    const initial: Row[] = [
      { tempId: "a", title: "A" },
      { tempId: "b", title: "B", parent: { tempId: "a" } },
      { tempId: "c", title: "C", parent: { tempId: "b" } },
      { tempId: "d", title: "D", parent: { tempId: "a" } },
    ];
    withQuery(<Live initial={initial} parentSearch={{ batchId: "b", find }} projectKey="PLN" onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Find existing parent, B" }), { target: { value: "12" } });
    fireEvent.click(await screen.findByRole("button", { name: /PLN-12 Payments/ }));
    const next: Row[] = onChange.mock.calls.at(-1)![0];
    // D stays under A, so it is drawn right after A, not inside B's rows.
    expect(next.map((r) => r.tempId)).toEqual(["a", "d", "b", "c"]);
    expect(next.find((r) => r.tempId === "b")!.parent).toEqual({ itemId: ITEM });
  });
});

describe("BatchGrid while frozen", () => {
  it("nothing can be edited", () => {
    render(<Live initial={[{ tempId: "a", title: "First" }]} frozen />);
    expect(screen.getByRole("textbox", { name: "Title, First" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add item" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove First" })).toBeDisabled();
  });
});

// USMCPO-96: a long team name (80 characters, no spaces) in the plan grid. The
// row's Team picker (a 144px column) shows the name cut with a tooltip, and the
// "Set team for rows with no team" list wraps names instead of clipping them.
describe("BatchGrid long team names (USMCPO-96)", () => {
  const LONG = "W".repeat(80);
  const longRefs: BatchRefs = { ...refs, teams: [{ id: "t-al", name: "Alpha" }, { id: "t-long", name: LONG }] };

  it("the row picker's value has the full name as its tooltip", () => {
    render(<BatchGrid rows={[{ tempId: "a", title: "First", teamId: "t-long" }]} refs={longRefs} piIntervalId={null} unit="points" findings={new Map()} onChange={vi.fn()} />);
    const team = screen.getByLabelText("Team, First");
    expect(team.querySelector("span[title]")).toHaveAttribute("title", LONG);
  });

  it("the fill picker's list rows wrap", async () => {
    render(<DefaultTeam rows={[{ tempId: "a", title: "First" }]} refs={longRefs} onChange={vi.fn()} />);
    await userEvent.setup().click(screen.getByLabelText("Set team for rows with no team"));
    const option = await screen.findByRole("option", { name: LONG });
    const text = [...option.querySelectorAll("span")].filter((s) => s.textContent === LONG).pop();
    const c = (text?.getAttribute("class") ?? "").split(/\s+/);
    expect(c).toEqual(expect.arrayContaining(["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"]));
    expect(c).not.toContain("line-clamp-1");
  });
});
