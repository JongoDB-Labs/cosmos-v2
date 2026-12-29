// The chunk-reload notice needs a toaster on every route.
//
// <ChunkReloadGuard /> is mounted in the ROOT layout, so it catches a
// post-deploy ChunkLoadError on every route, the sign-in pages included. When
// the user has unsaved input it does not reload; it shows a toast and waits
// for them to click Reload. sonner only delivers a toast to a <Toaster> that
// is mounted at that moment, so a toaster scoped to (dashboard) left the
// pre-login pages with neither the reload nor the notice: a tab stuck on a
// dead chunk. Hence: the toaster lives beside the guard, and only there (two
// mounted toasters render every toast twice).
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const APP = join(process.cwd(), "src/app");

function layouts(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...layouts(path));
    else if (e.name === "layout.tsx") out.push(path);
  }
  return out;
}

// Comments name the component while explaining the rule; don't count them.
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

describe("toaster mount", () => {
  it("is in the root layout, beside the chunk-reload guard", () => {
    const root = code(join(APP, "layout.tsx"));
    expect(root).toMatch(/<ChunkReloadGuard\s*\/>/);
    expect(root).toMatch(/<Toaster\b/);
  });

  it("is mounted by no other layout", () => {
    const others = layouts(APP)
      .filter((p) => p !== join(APP, "layout.tsx"))
      .filter((p) => /<Toaster\b/.test(code(p)))
      .map((p) => relative(process.cwd(), p));
    expect(others).toEqual([]);
  });
});

// USMCPO-117 A: the toast text is readable because of `richColors`, not by luck.
// sonner's own description colours (#3f3f3f light / #e8e8e8 dark) follow the
// OS, not the app, and measure 1.1:1 when the two disagree. Every toast here
// gets `data-rich-colors="true"`, and sonner's rich-colours rule
// (`[data-rich-colors='true'][data-sonner-toast][data-styled='true']
// [data-description] { color: inherit }`) outranks both theme rules, so the
// description inherits our --text / --*-text tokens (ui/sonner.tsx). That holds
// only while the one toaster sets `richColors` and no toast opts out of it or
// turns on a part sonner still colours by the OS theme (the close button, the
// cancel button) or by its own palette (`invert`, `unstyled`).
const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "__tests__" || path === join(SRC, "plugins")) continue;
      out.push(...sourceFiles(path));
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.(ts|tsx)$/.test(e.name)) out.push(path);
  }
  return out;
}

const parse = (path: string) =>
  ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Local names a file binds `toast` from "sonner" to (`import { toast }`, `import { toast as t }`). */
function toastNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== "sonner") continue;
    const b = st.importClause?.namedBindings;
    if (b && ts.isNamedImports(b)) {
      for (const el of b.elements) if ((el.propertyName ?? el.name).text === "toast") names.add(el.name.text);
    }
  }
  return names;
}

const FORBIDDEN = new Set(["closeButton", "cancel", "invert", "unstyled"]);

/** Every `toast(...)` / `toast.x(...)` call, and the options it sets that undo the reason above. */
function toastCalls(sf: ts.SourceFile, names: Set<string>) {
  const calls: Array<{ line: number; bad: string[] }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isToast =
        (ts.isIdentifier(callee) && names.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && names.has(callee.expression.text));
      if (isToast) {
        const bad: string[] = [];
        for (const arg of node.arguments) {
          if (!ts.isObjectLiteralExpression(arg)) continue;
          for (const prop of arg.properties) {
            const name = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : "";
            if (FORBIDDEN.has(name)) bad.push(name);
            if (name === "richColors" && !(ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.TrueKeyword)) {
              bad.push(`richColors: ${ts.isPropertyAssignment(prop) ? prop.initializer.getText(sf) : "(shorthand)"}`);
            }
          }
        }
        calls.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, bad });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

describe("toasts keep sonner's rich colours (USMCPO-117 A)", () => {
  it("the one <Toaster> in the root layout sets richColors", () => {
    const sf = parse(join(APP, "layout.tsx"));
    const toasters: ts.JsxSelfClosingElement[] = [];
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(sf) === "Toaster") {
        toasters.push(node as ts.JsxSelfClosingElement);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(toasters.length).toBe(1);
    const attr = toasters[0].attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "richColors",
    );
    expect(attr, "<Toaster> has no richColors").toBeDefined();
    // Bare `richColors` or `richColors={true}`; `{false}` or a variable is not it.
    const init = attr!.initializer;
    expect(init === undefined || (ts.isJsxExpression(init) && init.expression?.kind === ts.SyntaxKind.TrueKeyword)).toBe(true);
  });

  it("no toast turns richColors off or sets closeButton, cancel, invert or unstyled", () => {
    let calls = 0;
    const offenders: string[] = [];
    for (const path of sourceFiles(SRC)) {
      const sf = parse(path);
      const names = toastNames(sf);
      if (!names.size) continue;
      for (const c of toastCalls(sf, names)) {
        calls++;
        if (c.bad.length) offenders.push(`${relative(process.cwd(), path)}:${c.line} ${c.bad.join(", ")}`);
      }
    }
    // Positive control: the scan really sees the app's toasts (well over 100 today).
    expect(calls).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  });
});
