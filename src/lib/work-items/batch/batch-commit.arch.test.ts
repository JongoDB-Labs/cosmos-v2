// @vitest-environment node
//
// Only a person's click commits a plan of many work items. The assistant may
// draft a plan, but nothing it runs may create the items: no module under
// src/lib/ai may import the commit service, directly or through a module of
// its own that does.
import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const COMMIT = "src/lib/work-items/batch/commit.server.ts";

/** The source files a module imports (alias and relative), resolved to paths. */
function importsOf(file: string, src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
    const spec = m[1] ?? m[2];
    let base: string | null = null;
    if (spec.startsWith("@/")) base = join("src", spec.slice(2));
    else if (spec.startsWith(".")) base = normalize(join(dirname(file), spec));
    if (!base) continue;
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
      if (globSync(candidate).length) out.push(candidate);
    }
  }
  return out;
}

/** Files under src/lib/ai that reach `target` through imports. */
export function aiModulesReaching(target: string, read: (f: string) => string = (f) => readFileSync(f, "utf8")): string[] {
  const reaches = new Map<string, boolean>();
  const visit = (file: string, path: Set<string>): boolean => {
    if (file === target) return true;
    const known = reaches.get(file);
    if (known !== undefined) return known;
    if (path.has(file) || !file.startsWith("src/")) return false;
    path.add(file);
    let src: string;
    try {
      src = read(file);
    } catch {
      return false;
    }
    const hit = importsOf(file, src).some((f) => visit(f, path));
    path.delete(file);
    reaches.set(file, hit);
    return hit;
  };
  return globSync("src/lib/ai/**/*.{ts,tsx}")
    .filter((f) => !/\.(test|spec)\.tsx?$/.test(f))
    .filter((f) => visit(f, new Set()))
    .sort();
}

describe("only a person commits a plan of work items", () => {
  it("the commit module exists where this test looks", () => {
    expect(globSync(COMMIT)).toEqual([COMMIT]);
  });

  it("nothing under src/lib/ai imports the commit service", () => {
    expect(aiModulesReaching(COMMIT)).toEqual([]);
  });

  it("would catch an assistant module that imports it", () => {
    const planted = "src/lib/ai/executors/work-items.ts";
    const read = (f: string) =>
      f === planted ? `import { commitBatch } from "@/lib/work-items/batch/commit.server";\n` : readFileSync(f, "utf8");
    expect(aiModulesReaching(COMMIT, read)).toContain(planted);
  });
});
