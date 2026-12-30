// Every chart's text reads in the app's text colours (USMCPO-117 E).
//
// Recharts colours chart text with the series colour unless told otherwise:
// tooltip rows, legend labels, pie labels. Series colours are picked for marks
// (3:1) and fail 4.5:1 as text. So every file that draws a chart (imports the
// `lazy-recharts` barrel) must route its text through `chart-text.tsx`:
//
// - each `<Tooltip>` spreads `{...CHART_TOOLTIP}` and sets no content or style
//   of its own;
// - each `<Legend>` formatter is an arrow whose returned value IS the
//   `chartLegendText(...)` call (Recharts calls a formatter as
//   `(value, entry, index)`, so the helper is never passed bare);
// - each `<Pie label>` is a `<PieLabel>`;
// - each `<XAxis>`/`<YAxis>` tick has a text-token fill, or no tick fill and a
//   text-token stroke (Recharts draws an unfilled tick in the axis stroke, #666
//   by default); a named const such as `AXIS_TICK` is looked up in the file;
// - each `<ReferenceLine>` label sets a text-token fill (Recharts' default is
//   #808080).
//
// Parsed with the TypeScript compiler, as widgets-do-not-fetch.arch.test.ts
// does: a regex trips on `tickFormatter={(t) => …}` and on nested braces.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const BARREL = "@/components/charts/lazy-recharts";
const CHART_TEXT = "@/components/charts/chart-text";

/** Text colours that pass 4.5:1 on every ground (USMCPO-110 / 114). */
const AXIS_TEXT = new Set(["var(--text-muted)", "var(--color-muted-foreground)", "var(--text)"]);
const isLabelText = (v: string) => AXIS_TEXT.has(v) || v === "var(--danger)" || /^var\(--status-[a-z]+-text\)$/.test(v);

function parse(source: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) ? [full] : [];
  });
}

type JsxTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const unwrap = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e);
const tagName = (el: JsxTag) => el.tagName.getText();
const attrs = (el: JsxTag) => el.attributes.properties;
function attr(el: JsxTag, name: string): ts.JsxAttribute | undefined {
  return attrs(el).find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
}
/** The `{…}` expression an attribute holds, or undefined for a bare string or no value. */
function attrExpr(a: ts.JsxAttribute | undefined): ts.Expression | undefined {
  return a?.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression
    ? unwrap(a.initializer.expression)
    : undefined;
}
/** A string an attribute or property holds: `"x"`, `{"x"}`, or a `const X = "x"` in the file. */
function stringOf(node: ts.Node | undefined, consts: Map<string, ts.Expression>): string | undefined {
  if (!node) return undefined;
  if (ts.isJsxAttribute(node)) {
    if (node.initializer && ts.isStringLiteral(node.initializer)) return node.initializer.text;
    return stringOf(attrExpr(node), consts);
  }
  const e = ts.isExpression(node) ? unwrap(node) : node;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isIdentifier(e) && consts.has(e.text)) return stringOf(consts.get(e.text), consts);
  return undefined;
}
function prop(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === name) return p.initializer;
  }
  return undefined;
}
const isHelperCall = (e: ts.Expression | undefined) => {
  const u = e && unwrap(e);
  return !!u && ts.isCallExpression(u) && ts.isIdentifier(u.expression) && u.expression.text === "chartLegendText";
};
/** `return` statements of this function body, not of functions nested in it. */
function ownReturns(body: ts.Block): ts.ReturnStatement[] {
  const out: ts.ReturnStatement[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isReturnStatement(n)) out.push(n);
    if (ts.isFunctionLike(n)) return;
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(body, visit);
  return out;
}

export interface ChartFile {
  file: string;
  tooltips: number;
  legends: number;
  axes: number;
  problems: string[];
}

