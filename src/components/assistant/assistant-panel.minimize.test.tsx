// @vitest-environment jsdom
//
// A minimized assistant stays mounted (so the conversation survives), but a
// hidden panel must not keep the microphone open (minimizing stops dictation)
// or keep an @-list taking keys (minimizing closes it).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

let minimized = false;
vi.mock("@/components/drawers/drawer-provider", () => ({
  useDrawers: () => ({ seed: null, minimized }),
}));
const stop = vi.fn();
let listening = true;
vi.mock("@/lib/hooks/use-dictation", () => ({
  useDictation: () => ({ supported: true, listening, start: vi.fn(), stop }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/acme" }));
vi.mock("@/lib/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("@/components/mentions/hooks", () => ({
  useEntitySearch: () => ({
    data: [{ type: "user", id: "u1", label: "Falk", url: null }],
    isFetching: false,
  }),
}));

import { AssistantPanel } from "./assistant-panel";

beforeEach(() => {
  minimized = false;
  listening = true;
  stop.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AssistantPanel — minimized", () => {
  it("stops a listening dictation when minimized, not before", () => {
    const { rerender } = render(<AssistantPanel orgId="o1" />);
    expect(stop).not.toHaveBeenCalled();
    minimized = true;
    rerender(<AssistantPanel orgId="o1" />);
    expect(stop).toHaveBeenCalled();
  });

  it("closes an open @-list when minimized, so Enter no longer picks from it", () => {
    listening = false; // typing is ignored while dictating
    const { container, rerender } = render(<AssistantPanel orgId="o1" />);
    const ta = container.querySelector("textarea")!;
    fireEvent.change(ta, { target: { value: "@Fal", selectionStart: 4 } });
    expect(document.body.textContent).toContain("Falk");

    minimized = true;
    rerender(<AssistantPanel orgId="o1" />);
    expect(document.body.textContent).not.toContain("Falk");

    fireEvent.keyDown(window, { key: "Enter" });
    expect(ta.value).toBe("@Fal");
  });
});
