// @vitest-environment node
import { describe, expect, it } from "vitest";
import { BURN_BAR, BURN_TEXT, burnState } from "./burn-state";

describe("burnState (USMCPO-110)", () => {
  it("over 100% is over, at or above the warn line is warn, else ok", () => {
    expect([84, 85, 100, 101].map((p) => burnState(p, 85))).toEqual(["ok", "warn", "warn", "over"]);
    expect([79, 80, 100, 101].map((p) => burnState(p, 80))).toEqual(["ok", "warn", "warn", "over"]);
  });

  it("bars take the base fill tokens and the % text the readable -text inks", () => {
    expect(BURN_BAR).toEqual({ ok: "var(--status-done)", warn: "var(--status-blocked)", over: "var(--status-critical)" });
    expect(BURN_TEXT).toEqual({ ok: "var(--status-done-text)", warn: "var(--status-blocked-text)", over: "var(--danger)" });
  });
});