/** Every chart-text rule this file breaks, as readable lines. */
export function checkChartFile(source: string, file: string): ChartFile {
  const sf = parse(source, file);
  const problems: string[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const imported = new Set<string>();
  const consts = new Map<string, ts.Expression>();
  const tags: JsxTag[] = [];

  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && n.moduleSpecifier.text === CHART_TEXT) {
      const named = n.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) for (const s of named.elements) imported.add(s.name.text);
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      if (/^(CHART_)?TOOLTIP$/.test(n.name.text)) problems.push(`line ${line(n)}: local ${n.name.text} const (use chart-text's CHART_TOOLTIP)`);
      if (n.initializer) consts.set(n.name.text, unwrap(n.initializer));
    }
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) tags.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);

  let tooltips = 0;
  let legends = 0;
  let axes = 0;
  const needs = new Set<string>();
  for (const el of tags) {
    const at = `line ${line(el)}: <${tagName(el)}>`;
    switch (tagName(el)) {
      case "Tooltip": {
        tooltips++;
        needs.add("CHART_TOOLTIP");
        const spreads = attrs(el).filter(ts.isJsxSpreadAttribute);
        if (!spreads.some((s) => ts.isIdentifier(unwrap(s.expression)) && unwrap(s.expression).getText() === "CHART_TOOLTIP")) {
          problems.push(`${at} does not spread {...CHART_TOOLTIP}`);
        }
        for (const name of ["content", "contentStyle", "itemStyle", "labelStyle"]) {
          if (attr(el, name)) problems.push(`${at} sets ${name}`);
        }
        break;
      }
      case "Legend": {
        legends++;
        needs.add("chartLegendText");
        const f = attrExpr(attr(el, "formatter"));
        if (!f || !ts.isArrowFunction(f)) {
          problems.push(`${at} formatter is not an arrow calling chartLegendText`);
        } else if (ts.isBlock(f.body)) {
          const rets = ownReturns(f.body);
          if (rets.length === 0 || !rets.every((r) => isHelperCall(r.expression))) {
            problems.push(`${at} formatter does not return the chartLegendText(…) call`);
          }
        } else if (!isHelperCall(f.body)) {
          problems.push(`${at} formatter does not return the chartLegendText(…) call`);
        }
        break;
      }
      case "Pie": {
        const label = attr(el, "label");
        if (!label) break;
        needs.add("PieLabel");
        const e = attrExpr(label);
        const ok = !!e && (ts.isJsxSelfClosingElement(e) || ts.isJsxElement(e)) &&
          (ts.isJsxElement(e) ? e.openingElement : e).tagName.getText() === "PieLabel";
        if (!ok && e?.kind !== ts.SyntaxKind.FalseKeyword) problems.push(`${at} label is not a <PieLabel>`);
        break;
      }
      case "XAxis":
      case "YAxis": {
        axes++;
        let tick = attrExpr(attr(el, "tick"));
        if (tick && ts.isIdentifier(tick)) tick = consts.get(tick.text);
        const fill = tick && ts.isObjectLiteralExpression(tick) ? prop(tick, "fill") : undefined;
        if (fill) {
          const v = stringOf(fill, consts);
          if (!v || !AXIS_TEXT.has(v)) problems.push(`${at} tick fill ${v ?? fill.getText()} is not a text token`);
        } else {
          const stroke = stringOf(attr(el, "stroke"), consts);
          if (!stroke || !AXIS_TEXT.has(stroke)) {
            problems.push(`${at} tick has no text-token fill, and its stroke (${stroke ?? "none"}) is not one`);
          }
        }
        break;
      }
      case "ReferenceLine": {
        const label = attrExpr(attr(el, "label"));
        if (!label) break;
        const fill = ts.isObjectLiteralExpression(label) ? stringOf(prop(label, "fill"), consts) : undefined;
        if (!fill || !isLabelText(fill)) problems.push(`${at} label fill ${fill ?? "(none)"} is not a text token`);
        break;
      }
    }
  }
  for (const name of needs) {
    if (!imported.has(name)) problems.push(`does not import ${name} from ${CHART_TEXT}`);
  }
  return { file, tooltips, legends, axes, problems };
}

