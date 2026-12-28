// @vitest-environment jsdom
// USMCPO-96: `Pick` with `longLabels` shows a long label in full: the closed
// value is cut with a tooltip (and is the label, never the raw id), the list
// opens below the trigger, as wide as the longest name up to a cap, and rows
// wrap. Without the prop nothing changes.
import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { useState } from "react";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Pick } from "./fields";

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
const LONG_ID = "dddddddd-0000-4000-8000-00000000000d";
const OPTIONS = [
  { value: "__none__", label: "No team" },
  { value: "aaaaaaaa-0000-4000-8000-00000000000a", label: "Alpha" },
  { value: LONG_ID, label: LONG },
];
const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);

function Harness({ initial, longLabels, unknownLabel }: { initial: string; longLabels?: boolean; unknownLabel?: string }) {
  const [v, setV] = useState(initial);
  return <Pick label="Action 1 value" value={v} onChange={setV} options={OPTIONS} longLabels={longLabels} unknownLabel={unknownLabel} />;
}
const trigger = () => screen.getByRole("combobox", { name: "Action 1 value" });

describe("Pick longLabels (USMCPO-96)", () => {
  it("shows the label (not the id) with the full name as its tooltip", () => {
    render(<Harness initial={LONG_ID} longLabels unknownLabel="Unknown team" />);
    expect(trigger()).toHaveTextContent(LONG);
    expect(trigger()).not.toHaveTextContent(LONG_ID);
    expect(trigger().querySelector("span[title]")).toHaveAttribute("title", LONG);
    expect(cls(trigger())).toContain("max-w-full");
  });

  it("an unknown value shows the unknown label", () => {
    render(<Harness initial="eeeeeeee-0000-4000-8000-00000000000e" longLabels unknownLabel="Unknown team" />);
    expect(trigger()).toHaveTextContent("Unknown team");
    expect(trigger().querySelector("span[title]")).toHaveAttribute("title", "Unknown team");
  });

  it("an inherited property name is not a label", () => {
    render(<Harness initial="constructor" longLabels unknownLabel="Unknown team" />);
    expect(trigger()).toHaveTextContent("Unknown team");
  });

  it("an empty value shows the placeholder", () => {
    render(<Harness initial="" longLabels unknownLabel="Unknown team" />);
    expect(trigger()).toHaveTextContent("Choose…");
    expect(trigger().querySelector("span[title]")).toBeNull();
  });

  it("the list opens below, wider than the trigger, and rows wrap", async () => {
    render(<Harness initial={LONG_ID} longLabels unknownLabel="Unknown team" />);
    await userEvent.setup().click(trigger());
    const option = await screen.findByRole("option", { name: LONG });
    const popup = document.querySelector("[data-slot=select-content]");
    expect(popup).toHaveAttribute("data-align-trigger", "false");
    expect(cls(popup)).toEqual(expect.arrayContaining(["w-max", "min-w-(--anchor-width)", "max-w-[min(20rem,calc(100vw-2rem))]"]));
    expect(cls(popup)).not.toContain("w-(--anchor-width)");
    expect(cls(popup)).not.toContain("min-w-36");
    const text = option.querySelector("span.whitespace-normal");
    expect(cls(text)).toEqual(expect.arrayContaining(["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"]));
  });

  it("without longLabels: unchanged (no tooltip, trigger-wide list)", async () => {
    render(<Harness initial={LONG_ID} />);
    expect(trigger()).toHaveTextContent(LONG);
    expect(trigger().querySelector("span[title]")).toBeNull();
    expect(cls(trigger())).toContain("min-w-32");
    expect(cls(trigger())).not.toContain("max-w-full");
    await userEvent.setup().click(trigger());
    await screen.findByRole("option", { name: LONG });
    const popup = document.querySelector("[data-slot=select-content]");
    expect(cls(popup)).toContain("w-(--anchor-width)");
    expect(popup).not.toHaveAttribute("data-align-trigger", "false");
  });

  // USMCPO-106: the default list's rows wrap (through the shared SelectItem).
  it("without longLabels: rows wrap", async () => {
    render(<Harness initial={LONG_ID} />);
    await userEvent.setup().click(trigger());
    const option = await screen.findByRole("option", { name: LONG });
    const text = option.querySelector("[data-slot=select-item-text]");
    expect(cls(text)).toEqual(expect.arrayContaining(["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"]));
    expect(cls(text)).not.toContain("whitespace-nowrap");
  });
});
