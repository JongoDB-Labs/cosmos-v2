// @vitest-environment jsdom
// USMCPO-96: the event dialog's Owner select (teams and people). A long team
// name must not widen the dialog: the select fills its cell, the cell and the
// Location/Owner grid can shrink, and the tooltip holds the picked owner. An
// owner that is no longer in the list reads "Unknown owner" (today React shows
// the first option while keeping the old value).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

import { EventDialog, type EventDraft } from "./event-dialog";

afterEach(cleanup);

const LONG = "W".repeat(80);
const OWNERS = [
  { key: "team:t-al", label: "Alpha" },
  { key: "team:t-long", label: LONG },
  { key: "user:u1", label: "Ada" },
];
const DRAFT: EventDraft = {
  title: "Review",
  categoryId: "c1",
  startDate: "2026-12-01",
  endDate: "2026-12-01",
  startTime: "09:00",
  endTime: "10:00",
  allDay: false,
  timeZone: "UTC",
  location: "",
  ownerKey: "",
  attendees: "",
  recurrence: "",
  deliverableId: "",
  customerAttending: false,
  description: "",
  showOnDashboard: false,
};
const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);

function renderDialog(ownerKey = "") {
  render(
    <EventDialog
      open
      onOpenChange={vi.fn()}
      draft={{ ...DRAFT, ownerKey }}
      categories={[{ id: "c1", name: "Meeting", tintRgb: "0,0,0", tintAlpha: 0.1, textColor: "#000" }]}
      owners={OWNERS}
      deliverables={[]}
      onSave={vi.fn()}
    />,
  );
  return screen.getByLabelText("Owner") as HTMLSelectElement;
}

describe("EventDialog Owner — long names (USMCPO-96)", () => {
  it("the tooltip names the picked owner", () => {
    const owner = renderDialog();
    expect(owner).toHaveAttribute("title", "Unassigned");
    fireEvent.change(owner, { target: { value: "team:t-long" } });
    expect(owner).toHaveAttribute("title", LONG);
  });

  it("an owner not in the list reads Unknown owner", () => {
    const owner = renderDialog("team:t-gone");
    expect(owner.value).toBe("team:t-gone");
    const unknown = screen.getByRole("option", { name: "Unknown owner" }) as HTMLOptionElement;
    expect(unknown.disabled).toBe(true);
    expect(unknown.value).toBe("team:t-gone");
    expect(owner).toHaveAttribute("title", "Unknown owner");
  });

  it("the select fills its cell and the cell and its grid can shrink", () => {
    const owner = renderDialog();
    expect(cls(owner)).toEqual(expect.arrayContaining(["min-w-0", "w-full"]));
    const cell = owner.parentElement!;
    expect(cls(cell)).toContain("min-w-0");
    expect(cls(cell.parentElement)).toContain("min-w-0");
  });
});
