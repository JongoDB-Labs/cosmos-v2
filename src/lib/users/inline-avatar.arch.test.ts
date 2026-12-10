import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * A file under src/app or src/lib that selects `avatarUrl: true` must send it
 * through `avatarSrc(`, `avatarSrcs(` or `avatarSrcsForPages(` (src/lib/users/),
 * or be listed in PERMANENT with its reason.
 *
 * Avatars are stored as `data:` URIs. Sent as is, every row that names a user
 * carries the image bytes, and base64 does not compress: a few users' avatars
 * were most of a 16 MB board payload. `avatarSrc` swaps them for a URL to the
 * avatar endpoint, which the browser fetches once and caches.
 *
 * File-level on purpose: it stops NEW select sites, not a regression inside a
 * file that already calls the helper. The routes' own payload tests guard that.
 *
 * Gaps it cannot see, which the payload tests (`*.db.test.ts`) cover instead:
 * - a file that converts one select but not another (work-items POST once
 *   did: its GET called the helper, so the file passed);
 * - a file that selects in a shared constant and converts in a helper that a
 *   route must remember to call (the deliverables routes call
 *   `withOwnerAvatars` from src/lib/pm/deliverable-owner.server.ts);
 * - an `include` of a whole user (`include: { user: true }`), which selects
 *   `avatarUrl` without naming it. The dashboard layout
 *   (`src/app/(dashboard)/layout.tsx`) is one: it sends the viewer's own
 *   avatar inline on purpose, because the layout spans orgs and a membership
 *   alone does not prove this session may open that org's avatar endpoint.
 *
 * Read from the syntax tree, so a comment or string that mentions either the
 * select or the helper does not count.
 */

const ROOTS = ["src/app", "src/lib"];

/** Never converted, with the reason. */
const PERMANENT: Record<string, string> = {
  "src/app/api/v1/orgs/[orgId]/users/[userId]/avatar/route.ts":
    "The avatar endpoint itself: it reads the stored value to serve the bytes.",
  "src/app/api/v1/me/route.ts":
    "The profile form echoes `avatarUrl` back on save, and `avatarUrlSchema` rejects a relative path.",
  "src/lib/auth/session.ts":
    "Feeds the current user's own profile, which is echoed back like /me.",
  "src/app/api/v1/orgs/[orgId]/export/json/route.ts":
    "The org's JSON archive must work offline, so it carries each picture itself.",
  "src/app/(dashboard)/[orgSlug]/settings/profile/page.tsx":
    "Feeds the profile form, which echoes `avatarUrl` back on save like /me.",
};

/** The helpers that swap a stored avatar for a URL (src/lib/users/). */
const CONVERTERS = new Set(["avatarSrc", "avatarSrcs", "avatarSrcsForPages"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Does the file select `avatarUrl: true`, and does it call one of the CONVERTERS? */
export function scan(fileName: string, text: string): { selects: boolean; converts: boolean } {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let selects = false;
  let converts = false;
  const visit = (n: ts.Node) => {
    if (
      ts.isPropertyAssignment(n) &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
      n.name.text === "avatarUrl" &&
      n.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) selects = true;
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      CONVERTERS.has(n.expression.text)
    ) converts = true;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { selects, converts };
}

describe("the scanner (controls)", () => {
  it("sees a select and a conversion in code", () => {
    expect(scan("a.ts", "f({ select: { avatarUrl: true } }); avatarSrc(o, u, s);")).toEqual({ selects: true, converts: true });
    expect(scan("a.ts", "await avatarSrcs(ctx, o, users)")).toEqual({ selects: false, converts: true });
    expect(scan("a.ts", "await avatarSrcsForPages(o, users)")).toEqual({ selects: false, converts: true });
    expect(scan("a.ts", "await avatarSrcsLater(o, users)")).toEqual({ selects: false, converts: false });
  });

  it("ignores both in comments and strings, and keeps a URL string intact", () => {
    const text = [
      "// select: { avatarUrl: true } then avatarSrc(o, u, s)",
      "/* avatarSrcs(o, users) */",
      'const u = "https://x/avatarSrc(";',
      "f({ select: { avatarUrl: true } });",
    ].join("\n");
    expect(scan("a.ts", text)).toEqual({ selects: true, converts: false });
  });
});

describe("avatar selects go through avatarSrc", () => {
  const files = ROOTS.flatMap(sourceFiles).map((f) => f.split("\\").join("/")).sort();
  const scanned = files.map((f) => ({ f, ...scan(f, readFileSync(f, "utf8")) }));
  const inlining = scanned.filter((s) => s.selects && !s.converts).map((s) => s.f);

  it("no new file inlines avatar bytes", () => {
    const unexpected = inlining.filter((f) => !(f in PERMANENT));
    expect(
      unexpected,
      "This file selects `avatarUrl` and returns it as stored. Pass it through " +
        "`avatarSrcs()` from src/lib/users/ (`avatarSrcsForPages()` on a server page).",
    ).toEqual([]);
  });

  it("has no stale permanent exception", () => {
    expect(Object.keys(PERMANENT).filter((f) => !inlining.includes(f))).toEqual([]);
  });
});
