// @vitest-environment jsdom
//
// USMCPO-110: "This board shows no items" was amber text on the SOLID amber
// fill (about 4.2:1 in light and 1.7:1 in dark). It is now the Badge pair: the amber text ink on
// a 12% amber tint, which badge-contrast.test.ts checks in every skin.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { BoardScopeNotice } from "./board-scope-notice";

afterEach(cleanup);

describe("BoardScopeNotice colours (USMCPO-110)", () => {
  it("an empty board's notice is the amber text ink on a 12% amber tint", () => {
    render(<BoardScopeNotice scope={{ kind: "invalid", reason: "the saved filter names a deleted field" }} />);
    const classes = screen.getByRole("status").className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["bg-[var(--status-blocked)]/12", "text-[var(--status-blocked-text)]"]));
    expect(classes).not.toContain("bg-[var(--status-blocked)]");
  });
});
