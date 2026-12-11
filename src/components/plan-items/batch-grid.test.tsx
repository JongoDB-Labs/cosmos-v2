// @vitest-environment jsdom
//
// The items grid. Proves:
//   - a paste that would make the plan too big to save is refused, and the plan is unchanged;
//   - a paste into a row with nothing set (even a cleared field) replaces that row;
//   - typed tags get the same limits a save checks (length, count, repeats).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { toast } from "sonner";
import { BatchGrid } from "./batch-grid";
import type { BatchRefs } from "./api";
import type { Row } from "@/lib/work-items/batch/editor";
import { BATCH_MAX_TAGS, BATCH_TAG_MAX } from "@/lib/openapi/schemas/work-item-batch";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
