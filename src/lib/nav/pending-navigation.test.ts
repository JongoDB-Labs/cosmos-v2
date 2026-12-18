// @vitest-environment jsdom
//
// USMCPO-73. jsdom keeps the history.state it is given, so each replaceState
// below passes a new object, as Next does for every navigation it shows.
import { beforeEach, describe, expect, it, vi } from "vitest";

const HERE = "/acme/projects/P1/boards/b1";
let nav: typeof import("./pending-navigation");

beforeEach(async () => {
  window.history.replaceState({}, "", HERE);
  vi.resetModules();
  nav = await import("./pending-navigation");
});

describe("isLeavingPage", () => {
  it("is false when no navigation has started", () => {
    expect(nav.isLeavingPage(HERE)).toBe(false);
  });

  it("is true once a navigation to another path starts", () => {
    nav.noteNavigationStart("/acme/projects/P1/settings?tab=x");
    expect(nav.isLeavingPage(HERE)).toBe(true);
  });

  it("is false for the same path with another query", () => {
    nav.noteNavigationStart(`${HERE}?q=item`);
    expect(nav.isLeavingPage(HERE)).toBe(false);
  });

  it("is false again once history.state is replaced (landed back here, or cancelled)", () => {
    nav.noteNavigationStart("/acme/projects/P1");
    window.history.replaceState({}, "", HERE);
    expect(nav.isLeavingPage(HERE)).toBe(false);
  });

  it("stays true when an in-page anchor jump sets history.state to null", () => {
    nav.noteNavigationStart("/acme/projects/P1/settings");
    window.history.replaceState(null, "", `${HERE}#main`);
    expect(nav.isLeavingPage(HERE)).toBe(true);
  });

  it("is true when the address bar is already on another path", () => {
    window.history.replaceState({}, "", "/acme/projects/P1/settings");
    expect(nav.isLeavingPage(HERE)).toBe(true);
  });
});
