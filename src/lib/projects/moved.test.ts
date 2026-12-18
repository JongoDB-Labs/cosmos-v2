import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  movedToOf,
  movedNumber,
  sameProjectId,
  withoutMovedTo,
  PROJECT_MOVED_TEXT,
  PROJECT_MOVED_DELETE_TEXT,
  PROJECT_MOVED_TARGET_DELETE_TEXT,
} from "./moved";
import { VERBATIM_REFUSALS } from "@/lib/ai/egress/refusal";

const NEW = "1e5fd279-0000-4000-8000-00000000abcd";
const good = { projectId: NEW, offset: 1000, maxNumber: 50 };

describe("the fixed texts", () => {
  it("name no project", () => {
    for (const t of [PROJECT_MOVED_TEXT, PROJECT_MOVED_DELETE_TEXT, PROJECT_MOVED_TARGET_DELETE_TEXT]) {
      expect(t).not.toMatch(/[A-Z]{2,}/);
      expect(t).not.toMatch(/[0-9a-f]{8}-/i);
      expect(t).not.toContain("${");
    }
  });

  it("the moved text may be passed to the assistant word for word", () => {
    expect(VERBATIM_REFUSALS.has(PROJECT_MOVED_TEXT)).toBe(true);
  });

  it("every copy written out in the assistant tools equals PROJECT_MOVED_TEXT", () => {
    // The refusal arch test reads only string literals, so the text is written
    // out in each tool; this keeps every copy equal to the constant.
    const files = ["src/lib/ai/executors/work-items.ts", "src/lib/ai/tool-executor.ts"];
    const copies = files.flatMap((f) =>
      [...readFileSync(join(process.cwd(), f), "utf8").matchAll(/error:\s*"(This project moved[^"]*)"/g)].map((m) => m[1]),
    );
    expect(copies.length).toBeGreaterThanOrEqual(3);
    for (const c of copies) expect(c).toBe(PROJECT_MOVED_TEXT);
  });
});

describe("movedToOf", () => {
  it("reads a good marker, the project id in lower case", () => {
    expect(movedToOf({ movedTo: good })).toEqual(good);
    expect(movedToOf({ a: 1, movedTo: { ...good, projectId: NEW.toUpperCase() } })).toEqual(good);
    expect(movedToOf({ movedTo: { ...good, offset: 0 } })).toEqual({ ...good, offset: 0 });
    const top = { ...good, offset: 2_147_483_597, maxNumber: 50 };
    expect(movedToOf({ movedTo: top })).toEqual(top);
  });

  it.each([
    ["no settings", null],
    ["settings an array", [good]],
    ["no marker", { a: 1 }],
    ["marker null", { movedTo: null }],
    ["marker a string", { movedTo: "x" }],
    ["missing projectId", { movedTo: { offset: 1, maxNumber: 1 } }],
    ["projectId not a uuid", { movedTo: { ...good, projectId: "NEW" } }],
    ["missing offset", { movedTo: { projectId: NEW, maxNumber: 1 } }],
    ["offset a string", { movedTo: { ...good, offset: "1000" } }],
    ["negative offset", { movedTo: { ...good, offset: -1 } }],
    ["fractional offset", { movedTo: { ...good, offset: 1.5 } }],
    ["maxNumber zero", { movedTo: { ...good, maxNumber: 0 } }],
    ["maxNumber a string", { movedTo: { ...good, maxNumber: "50" } }],
    ["maxNumber past int4", { movedTo: { ...good, maxNumber: 2 ** 31 } }],
    ["offset + maxNumber past int4", { movedTo: { ...good, offset: 2_147_483_600, maxNumber: 100 } }],
  ])("%s → no marker", (_name, settings) => {
    expect(movedToOf(settings)).toBeNull();
  });
});

describe("movedNumber", () => {
  it("adds the offset inside 1..maxNumber", () => {
    expect(movedNumber(good, 1)).toBe(1001);
    expect(movedNumber(good, 50)).toBe(1050);
  });

  it("is null outside the range", () => {
    expect(movedNumber(good, 0)).toBeNull();
    expect(movedNumber(good, 51)).toBeNull();
    expect(movedNumber(good, -3)).toBeNull();
    expect(movedNumber(good, 1.5)).toBeNull();
  });

  it("is null when the new number does not fit int4", () => {
    const big = { projectId: NEW, offset: 2_147_483_600, maxNumber: 100 };
    expect(movedNumber(big, 47)).toBe(2_147_483_647);
    expect(movedNumber(big, 48)).toBeNull();
  });
});

describe("sameProjectId", () => {
  it("ignores letter case", () => {
    expect(sameProjectId(NEW, NEW.toUpperCase())).toBe(true);
    expect(sameProjectId(NEW, "1e5fd279-0000-4000-8000-00000000abce")).toBe(false);
  });
});

describe("withoutMovedTo", () => {
  it("drops the marker and keeps the rest", () => {
    expect(withoutMovedTo({ a: 1, movedTo: good })).toEqual({ a: 1 });
    expect(withoutMovedTo({ movedTo: null })).toEqual({});
  });

  it("leaves settings without one as they are", () => {
    const s = { a: 1 };
    expect(withoutMovedTo(s)).toBe(s);
    expect(withoutMovedTo(undefined)).toBeUndefined();
  });

  it("does not change the object it was given", () => {
    const s = { a: 1, movedTo: good };
    withoutMovedTo(s);
    expect(s.movedTo).toBe(good);
  });
});
