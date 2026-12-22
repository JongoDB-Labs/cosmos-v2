// @vitest-environment jsdom
//
// USMCPO-73. jsdom keeps the history.state it is given, so each replaceState
// below passes a new object, as Next does for every navigation it shows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

// USMCPO-85: the late address writes on Work Items and Feedback.
describe("runWhenStaying", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs at once when no navigation is pending", () => {
    const act = vi.fn();
    nav.runWhenStaying(HERE, act);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("waits while a move to another path is pending, and runs once it is cancelled", () => {
    const act = vi.fn();
    nav.noteNavigationStart("/acme/inbox");
    nav.runWhenStaying(HERE, act);
    vi.advanceTimersByTime(1000);
    expect(act).not.toHaveBeenCalled();
    window.history.replaceState({}, "", HERE); // cancelled
    vi.advanceTimersByTime(200);
    expect(act).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops the action once the address is on another path, calls onGone once, and stops", () => {
    const act = vi.fn();
    const onGone = vi.fn();
    nav.noteNavigationStart("/acme/inbox");
    nav.runWhenStaying(HERE, act, onGone);
    window.history.replaceState({}, "", "/acme/inbox"); // landed
    vi.advanceTimersByTime(1000);
    expect(act).not.toHaveBeenCalled();
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting when cancelled", () => {
    const act = vi.fn();
    nav.noteNavigationStart("/acme/inbox");
    const cancel = nav.runWhenStaying(HERE, act);
    cancel();
    window.history.replaceState({}, "", HERE);
    vi.advanceTimersByTime(1000);
    expect(act).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not held by a move to the same path", () => {
    const act = vi.fn();
    nav.noteNavigationStart(`${HERE}?q=x`);
    nav.runWhenStaying(HERE, act);
    expect(act).toHaveBeenCalledTimes(1);
  });
});
