// @vitest-environment jsdom
// USMCPO-96: the toolbar's Owners menu (teams and people) cut a long owner
// name with "…" and no tooltip. Now the name wraps inside the menu.
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { CalendarToolbar } from "./calendar-toolbar";

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
    // @ts-expect-error no-op pointer-capture stubs for jsdom
    if (!Element.prototype[m]) Element.prototype[m] = () => {};
  }
});
afterEach(cleanup);

const LONG = "W".repeat(80);

describe("CalendarToolbar Owners — long names (USMCPO-96)", () => {
  it("a long owner name wraps in the menu, not cut", async () => {
    render(
      <CalendarToolbar
        label="December 2026"
        view="month"
        onView={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onToday={vi.fn()}
        categories={[]}
        categoryCounts={{}}
        selectedCategories={[]}
        onToggleCategory={vi.fn()}
        onAllCategories={vi.fn()}
        owners={[{ key: "team:t-al", label: "Alpha", count: 1 }, { key: "team:t-long", label: LONG, count: 2 }]}
        selectedOwners={[]}
        onToggleOwner={vi.fn()}
        sort="start"
        onSort={vi.fn()}
        filters={{ showOnDashboardOnly: false, customerAttending: false, hasDeliverable: false }}
        onFilters={vi.fn()}
        onNew={vi.fn()}
        canCreate={false}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: /^Owners/ }));
    const label = await screen.findByText(LONG);
    const c = (label.getAttribute("class") ?? "").split(/\s+/);
    expect(c).toEqual(expect.arrayContaining(["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"]));
    expect(c).not.toContain("truncate");
  });
});