/** The label object of the `<ReferenceLine>` whose label value starts with `prefix`, as `{ fill }`. */
export function referenceLabelFill(source: string, prefix: string): string[] {
  const sf = parse(source, "x.tsx");
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && tagName(n) === "ReferenceLine") {
      const label = attrExpr(attr(n, "label"));
      if (label && ts.isObjectLiteralExpression(label)) {
        const value = prop(label, "value");
        const text = value && (ts.isTemplateExpression(value) ? value.head.text : stringOf(value, new Map()));
        if (text?.startsWith(prefix)) out.push(stringOf(prop(label, "fill"), new Map()) ?? prop(label, "fill")?.getText() ?? "(none)");
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const chartFiles = walk("src")
  .map((f) => ({ file: relative(".", f).split("\\").join("/"), src: readFileSync(f, "utf8") }))
  .filter((f) => f.src.includes(`"${BARREL}"`) && !f.file.endsWith("lazy-recharts.tsx"));

describe("chart text uses chart-text.tsx (USMCPO-117 E)", () => {
  it("scans every chart file (positive control)", () => {
    const results = chartFiles.map((f) => checkChartFile(f.src, f.file));
    expect(chartFiles.length).toBeGreaterThanOrEqual(12);
    expect(chartFiles.map((f) => f.file)).toEqual(
      expect.arrayContaining([
        "src/components/analytics/analytics-dashboard.tsx",
        "src/components/finance/finance-dashboard.tsx",
        "src/components/pm-dashboard/clin-evm-panel.tsx",
        "src/components/boards/dashboard/widgets/chart-widgets.tsx",
      ]),
    );
    // 21 tooltips in 12 files, 10 legends and 34 axes when this was written.
    expect(results.reduce((n, r) => n + r.tooltips, 0)).toBeGreaterThanOrEqual(21);
    expect(results.reduce((n, r) => n + r.legends, 0)).toBeGreaterThanOrEqual(10);
    expect(results.reduce((n, r) => n + r.axes, 0)).toBeGreaterThanOrEqual(34);
  });

  it("every chart file follows the rules", () => {
    const problems = chartFiles.flatMap((f) => checkChartFile(f.src, f.file).problems.map((p) => `${f.file} ${p}`));
    expect(problems).toEqual([]);
  });

  it("the Funded and Avg reference labels read in text inks", () => {
    const read = (f: string) => readFileSync(f, "utf8");
    expect(referenceLabelFill(read("src/components/pm-dashboard/clin-evm-panel.tsx"), "Funded")).toEqual([
      "var(--status-blocked-text)",
    ]);
    expect(referenceLabelFill(read("src/components/analytics/analytics-dashboard.tsx"), "Avg")).toEqual([
      "var(--text-muted)",
    ]);
  });

  it("catches each broken form (planted fixtures)", () => {
    const head = `import { CHART_TOOLTIP, chartLegendText, PieLabel } from "${CHART_TEXT}";\n`;
    const bad = (jsx: string) => checkChartFile(`${head}export const C = () => (<>${jsx}</>);`, "planted.tsx").problems;
    const good = [
      `<Tooltip {...CHART_TOOLTIP} formatter={(v) => v} />`,
      `<Legend formatter={(v) => chartLegendText(v, 11)} />`,
      `<Legend formatter={(v: string) => { if (!v) return chartLegendText("-"); return chartLegendText(v); }} />`,
      `<Pie label={<PieLabel text={(s) => String(s.name)} />} />`,
      `<XAxis tick={{ fontSize: 11, fill: "var(--text-muted)" }} tickFormatter={(t) => \`\${t}\`} />`,
      `<YAxis tick={{ fontSize: 11 }} stroke="var(--text-muted)" />`,
      `<ReferenceLine y={1} label={{ value: "Funded", fill: "var(--status-blocked-text)" }} />`,
    ];
    for (const g of good) expect(bad(g), g).toEqual([]);
    const planted: [string, string][] = [
      ["tooltip without the spread", `<Tooltip formatter={(v) => v} />`],
      ["tooltip with its own contentStyle", `<Tooltip {...CHART_TOOLTIP} contentStyle={{ color: "red" }} />`],
      ["tooltip with its own content", `<Tooltip {...CHART_TOOLTIP} content={() => null} />`],
      ["bare legend", `<Legend />`],
      ["helper passed directly", `<Legend formatter={chartLegendText} />`],
      ["arrow that calls the helper but returns the value", `<Legend formatter={(v) => { chartLegendText(v); return v; }} />`],
      ["block body with no return", `<Legend formatter={(v) => { chartLegendText(v); }} />`],
      ["arrow returning something else", `<Legend formatter={(v) => <span>{v}</span>} />`],
      ["pie label function", `<Pie label={(p) => String(p.name)} />`],
      ["axis tick with no fill", `<XAxis dataKey="d" tick={{ fontSize: 12 }} />`],
      ["axis tick fill #666", `<YAxis tick={{ fontSize: 12, fill: "#666" }} />`],
      ["no tick fill, a border stroke", `<XAxis tick={{ fontSize: 12 }} stroke="var(--color-border)" />`],
      ["reference label with no fill", `<ReferenceLine y={1} label={{ value: "Avg", fontSize: 11 }} />`],
      ["reference label in a series hex", `<ReferenceLine y={1} label={{ value: "Funded", fill: FUNDED }} />`],
    ];
    for (const [why, jsx] of planted) expect(bad(jsx), why).not.toEqual([]);
    // A named tick const is looked up in the file.
    const named = (fill: string) =>
      checkChartFile(`${head}const AXIS_TICK = { fontSize: 10, fill: "${fill}" };\nexport const C = () => <XAxis tick={AXIS_TICK} />;`, "p.tsx").problems;
    expect(named("var(--text-muted)")).toEqual([]);
    expect(named("#666")).not.toEqual([]);
    // A local tooltip const, and a missing import.
    expect(checkChartFile(`${head}const TOOLTIP = {};`, "p.tsx").problems).not.toEqual([]);
    expect(checkChartFile(`export const C = () => <Tooltip {...CHART_TOOLTIP} />;`, "p.tsx").problems).toEqual([
      `does not import CHART_TOOLTIP from ${CHART_TEXT}`,
    ]);
  });
});
