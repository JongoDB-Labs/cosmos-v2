// @vitest-environment jsdom
// USMCPO-96: the shared long-name pieces. jsdom has no layout, so this pins the
// classes; e2e/long-team-names.spec.ts measures the real boxes.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

  it("pins the shared class strings", () => {
    expect(LONG_NAME_LIST).toBe("w-max min-w-(--anchor-width) max-w-[min(20rem,calc(100vw-2rem))]");
    expect(LONG_NAME_SEARCH_LIST).toBe("w-[max(var(--anchor-width),min(20rem,calc(100vw-2rem)))] min-w-[12rem]");
    expect(LONG_NAME_TEXT).toBe("min-w-0 whitespace-normal [overflow-wrap:anywhere]");
  });

  // USMCPO-108: the header picker must use the shared strings, not its own copy,
  // so a change here reaches it too.
  it("the header picker uses the shared strings, not a copy", () => {
    const src = readFileSync(join(process.cwd(), "src/components/projects/team-picker.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.replace(/(^|\s)\/\/.*$/, ""))
      .join("\n");
    const count = (needle: string) => src.split(needle).length - 1;
    const fix = "src/components/projects/team-picker.tsx must import LONG_NAME_LIST and LONG_NAME_TEXT";
    expect(src, fix).toMatch(
      /import\s*\{[^}]*\bLONG_NAME_LIST\b[^}]*\}\s*from\s*"@\/components\/ui\/long-name"/,
    );
    expect(src, fix).toMatch(
      /import\s*\{[^}]*\bLONG_NAME_TEXT\b[^}]*\}\s*from\s*"@\/components\/ui\/long-name"/,
    );
    expect(count("className={LONG_NAME_LIST}"), "the list popup uses LONG_NAME_LIST").toBe(1);
    expect(count("className={LONG_NAME_TEXT}"), "both row kinds use LONG_NAME_TEXT").toBe(2);
    expect(src, "no copy of LONG_NAME_LIST").not.toContain(LONG_NAME_LIST);
    expect(src, "no copy of LONG_NAME_TEXT").not.toContain(LONG_NAME_TEXT);
  });
});
