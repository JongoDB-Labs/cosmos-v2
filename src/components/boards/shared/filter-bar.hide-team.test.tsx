// @vitest-environment jsdom
//
// USMCPO-58 1b-ii: `hideTeamControl` drops the FilterBar's Team control even
// with teams present (Team layout's header picker is the one team control).
// Passing `teams={[]}` instead is forbidden by board-chrome-ownership.arch.test.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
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

const TEAMS = [{ id: "tA", name: "Alpha" }];

function renderBar(hideTeamControl?: boolean) {
  render(
    <FilterBar
      filters={emptyFilters}
      onFilterChange={vi.fn()}
      members={[]}
      intervals={[]}
      teams={TEAMS}
      hideTeamControl={hideTeamControl}
      orgId="11111111-1111-4111-8111-111111111111"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /More filters/ }));
}

afterEach(cleanup);

describe("FilterBar hideTeamControl", () => {
  it("CONTROL: shows the Team control by default", () => {
    renderBar();
    expect(screen.getByLabelText("Filter by team")).toBeTruthy();
  });
  it("hides it when set, with teams present", () => {
    renderBar(true);
    expect(screen.queryByLabelText("Filter by team")).toBeNull();
  });
});
