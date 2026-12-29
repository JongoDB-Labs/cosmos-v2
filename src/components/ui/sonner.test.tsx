// @vitest-environment jsdom
// Toast text must be readable (WCAG AA): each type's text uses the design
// system's -text token, which meets 4.5:1 on the toast in both themes, while
// the brighter fill colour stays on the border (and the progress bar).
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";

const seen = vi.hoisted(() => ({ style: {} as Record<string, string>, props: {} as Record<string, unknown> }));
vi.mock("sonner", () => ({
  Toaster: (props: { style?: Record<string, string> }) => {
    seen.style = props.style ?? {};
    seen.props = props;
    return null;
  },
}));

import { Toaster } from "./sonner";

describe("Toaster colours", () => {
  it("uses the -text tokens for text and the fills for borders", () => {
    render(<Toaster />);
    for (const [type, token] of [["success", "done"], ["error", "critical"], ["info", "progress"], ["warning", "blocked"]]) {
      expect(seen.style[`--${type}-text`]).toBe(`var(--status-${token}-text)`);
      expect(seen.style[`--${type}-border`]).toBe(`var(--status-${token})`);
    }
  });
});

// USMCPO-117 A: the reason the ticket's 1.1:1 toast text does not happen. The
// root layout passes `richColors`, and sonner's rich-colours rule makes the
// description inherit the toast's text colour, which is what the inline style
// below sets. So the wrapper must pass the prop through and set every pair;
// a pair left unset falls back to sonner's own, OS-following colours.
describe("Toaster rich colours", () => {
  it("passes richColors (and any other prop) through to sonner", () => {
    render(<Toaster richColors position="top-right" />);
    expect(seen.props.richColors).toBe(true);
    expect(seen.props.position).toBe("top-right");
  });

  it("sets the plain toast's ground and text, and each typed toast's", () => {
    render(<Toaster richColors />);
    expect(seen.style["--normal-bg"]).toBe("var(--overlay)");
    expect(seen.style["--normal-text"]).toBe("var(--text)");
    for (const [type, token] of [["success", "done"], ["error", "critical"], ["info", "progress"], ["warning", "blocked"]]) {
      expect(seen.style[`--${type}-bg`], `--${type}-bg`).toBe("var(--overlay)");
      expect(seen.style[`--${type}-text`], `--${type}-text`).toBe(`var(--status-${token}-text)`);
    }
  });
});
