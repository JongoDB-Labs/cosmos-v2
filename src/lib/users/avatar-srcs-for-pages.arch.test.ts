import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * `avatarSrcsForPages` converts avatars WITHOUT the caller rule `avatarSrcs`
 * applies (an API key without `read`, or a project-scoped key, must keep the
 * stored value for people it cannot fetch). That is only right where the
 * reader is always a signed-in browser: a server page, or `"use cache"` data
 * that only pages render. So only those files may name it, and an API route
 * cannot skip the rule by reaching for the shorter call.
 *
 * Read from the syntax tree: any identifier with the name counts (a call, an
 * import, a re-export), a comment or string does not.
 */

const ALLOWED = new Set([
  // Its own definition and unit tests.
  "src/lib/users/avatar-srcs.server.ts",
  "src/lib/users/avatar-srcs.server.test.ts",
  // Project managers on the dashboard's project cards (`"use cache"`, pages only).
  "src/lib/cache/queries.ts",
  // The Team page (a server component).
  "src/app/(dashboard)/[orgSlug]/team/page.tsx",
]);

const NAME = "avatarSrcsForPages";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function names(fileName: string, text: string): boolean {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isIdentifier(n) && n.text === NAME) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

describe("the scanner (controls)", () => {
  it("sees a call and an import, not a comment or a string", () => {
    expect(names("a.ts", `import { ${NAME} } from "x"; await ${NAME}(o, u);`)).toBe(true);
    expect(names("a.ts", `import { ${NAME} as f } from "x";`)).toBe(true);
    expect(names("a.ts", `// ${NAME}(o, u)\nconst s = "${NAME}";`)).toBe(false);
  });
});

describe("avatarSrcsForPages stays on pages", () => {
  it("is named only in the allowed files (this test aside)", () => {
    const files = sourceFiles("src")
      .map((f) => f.split("\\").join("/"))
      .filter((f) => f !== "src/lib/users/avatar-srcs-for-pages.arch.test.ts");
    const offenders = files.filter((f) => !ALLOWED.has(f) && names(f, readFileSync(f, "utf8")));
    expect(
      offenders,
      "Only server pages and page-only cached data may skip the caller rule. " +
        "In an API route or shared server code, call `avatarSrcs(ctx, orgId, users)`.",
    ).toEqual([]);
  });
});
