// @vitest-environment node
//
// A batch marker makes a rule's runs count as one toward its five-minute
// budget. Only the batch commit service, which creates many items from one
// person's click, may make one; anything else could use it to dodge the budget.
import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";

const COMMIT = "src/lib/work-items/batch/commit.server.ts";
const HELPER = "src/lib/automation/batch-marker.ts";

export function filesCallingMarker(read: (f: string) => string = (f) => readFileSync(f, "utf8"), extra: string[] = []): string[] {
  return [...globSync("src/**/*.{ts,tsx}"), ...extra]
    .filter((f) => f !== HELPER && !/\.(test|spec)\.tsx?$/.test(f))
    .filter((f) => /\bbatchCorrelationId\b/.test(read(f)))
    .sort();
}

describe("only the batch commit makes a batch marker", () => {
  it("the commit service is the only file that uses batchCorrelationId", () => {
    expect(filesCallingMarker()).toEqual([COMMIT]);
  });

  it("would catch another file that uses it", () => {
    const planted = "src/lib/import/planted.ts";
    const read = (f: string) => (f === planted ? `import { batchCorrelationId } from "@/lib/automation/batch-marker";\n` : readFileSync(f, "utf8"));
    expect(filesCallingMarker(read, [planted])).toContain(planted);
  });
});
