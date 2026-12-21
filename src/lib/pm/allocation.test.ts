import { describe, it, expect } from "vitest";
import { allocationStatus, formatTotal, isValidPercent, projectedTotal } from "./allocation";

describe("allocationStatus", () => {
  it("is over only above 100", () => {
    expect(allocationStatus(0)).toBe("ok");
    expect(allocationStatus(100)).toBe("ok");
    expect(allocationStatus(101)).toBe("over");
  });
});

describe("projectedTotal", () => {
  it("replaces this project's %, never adds to it", () => {
    expect(projectedTotal({ total: 110 }, 60, 30)).toBe(80);
    expect(projectedTotal({ total: 110 }, 60, 60)).toBe(110);
  });
  it("counts an empty box and an unset current % as 0", () => {
    expect(projectedTotal({ total: 50 }, null, 20)).toBe(70);
    expect(projectedTotal({ total: 50 }, 20, null)).toBe(30);
    expect(projectedTotal({ total: 50 }, undefined, undefined)).toBe(50);
  });
});

describe("formatTotal / isValidPercent", () => {
  it("says 'not set' when nothing is set, and 0% for an explicit 0", () => {
    expect(formatTotal(0, false)).toBe("not set");
    expect(formatTotal(0, true)).toBe("0%");
  });
  it("accepts whole numbers 0–100 only", () => {
    expect([0, 27, 100].every(isValidPercent)).toBe(true);
    expect([-1, 101, 2.5, Number.NaN].some(isValidPercent)).toBe(false);
  });
});
