import { describe, expect, it } from "vitest";
import { isPlainObject, isTeamLayout } from "./team-layout";

describe("isPlainObject", () => {
  it.each([
    [{}, true],
    [{ a: 1 }, true],
    [null, false],
    [[], false],
    ["x", false],
    [1, false],
    [undefined, false],
  ])("%j → %s", (v, want) => {
    expect(isPlainObject(v)).toBe(want);
  });
});

describe("isTeamLayout", () => {
  it.each([
    [null, false],
    [[], false],
    ["teamLayout", false],
    [{}, false],
    [{ teamLayout: false }, false],
    [{ teamLayout: "true" }, false],
    [{ teamLayout: 1 }, false],
    [{ teamLayout: true }, true],
  ])("settings %j → %s", (settings, want) => {
    expect(isTeamLayout({ settings })).toBe(want);
  });
});
