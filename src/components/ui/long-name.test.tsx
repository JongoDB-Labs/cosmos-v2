// @vitest-environment jsdom
// USMCPO-96: the shared long-name pieces. jsdom has no layout, so this pins the
// classes; e2e/long-team-names.spec.ts measures the real boxes.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { CutName, LONG_NAME_LIST, LONG_NAME_SEARCH_LIST, LONG_NAME_TEXT } from "./long-name";

afterEach(cleanup);

const LONG = "W".repeat(80);

describe("long-name", () => {
  it("CutName shows the name on one line, with the full name in its tooltip", () => {
    render(<CutName name={LONG} />);
    const el = screen.getByText(LONG);
    expect(el).toHaveAttribute("title", LONG);
    expect(el).toHaveClass("truncate");
  });

  it("exports the same list classes as the header picker (USMCPO-88)", () => {
    expect(LONG_NAME_LIST).toBe("w-max min-w-(--anchor-width) max-w-[min(20rem,calc(100vw-2rem))]");
    expect(LONG_NAME_SEARCH_LIST).toBe("w-[max(var(--anchor-width),min(20rem,calc(100vw-2rem)))] min-w-[12rem]");
    expect(LONG_NAME_TEXT).toBe("min-w-0 whitespace-normal [overflow-wrap:anywhere]");
  });
});
