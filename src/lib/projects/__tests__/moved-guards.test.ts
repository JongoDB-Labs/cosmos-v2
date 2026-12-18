// @vitest-environment node
//
// Two lists built from the source, so a new path can't miss the moved-project
// rules (src/lib/projects/moved.ts) without a test saying so.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "__tests__") continue;
      walk(p, out);
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$|\.testkit\.ts$|\.spec\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const FILES = walk(join(ROOT, "src")).map((p) => ({ rel: relative(ROOT, p), src: readFileSync(p, "utf8") }));

/** Source with comments stripped, so prose is never read as code. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("every place that reads a typed ticket id is reviewed", () => {
  // A key pattern (`[A-Za-z][A-Za-z0-9_]*-` and the like), the number read from
  // the end of a cell, or a call of the shared parsers.
  const KEY = /\[A-Za-z\]\[A-Za-z0-9_\]\*|\[A-Z\]\[A-Z0-9_\]\*|parseTicketQuery\(|resolveTicketKey\(|\/-\(\\d\+\)\\s\*\$\//;

  /** Each file, and what it does with an old id of a moved project. */
  const REVIEWED: Record<string, string> = {
    "src/lib/work-items/query/ticket-key.server.ts": "lookup 1+2: row route and findReadableWorkItem, shared",
    "src/app/api/v1/orgs/[orgId]/work-items/[itemId]/row/route.ts": "lookup 1, through resolveTicketKey",
    "src/lib/work-items/query/readable-item.server.ts": "lookup 2, through resolveTicketKey",
    "src/lib/query/resolve.server.ts": "lookup 3: query values",
    "src/lib/query/suggest.server.ts": "lookup 4: editor suggestions",
    "src/components/work-items/cql/cql-editor.tsx": "lookup 4: matches `match`, asks again on ticket ids",
    "src/lib/mentions/registry.server.ts": "lookup 5: ⌘K and @ search",
    "src/lib/mentions/ticket-query.ts": "the parser itself; callers decide",
    "src/lib/work-items/batch/parents.server.ts": "lookup 6: batch parent search",
    "src/lib/import/import-engine.ts": "lookup 7: import parent column",
  };

  const found = FILES.filter((f) => KEY.test(code(f.src))).map((f) => f.rel).sort();

  it("finds all seven lookups (guards the guard)", () => {
    for (const f of Object.keys(REVIEWED)) expect(found, f).toContain(f);
  });

  it("no file reads a ticket id without being on the reviewed list", () => {
    const unreviewed = found.filter((f) => !(f in REVIEWED));
    expect(unreviewed, "decide what an old id of a moved project does here, then add the file to REVIEWED").toEqual([]);
  });
});

describe("every function that creates a ticket numbers it through the allocator", () => {
  // The allocator refuses a moved project (allocate.ts), so a create that
  // numbers its ticket any other way could land in one. Checked per function,
  // not per file: a second create function in a file that already calls the
  // allocator elsewhere would otherwise pass.
  const WRITER = "src/lib/work-items/write.server.ts";
  const CREATE = /\bcreateWorkItemRows?\s*\(/;
  const ALLOCATE = /\ballocateTicketNumbers?\s*\(/;

  /** Top-level functions (declarations, and `const x = ` functions), each with its body, read by the TypeScript parser. */
  function functionsOf(src: string): { name: string; body: string }[] {
    const sf = ts.createSourceFile("x.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const out: { name: string; body: string }[] = [];
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.body) out.push({ name: st.name?.text ?? "(default)", body: st.body.getText(sf) });
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
            out.push({ name: d.name.getText(sf), body: d.initializer.body.getText(sf) });
          }
        }
      }
    }
    return out;
  }

  const callers = FILES.filter((f) => f.rel !== WRITER && !f.rel.includes("/seed") && CREATE.test(code(f.src)));

  it("finds the create paths (guards the guard)", () => {
    expect(callers.length).toBeGreaterThanOrEqual(10);
  });

  it.each(callers.map((f) => [f.rel, f] as const))("%s", (_rel, f) => {
    // Each top-level function that creates a ticket must also allocate.
    const fns = functionsOf(f.src).filter((fn) => CREATE.test(code(fn.body)));
    expect(fns.length, "no function found around the create call").toBeGreaterThan(0);
    for (const fn of fns) expect(ALLOCATE.test(code(fn.body)), `${fn.name} creates a ticket without the allocator`).toBe(true);
    // Nor reads the highest number itself and adds one (the bug the allocator replaced).
    expect(f.src).not.toContain("_max: { ticketNumber: true }");
  });

  it("a create without the allocator would be caught", () => {
    const sample = "async function a(tx) { const n = await allocateTicketNumber(tx, w); await createWorkItemRow(tx, d); }\n" +
      "export const b = async (tx) => { await createWorkItemRow(tx, { ticketNumber: 7 }); };";
    const bad = functionsOf(sample).filter((fn) => CREATE.test(fn.body) && !ALLOCATE.test(fn.body)).map((fn) => fn.name);
    expect(bad).toEqual(["b"]);
  });
});
