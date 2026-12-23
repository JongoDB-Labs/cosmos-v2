// @vitest-environment node
//
// (USMCPO-102) A board's address is /boards/<slug>. A static folder under
// boards/ (today only `new/`, the new-board page) wins over `[boardId]` in
// Next.js, so a board whose slug equals that folder's name can never be opened.
// uniqueBoardSlug skips every slug in RESERVED_BOARD_SLUGS; this test fails if
// a static folder is added under boards/ without reserving its name there.
//
// Known limits: it only looks at the one boards/ folder below, not a second
// boards/ elsewhere, and it treats intercepting folders like `(.)x` as plain
// segments, not groups. Neither exists today.
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESERVED_BOARD_SLUGS } from "../slugify";

const BOARDS_DIR = "src/app/(dashboard)/[orgSlug]/projects/[projectKey]/boards";

/** The static URL segments right below `dir`: route groups `(x)` and parallel
 *  slots `@x` add no URL part, so look through them; private `_x` and dynamic
 *  `[x]` folders are not static segments. */
function staticSegments(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const n = e.name;
    if (n.startsWith("_") || n.startsWith("[")) continue;
    if ((n.startsWith("(") && n.endsWith(")")) || n.startsWith("@")) {
      out.push(...staticSegments(join(dir, n)));
      continue;
    }
    out.push(n);
  }
  return [...new Set(out)].sort();
}

describe("reserved board slugs", () => {
  it("reserves every static folder under boards/", () => {
    const missing = staticSegments(join(process.cwd(), BOARDS_DIR)).filter((s) => !RESERVED_BOARD_SLUGS.has(s));
    expect(
      missing,
      `Add ${JSON.stringify(missing)} to RESERVED_BOARD_SLUGS in src/lib/templates/slugify.ts. ` +
        "Boards that already hold the word need a data migration too, like 20261223120000_reserved_board_slugs.",
    ).toEqual([]);
  });

  it("sees through groups and slots, and skips private and dynamic folders", () => {
    const root = mkdtempSync(join(tmpdir(), "boards-"));
    try {
      for (const d of ["(x)/import", "@slot/import", "_private", "[id]", "[id]/builder"]) {
        mkdirSync(join(root, d), { recursive: true });
      }
      expect(staticSegments(root)).toEqual(["import"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
