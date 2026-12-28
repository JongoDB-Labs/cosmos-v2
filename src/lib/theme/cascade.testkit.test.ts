// @vitest-environment node
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";
import { ratio } from "./cascade.testkit";

describe("cascade.testkit ratio()", () => {
  it("matches contrastRatio on 6-digit hex", () => {
    expect(ratio("#991B1B", "#FFFFFF")).toBe(contrastRatio("#991B1B", "#FFFFFF"));
  });

  it("reads the other literal forms the raw helper turns into NaN", () => {
    expect(Number.isNaN(contrastRatio("#fff", "#000"))).toBe(true); // why ratio() exists
    expect(ratio("#fff", "#000")).toBeCloseTo(21, 5);
    expect(ratio("rgb(255 255 255)", "#000000")).toBeCloseTo(21, 5);
  });

  it("throws on a colour it cannot read, or one you can see through", () => {
    expect(() => ratio("var(--danger)", "#000000")).toThrow(/not a literal colour/);
    expect(() => ratio("#991B1B", "")).toThrow(/not a literal colour/);
    expect(() => ratio("rgb(0 0 0 / 0.5)", "#FFFFFF")).toThrow(/opaque/);
  });
});
