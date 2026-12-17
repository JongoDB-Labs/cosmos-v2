// @vitest-environment jsdom
//
// USMCPO-58 1d: `swimlaneLock` shows a swimlane locked, with the stand-up
// note beside it, and leaves `filters.swimlaneBy` alone. Without it, the
// swimlane control is as before.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { FilterBar, emptyFilters } from "./filter-bar";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

vi.mock("next/navigation", () => ({ usePathname: () => "/acme/projects/TEST/boards/b1" }));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...actual, useQuery: () => ({ data: undefined, isLoading: false }) };
});

function renderBar(swimlaneLock?: "assignee") {
  render(
    <FilterBar
      filters={{ ...emptyFilters, swimlaneBy: "priority" }}
      onFilterChange={vi.fn()}
      members={[]}
      intervals={[]}
      showSwimlane
      swimlaneLock={swimlaneLock}
      orgId="11111111-1111-4111-8111-111111111111"
    />,
  );
}

afterEach(cleanup);

describe("FilterBar swimlaneLock", () => {
  it("CONTROL: without it, the stored swimlane, enabled, no note", () => {
    renderBar();
    const trigger = screen.getByRole("combobox", { name: "Group into swimlanes" });
    expect(trigger.textContent).toContain("Priority");
    expect(trigger.hasAttribute("disabled")).toBe(false);
    expect(trigger.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText("Grouped by person for stand-up")).toBeNull();
  });

  it("with it: the locked value, disabled, with the note as its description", () => {
    renderBar("assignee");
    const trigger = screen.getByRole("combobox", { name: "Group into swimlanes" });
    expect(trigger.textContent).toContain("Assignee");
    expect(trigger.hasAttribute("disabled")).toBe(true);
    const note = screen.getByText("Grouped by person for stand-up");
    expect(trigger.getAttribute("aria-describedby")).toBe(note.id);
  });
});
