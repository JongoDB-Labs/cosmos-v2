// @vitest-environment node
//
// Red text, and status colours used as text, must use the inks that are
// tested to be readable (USMCPO-110).
//
// Before this, red text came in a dozen spellings: `text-destructive` and
// `text-[var(--status-critical)]` (both the #EF4444 FILL colour: 3.0–3.8:1 on every
// light page, and under 4.5:1 on some dark ones), Tailwind `text-red-500/600/700` with or
// without a `dark:` partner, `text-rose-600`, and tokens no stylesheet
// defines (`--critical`, `--warning`, `--success`, `--status-warn` ...), whose
// hex fallback was the only thing that ever showed. Status FILL tokens
// (`--status-done`, `--status-blocked`, `--type-enabler`) were used as text
// too, at 1.8–2.5:1.
//
// The fix: red text is `text-danger` (`--danger`, danger-contrast.test.ts);
// status text is the `-text` token (`--status-done-text` ...,
// badge-contrast.test.ts). This file keeps it that way:
//   1. bans: the old spellings, in every prefix and Tailwind v4 form;
//   2. a binding table: the sites a ban cannot see (maps, props, inline
//      styles) must hold the expected token;
//   3. replacement floors: the plain class swaps must not quietly go away.
//
// USMCPO-114 then removed the last fill-as-text sites (the PM dashboard's
// pills and labels, which now go through status-tone.ts) and tightened the
// fill-token rules (see "status fill tokens" below).
//
// The pins below are the counts these same rules gave when the change was
// planned, so a pin that moves is a real change, not a different way of counting.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { ROOT, code, isKnownToken, rel, sources } from "./source-scan.testkit";
import FLOORS from "./red-text.floors.json";
import { TONES_FOR_TEST } from "@/components/pm-dashboard/status-tone";

const FILES = sources.map((f) => {
  const raw = readFileSync(f, "utf8");
  return { file: rel(f), raw, text: v4(code(raw)) };
});

/**
 * Tailwind v4 also accepts `text-(--x)`, `text-(color:--x)` and
 * `text-[color:var(--x)]`. Rewrite them to `text-[var(--x)]` so every rule
 * below sees one spelling. Then fold the variables behind a named utility
 * back to its name (`text-[var(--color-destructive)]` is `text-destructive`,
 * `bg-[var(--status-critical)]` is `bg-destructive`, `bg-[var(--danger)]` is
 * `bg-danger`), keeping any `/opacity`, so the
 * `text-destructive`, `bg-destructive`, `text-danger/` and `bg-danger`
 * rules see them too. (None are used today.)
 */
function v4(text: string): string {
  return text
    .replace(/(?<![\w-])(text|bg|fill)-\((?:color:)?(--[a-z0-9-]+)(,[^)]*)?\)/g, "$1-[var($2$3)]")
    .replace(/(?<![\w-])(text|bg)-\[color:var\(/g, "$1-[var(")
    .replace(/(?<![\w-])(text|bg)-\[var\(--color-(destructive|danger)\)\]/g, "$1-$2")
    .replace(/(?<![\w-])bg-\[var\(--(?:status-critical|destructive)\)\]/g, "bg-destructive")
    .replace(/(?<![\w-])(text|bg)-\[var\(--danger\)\]/g, "$1-danger");
}

/** A variant prefix (`hover:`, `dark:`, `data-[x=y]:`, `*:[svg]:` ...) before a utility. */
const PFX = String.raw`(?<![\w-])(?:[\w\[\]&:=*>-]+:)?`;
/** Status FILL tokens: backgrounds, bars and borders, too faint as text. */
const FILL = "(?:progress|review|review-bar|done|blocked|critical|strategic|discovery)";
/**
 * Every token whose value is a status fill: the fills themselves, and the
 * names globals.css gives them (`--color-chart-1..5`, `--color-destructive`)
 * or that hold the same kind of colour (`--type-enabler`). One list for every
 * fill-as-text rule below, so a spelling one rule knows, all of them know.
 */
const FILL_ALIAS = `(?:--status-${FILL}|--type-enabler|--color-chart-[1-5]|--color-destructive)(?![\\w-])`;
/** Colour names no stylesheet defines; only their fallbacks ever showed. */
const UNDEFINED = "(?:success|warning|status-warn|status-success-text|status-warning-text|status-ok|status-warning|critical)";

type Rule = {
  name: string;
  find: (text: string) => string[];
  /** Exact per-file counts this rule allows (the rest of src must be 0). */
  pins?: Record<string, number>;
};

const re = (src: string) => (text: string) => [...text.matchAll(new RegExp(src, "g"))].map((m) => m[0]);

/** The red priority/type chips, kept as they are on purpose (a light ink on its own tint). Removed before the red/rose rule runs; pinned below. */
const RED_CHIP = "bg-red-500/20 text-red-400";
const RED_CHIP_PINS = {
  "src/components/boards/calendar/calendar-view.tsx": 1,
  "src/components/boards/kanban/kanban-column.tsx": 1,
  "src/components/boards/shared/filter-bar.tsx": 2,
  "src/components/boards/table/table-view.tsx": 1,
};

/** Every string literal's text, and every JSX `className`'s, in files that name `bg-destructive`. */
function whiteOnRed(text: string): string[] {
  if (!/bg-destructive/.test(text)) return [];
  const sf = ts.createSourceFile("x.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const RED = new RegExp(`${PFX}bg-destructive(?![\\w-])`);
  const WHITE = new RegExp(`${PFX}(?:text-white|text-destructive-foreground|text-\\[#fff[^\\]]*\\])(?![\\w-])`, "i");
  const check = (s: string) => {
    if (RED.test(s) && WHITE.test(s)) out.push(s.trim().slice(0, 120));
  };
  const visit = (n: ts.Node) => {
    // A className is checked whole (its classes may be split over `cn()`
    // arguments), so its own literals are not checked again.
    if (ts.isJsxAttribute(n) && n.name.getText(sf) === "className" && n.initializer) return check(n.initializer.getText(sf));
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) check(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The value after `color:` up to the end of that property: a string, a ternary, a template. */
function valueAfter(text: string, i: number): string {
  let depth = 0;
  let j = i;
  for (; j < text.length; j++) {
    const c = text[j];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && (c === "," || c === ";" || c === "\n")) break;
  }
  return text.slice(i, j);
}

/** A token no stylesheet declares, inside a text-colour class or a `color:` value: even with a fallback, only the fallback ever shows. */
function undeclared(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/text-\[var\((--[a-z0-9-]+)/g)) if (!isKnownToken(m[1], text)) out.push(m[0]);
  for (const m of text.matchAll(/(?<![\w-])color:\s*/g)) {
    for (const v of valueAfter(text, m.index + m[0].length).matchAll(/var\((--[a-z0-9-]+)/g)) {
      if (!isKnownToken(v[1], text)) out.push(`color: var(${v[1]}`);
    }
  }
  return out;
}

const STATUS_TONE = "src/components/pm-dashboard/status-tone.ts";
/** The files whose pills go through pillStyle (USMCPO-114). */
const PILL_FILES = new Set([
  "src/components/pm-dashboard/pm-dashboard.tsx",
  "src/components/pm-dashboard/risk-tracker.tsx",
  "src/components/pm-dashboard/change-tracker.tsx",
  "src/components/pm-dashboard/schedule-tracker.tsx",
]);
/** The file a rule is reading (fixtures: none). Set by the runner below. */
let currentFile = "";

/**
 * The whole value of a property, from `i` to the next `,` `;` `}` (or a
 * closing bracket) outside brackets and quotes. Unlike valueAfter, it runs
 * over line breaks, so a ternary split over several lines is read whole.
 */
function wholeValue(text: string, i: number): string {
  let depth = 0;
  let j = i;
  for (; j < text.length; j++) {
    const c = text[j];
    if (c === '"' || c === "'" || c === "`") {
      const end = text.indexOf(c, j + 1);
      if (end < 0) return text.slice(i);
      j = end;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && (c === "," || c === ";")) break;
  }
  return text.slice(i, j);
}

/** A fill token as a `-text` token's fallback: the -text token always wins (it is declared everywhere). */
const TEXT_WITH_FILL_FALLBACK = new RegExp(`var\\(\\s*--status-[a-z-]+-text\\s*,\\s*var\\(\\s*${FILL_ALIAS}\\s*\\)\\s*\\)`, "g");
const FILL_TOKEN = new RegExp(`var\\(\\s*${FILL_ALIAS}`);

/** An SVG `<text>`/`<tspan>` filled with a fill token (its `fill` is its text colour): a Tailwind fill class holding one, or a `fill=` attribute. */
function svgTextFill(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/<(?:text|tspan)\b[^>]*>/g)) {
    const tag = m[0];
    const hit =
      new RegExp(`${PFX}fill-\\[var\\(\\s*${FILL_ALIAS}`).test(tag) ||
      new RegExp(`(?<![\\w-])fill=\\{?\\s*["'\`]\\s*var\\(\\s*${FILL_ALIAS}`).test(tag);
    if (hit) out.push(tag.slice(0, 120));
  }
  return out;
}

/** Inline `color:` values (not `backgroundColor:`) that hold a fill token anywhere: a ternary branch, a color-mix(), a fallback. */
function fillInColour(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\w-])color\s*:\s*/g)) {
    const value = wholeValue(text, m.index + m[0].length);
    if (FILL_TOKEN.test(value.replace(TEXT_WITH_FILL_FALLBACK, ""))) out.push(`color: ${value.trim().slice(0, 100)}`);
  }
  return out;
}

/**
 * Every string or template literal whose WHOLE value is a fill token
 * (`"var(--status-done)"`): a fill, tint, bar, chart series or icon colour,
 * passed as a prop or kept in a map, where no class rule can see whether it
 * ends up as text. Counted per file (USMCPO-114), so each new one is a named
 * decision.
 */
const findBareFill = re(`(["'\`])\\s*var\\(\\s*--status-${FILL}\\s*\\)\\s*\\1`);
const BARE_FILL_PINS: Record<string, [count: number, why: string]> = {
  "src/components/boards/dashboard/widgets/burndown-chart.tsx": [2, "chart series: line stroke and dot"],
  "src/components/boards/dashboard/widgets/chart-widgets.tsx": [7, "chart series and the gauge arc's stroke"],
  "src/components/boards/dashboard/widgets/widget-parts.tsx": [2, "categoryToken: dot and bar backgroundColor"],
  "src/components/boards/dashboard/widgets/workload-chart.tsx": [1, "chart bar fill"],
  "src/components/boards/dependencies/dependency-map.tsx": [2, "edge strokes"],
  "src/components/boards/timeline/timeline-view.tsx": [14, "Gantt marks: strokes, fills, arrowheads, the drift mark"],
  "src/components/brand/orbit-illustration.tsx": [1, "illustration fill"],
  "src/components/finance/finance-dashboard.tsx": [
    9,
    "chart series and bar fills; the pie labels and tooltip rows that Recharts would colour with them now use var(--text) (chart-text, USMCPO-117)",
  ],
  "src/components/milestones/milestones-timeline.tsx": [4, "dot and line backgroundColor"],
  "src/components/pm-dashboard/burn-state.ts": [3, "bar (BURN_BAR; the text is BURN_TEXT)"],
  "src/components/pm-dashboard/status-tone.ts": [5, "tone fills (tints and bars)"],
  "src/components/ui/badge.tsx": [7, "badge tints (the label is the -text token)"],
  "src/components/ui/sonner.tsx": [4, "toast borders"],
  "src/components/ui/stat-card.tsx": [2, "delta chip tint (the label is the -text token)"],
  "src/components/whats-new/whats-new-modal.tsx": [2, "icon colour (3:1 is enough for an icon)"],
};

const RULES: Rule[] = [
  { name: "text-destructive (the #EF4444 fill) as text: use text-danger", find: re(`${PFX}text-destructive(?![\\w-])`) },
  {
    name: "Tailwind red/rose text: use text-danger",
    find: (t) => re(`${PFX}text-(?:red|rose)-\\d+(?![\\w-])`)(t.split(RED_CHIP).join("")),
  },
  {
    // Every Tailwind spelling (v4() folds the short forms), the arbitrary
    // property, a color-mix() of a fill, and the fills' aliases (FILL_ALIAS).
    name: "a status fill token as a text class: use its -text token",
    find: (t) => [
      ...re(`text-\\[var\\(\\s*${FILL_ALIAS}\\s*[),]`)(t),
      ...re(`(?<![\\w-])\\[color:var\\(\\s*${FILL_ALIAS}\\s*[),]`)(t),
      ...re(`(?:${PFX}text-\\[(?:color:)?|(?<![\\w-])\\[color:)color-mix\\([^\\]]*?var\\(\\s*${FILL_ALIAS}`)(t),
      ...re(`${PFX}text-chart-[1-5](?![\\w-])`)(t),
    ],
  },
  {
    name: "a status fill token in an inline text colour: use its -text token",
    find: fillInColour,
    // What's New: an icon colour, not text (3:1 is enough for an icon).
    pins: { "src/components/whats-new/whats-new-modal.tsx": 2 },
  },
  {
    // Every status fill token is defined (globals.css and every skin), so a
    // fallback never shows. USMCPO-114: `var(--status-blocked, #dc2626)` was
    // written to be red and showed amber.
    name: "a fallback on a status fill token (it never shows)",
    find: re(`var\\(\\s*${FILL_ALIAS}\\s*,`),
    // CHART_COLORS and a line stroke: chart series with a dead hex fallback (pre-existing; not text).
    pins: { "src/components/analytics/analytics-dashboard.tsx": 5 },
  },
  { name: "a status fill token as an SVG text fill (a <text>'s fill is its text colour)", find: svgTextFill },
  {
    name: "color-mix( in the PM dashboard's pill files: use pillStyle (status-tone.ts)",
    find: (t) => (PILL_FILES.has(currentFile) ? re(`color-mix\\(`)(t) : []),
  },
  {
    name: "the tone table outside status-tone.ts: use pillStyle, toneInk or toneBar",
    find: (t) => (currentFile === STATUS_TONE ? [] : re(`\\b(?:TONES|TONES_FOR_TEST)\\b`)(t)),
  },
  {
    name: "toneBar( other than as a backgroundColor: it is a fill, not text",
    find: (t) => (currentFile === STATUS_TONE ? [] : re(`(?<!backgroundColor:\\s*)toneBar\\(`)(t)),
  },
  { name: "a colour name no stylesheet defines", find: re(`var\\(--${UNDEFINED}(?![\\w-])`) },
  { name: "an undeclared token as text colour (even with a fallback)", find: undeclared },
  { name: "white text on bg-destructive (#EF4444, 3.76:1): use bg-[var(--danger-fill)]", find: whiteOnRed },
  { name: "red text with an opacity modifier (fades below 4.5:1)", find: re(`${PFX}text-danger\\/`) },
  { name: "solid bg-danger (pale pink in dark mode; white on it is 1.45:1)", find: re(`${PFX}bg-danger(?![\\w/-])`) },
  { name: "a hex text class: use a token", find: re(`${PFX}text-\\[#[0-9a-fA-F]{3,8}\\]`) },
];

describe("red text and status text (USMCPO-110)", () => {
  for (const rule of RULES) {
    it(rule.name, () => {
      const bad: string[] = [];
      for (const { file, text } of FILES) {
        currentFile = file;
        const hits = rule.find(text);
        const pin = rule.pins?.[file];
        if (pin === undefined) bad.push(...hits.map((h) => `${file}: ${h}`));
        else if (hits.length !== pin) {
          bad.push(
            `${file}: ${hits.length} uses, pinned at ${pin}` +
              (hits.length < pin ? " (fewer: good, update the pin)" : ""),
          );
        }
      }
      for (const f of Object.keys(rule.pins ?? {})) {
        if (!FILES.some((x) => x.file === f)) bad.push(`${f}: pinned but missing (update the pin)`);
      }
      expect(bad).toEqual([]);
    });
  }

  it("a bare status fill literal (\"var(--status-done)\") appears only where pinned, as often as pinned (USMCPO-114)", () => {
    const got: Record<string, number> = {};
    for (const { file, text } of FILES) {
      const n = findBareFill(text).length;
      if (n) got[file] = n;
    }
    const want = Object.fromEntries(Object.entries(BARE_FILL_PINS).map(([f, [n]]) => [f, n]));
    expect(got).toEqual(want);
  });

  it("every tone's ink is a text token: --danger or a --status-<name>-text (USMCPO-114)", () => {
    for (const [tone, { ink }] of Object.entries(TONES_FOR_TEST)) {
      expect(ink, tone).toMatch(/^var\(--(?:danger|status-[a-z]+-text)\)$/);
    }
  });

  it("the red priority/type chips (bg-red-500/20 text-red-400) stay where they are, and nowhere new", () => {
    const got: Record<string, number> = {};
    for (const { file, text } of FILES) {
      const n = text.split(RED_CHIP).length - 1;
      if (n) got[file] = n;
    }
    expect(got).toEqual(RED_CHIP_PINS);
  });

  describe("each rule catches what it is for (fixtures)", () => {
    // Each fixture names the rule that must catch it, so one rule cannot
    // break while another happens to flag the same string.
    const BANNED: [fixture: string, rule: string][] = [
      [`className="text-destructive"`, "text-destructive (the"],
      [`className="hover:text-destructive"`, "text-destructive (the"],
      [`className="text-red-600 dark:text-red-400"`, "red/rose"],
      [`className="dark:text-red-400"`, "red/rose"],
      [`className="text-rose-600"`, "red/rose"],
      [`className="text-[var(--status-done)]"`, "as a text class"],
      [`className="text-[var(--status-critical,#ef4444)]"`, "as a text class"],
      [`className="text-[var(--type-enabler)]"`, "as a text class"],
      [`color: "var(--status-done)"`, "inline text colour"],
      [`style={{ color: \`var(--status-blocked)\` }}`, "inline text colour"],
      [`{ color: "var(--status-done, #16a34a)" }`, "fallback on a status fill"],
      // USMCPO-114
      [`className="text-[var( --status-done )]"`, "as a text class"],
      [`className="text-[color:var(--status-done)]"`, "as a text class"],
      [`className="[color:var(--status-done)]"`, "as a text class"],
      [`className="md:[color:var(--status-blocked)]"`, "as a text class"],
      [`className="text-chart-2"`, "as a text class"],
      [`className="dark:text-chart-5"`, "as a text class"],
      [`className="text-[var(--color-chart-3)]"`, "as a text class"],
      [`className="text-(--color-chart-1)"`, "as a text class"],
      [`className="text-(--status-done,green)"`, "as a text class"],
      [`color: ok ? "var(--status-done)" : "var(--text-muted)"`, "inline text colour"],
      [`color: "color-mix(in srgb, var(--status-done) 100%, transparent)"`, "inline text colour"],
      [`color: "var( --status-critical )"`, "inline text colour"],
      [`color:\n  tone === "warn"\n    ? "var(--status-critical)"\n    : "var(--text-muted)"`, "inline text colour"],
      [`var( --status-done , green)`, "fallback on a status fill"],
      [`"text-[var(--status-blocked-text,var(--status-blocked,#b45309))]"`, "fallback on a status fill"],
      [`style={{ color: "var(--status-blocked, #dc2626)" }}`, "fallback on a status fill"],
      [`color: toneBar("red")`, "toneBar( other than"],
      [`<span style={{ color: toneBar(meta.tone) }} />`, "toneBar( other than"],
      [`color: TONES.red.fill`, "the tone table outside"],
      [`import { TONES_FOR_TEST } from "./status-tone";`, "the tone table outside"],
      [`color: "var(--status-foo)"`, "undeclared"],
      [`className="text-[var(--status-foo,#000)]"`, "undeclared"],
      [`className="text-[var(--success,green)]"`, "no stylesheet defines"],
      [`const c = "var(--warning, #d97706)";`, "no stylesheet defines"],
      [`className="text-[var(--critical,#b91c1c)]"`, "no stylesheet defines"],
      [`className="text-(--status-done)"`, "as a text class"],
      [`className="text-(color:--status-done)"`, "as a text class"],
      [`className="text-[color:var(--critical)]"`, "no stylesheet defines"],
      [`className="hover:text-danger/50"`, "opacity"],
      [`className="text-danger/80"`, "opacity"],
      [`className="bg-danger"`, "solid bg-danger"],
      [`className="hover:bg-danger text-white"`, "solid bg-danger"],
      [`className="text-[#f59e0b]"`, "hex text class"],
      [`<button className="rounded bg-destructive text-white" />`, "white text"],
      [`<span className="bg-destructive text-destructive-foreground" />`, "white text"],
      [`<span className={cn("x", "bg-destructive text-[#FFF]")} />`, "white text"],
      [`className="text-(--color-destructive)"`, "text-destructive (the"],
      [`className="text-[var(--color-destructive)]"`, "text-destructive (the"],
      [`className="text-(--danger)/50"`, "opacity"],
      [`className="bg-(--danger)"`, "solid bg-danger"],
      [`<span className="bg-[var(--status-critical)] text-white" />`, "white text"],
      [`<span className="bg-(--color-destructive) text-white" />`, "white text"],
      // PR #1568 review: one fixture per spelling the guard claims to ban
      [`className="text-[color-mix(in_srgb,var(--status-done)_100%,transparent)]"`, "as a text class"],
      [`className="hover:text-[color-mix(in_oklab,var(--color-chart-2)_90%,black)]"`, "as a text class"],
      [`className="[color:color-mix(in_srgb,var(--type-enabler)_100%,transparent)]"`, "as a text class"],
      [`className="text-[color:color-mix(in_srgb,var(--status-blocked)_100%,transparent)]"`, "as a text class"],
      [`className="text-[var(--color-destructive,red)]"`, "as a text class"],
      [`style={{ color: "var(--color-chart-1)" }}`, "inline text colour"],
      [`color: "var(--type-enabler)"`, "inline text colour"],
      [`color: "var(--color-destructive)"`, "inline text colour"],
      [`color: ok ? "var(--text)" : "color-mix(in srgb, var(--color-chart-3) 100%, transparent)"`, "inline text colour"],
      [`style={{ color: "var(--color-chart-4, #8b5cf6)" }}`, "fallback on a status fill"],
      [`var(--type-enabler, #0891b2)`, "fallback on a status fill"],
      [`<text x={4} className="fill-[var(--status-done)] text-xs">On track</text>`, "SVG text fill"],
      [`<tspan className="fill-(--color-chart-2)">x</tspan>`, "SVG text fill"],
      [`<text x={4} fill="var(--status-blocked)">Late</text>`, "SVG text fill"],
      [`<text fill={"var(--type-enabler)"} y={2}>E</text>`, "SVG text fill"],
    ];
    const CONTROLS = [
      `className="text-danger"`,
      `className="hover:text-danger"`,
      `className="text-destructive-foreground"`,
      `className="bg-destructive/10 text-danger"`,
      `className="bg-[var(--danger-fill)] text-white hover:bg-[var(--danger-fill)]/90"`,
      `backgroundColor: "var(--status-done)"`,
      `color: "var(--status-done-text)"`,
      `className="text-[var(--status-done-text)]"`,
      `className="bg-[var(--status-blocked)]/12"`,
      `className="bg-danger/10"`,
      `color: x ? "var(--status-blocked-text)" : "var(--text-muted)"`,
      `className="bg-red-500/20 text-red-400"`,
      `className="text-(--danger)"`,
      `className="bg-(--danger)/10"`,
      // USMCPO-114
      `"bg-[var(--status-done)] h-2"`,
      `"var(--status-done-text, var(--status-done))"`,
      `className="bg-[var(--status-done)]"`,
      `className="border-[var(--status-blocked)]"`,
      `className="text-(--status-done-text)"`,
      `className="text-[var(--status-done-text,var(--status-done))]"`,
      `className="bg-chart-2"`,
      `color: "var(--status-done-text)"`,
      `color: "var( --status-done-text )"`,
      `backgroundColor: toneBar("red")`,
      `style={{ width: "40%", backgroundColor: toneBar(meta.tone) }}`,
      `const IMPACT_TONES = { a: 1 };`,
      `style={pillStyle(meta.tone)}`,
      `color: toneInk("red")`,
      `color:\n  tone === "warn"\n    ? "var(--status-critical-text, var(--status-critical))"\n    : "var(--text-muted)"`,
      // PR #1568 review: the same spellings with a text token, or not as text
      `className="text-[color-mix(in_srgb,var(--status-done-text)_100%,transparent)]"`,
      `className="bg-[color-mix(in_srgb,var(--status-done)_14%,transparent)]"`,
      `style={{ color: "var(--text-muted)", backgroundColor: "var(--color-chart-1)" }}`,
      `color: "var(--status-discovery-text)"`,
      `stroke: "var(--color-chart-2)"`,
      `<text x={4} className="fill-[var(--text-muted)] text-[10px]">x</text>`,
      `<rect className="fill-[var(--status-done)]" />`,
      `<path fill="var(--status-blocked)" />`,
    ];
    const lint = (s: string) => {
      currentFile = "";
      return RULES.flatMap((r) => r.find(v4(s)));
    };
    for (const [s, key] of BANNED) {
      it(`"${key}" flags ${s}`, () => {
        currentFile = "";
        const rules = RULES.filter((r) => r.name.includes(key));
        expect(rules).toHaveLength(1);
        expect(rules[0].find(v4(s)).length).toBeGreaterThan(0);
      });
    }
    for (const s of CONTROLS) it(`passes ${s}`, () => expect(lint(s)).toEqual([]));

    it("the color-mix( rule reads real files, and flags color-mix( in each of them", () => {
      const rule = RULES.filter((r) => r.name.startsWith("color-mix( in the PM dashboard's pill files"));
      expect(rule).toHaveLength(1);
      expect(PILL_FILES.size).toBeGreaterThan(0);
      for (const f of PILL_FILES) {
        expect(FILES.some((x) => x.file === f), `${f} is listed in PILL_FILES but missing`).toBe(true);
        currentFile = f;
        expect(rule[0].find(`backgroundColor: "color-mix(in srgb, var(--status-done) 14%, transparent)"`), f).toHaveLength(1);
      }
      currentFile = "src/components/ui/badge.tsx";
      expect(rule[0].find(`color-mix(in srgb, red 14%, transparent)`)).toEqual([]);
      currentFile = "";
    });

    it("findBareFill counts a literal whose whole value is a fill token, and nothing else", () => {
      for (const s of [`"var(--status-done)"`, `'var( --status-blocked )'`, "`var(--status-critical)`", `x = "var(--status-review-bar)";`]) {
        expect(findBareFill(s), s).toHaveLength(1);
      }
      for (const s of [
        `"var(--status-done-text)"`,
        `"var(--status-done) 50%"`,
        `"color-mix(in srgb, var(--status-done) 14%, transparent)"`,
        `"var(--status-done, #16a34a)"`,
        `"var(--status-done)'`,
      ]) {
        expect(findBareFill(s), s).toEqual([]);
      }
    });
  });

  it("text-danger is the --danger ink (the @theme mapping danger-contrast.test.ts measures)", () => {
    const css = readFileSync(join(ROOT, "src/app/globals.css"), "utf8");
    const theme = css.slice(css.indexOf("@theme"), css.indexOf("}", css.indexOf("@theme")));
    expect(theme).toMatch(/--color-danger:\s*var\(--danger\);/);
  });

  it("a --danger-fill hover fades it no further than danger-contrast.test.ts measures (90%)", () => {
    const fades = FILES.flatMap(({ file, text }) =>
      [...text.matchAll(/bg-\[var\(--danger-fill\)\]\/(\d+)/g)].map((m) => ({ file, pct: Number(m[1]) })),
    );
    expect(fades.length).toBeGreaterThan(0);
    expect(fades.filter((f) => f.pct < 90)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Binding table
// ---------------------------------------------------------------------------
//
// The bans cannot see a wrong token in a map, a prop or an inline style, or a
// fix that went to the wrong token (`--status-done-text` where amber was
// meant). Each row names one site: a file, an anchor that finds it (a map key,
// a prop, a nearby literal; not a line number), the unit the anchor sits in,
// and the value each property must hold there:
//   - a token, `var(--x)`, matched with its closing `)`, so `--status-blocked`
//     never matches `--status-blocked-text`;
//   - or a utility class, matched whole with its prefix and modifier.
// The value has to be in THAT property of THAT unit (the same JSX element,
// object literal or `return`), so a row cannot pass on a neighbour's fix.

type Unit = "jsx" | "object" | "return";
type Row = {
  file: string;
  /** Matches exactly once in the file. */
  anchor: string | RegExp;
  /** When the anchor starts outside the unit, the part of it inside the unit. */
  focus?: string;
  unit: Unit;
  /** Property → expected values. `style.<key>` reads an inline style; `return` the returned value. */
  want: Record<string, string[]>;
};

const SIGN_IN = "src/app/(dashboard)/admin/sign-in-providers/sign-in-providers-manager.tsx";
const DELIVERY = "src/components/boards/dashboard/delivery-panels.tsx";
const STAFFING = "src/components/pm-dashboard/staffing-tracker.tsx";
const PM = "src/components/pm-dashboard/pm-dashboard.tsx";
const RAID = "src/components/boards/raid/raid-view.tsx";
const TIMELINE = "src/components/boards/timeline/timeline-view.tsx";
const CLIN_EVM = "src/components/pm-dashboard/clin-evm-panel.tsx";

const DONE_T = "var(--status-done-text)";
const BLOCKED_T = "var(--status-blocked-text)";
const NEUTRAL_T = "var(--status-neutral-text)";
const DONE_C = "text-[var(--status-done-text)]";
const BLOCKED_C = "text-[var(--status-blocked-text)]";
const NEUTRAL_C = "text-[var(--status-neutral-text)]";
const MUTED_12 = "bg-[color-mix(in_oklab,var(--text-muted)_12%,transparent)]";

const ROWS: Row[] = [
  // --- the 8 undefined colour names (none is declared anywhere), less the 4 state maps the component tests cover
  { file: SIGN_IN, anchor: "${ms.enabled ?", unit: "jsx", want: { className: [DONE_C] } },
  { file: SIGN_IN, anchor: "No trusted domains are set.", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: SIGN_IN, anchor: "(ms?.warnings ?? []).map(", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: SIGN_IN, anchor: /\{copied \? \(\s*<CheckCircle2/, focus: "<CheckCircle2", unit: "jsx", want: { className: [DONE_C] } },
  { file: SIGN_IN, anchor: "${status.google.enabled ?", unit: "jsx", want: { className: [DONE_C] } },
  { file: SIGN_IN, anchor: /\{gCopied \? \(\s*<CheckCircle2/, focus: "<CheckCircle2", unit: "jsx", want: { className: [DONE_C] } },
  {
    file: "src/app/(dashboard)/[orgSlug]/team/invite-member-button.tsx",
    anchor: /\{!result\.emailSent && !result\.existingAccount && \(\s*<div/,
    focus: "<div",
    unit: "jsx",
    want: { className: ["border-[var(--status-blocked)]/40"] },
  },
  {
    file: "src/app/(dashboard)/[orgSlug]/team/invite-member-button.tsx",
    anchor: /\{!result\.emailSent && !result\.existingAccount && \(\s*<div/,
    focus: "<div",
    unit: "jsx",
    want: { className: ["bg-[var(--status-blocked)]/5"] },
  },
  { file: "src/components/settings/org-tenant-class.tsx", anchor: "Platform administrator only", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: "src/components/settings/org-general-settings.tsx", anchor: "Changing this changes your workspace URL", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: "src/components/settings/org-general-settings.tsx", anchor: /\{copied \? \(\s*<Check /, focus: "<Check", unit: "jsx", want: { className: [DONE_C] } },
  { file: "src/components/settings/plugins-panel.tsx", anchor: "Requires the {plugin.sectors", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: "src/components/settings/plugins-panel.tsx", anchor: "{field.required && <span", focus: "<span", unit: "jsx", want: { className: ["text-danger"] } },
  { file: "src/components/security/account-security-panel.tsx", anchor: "${status.mfaEnabled ?", unit: "jsx", want: { className: [DONE_C] } },
  { file: "src/components/boards/roadmap/roadmap-view.tsx", anchor: "style={{ width: `${pct}%` }}", unit: "jsx", want: { className: ["bg-[var(--status-done)]"] } },
  { file: "src/components/boards/roadmap/roadmap-view.tsx", anchor: "{done && <Check", unit: "jsx", want: { className: ["bg-[var(--status-done)]", "text-white"] } },
  { file: DELIVERY, anchor: "excluded for finishing before they started.", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: DELIVERY, anchor: /\{truncated \? \(\s*<span/, focus: "<span", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: DELIVERY, anchor: "+{r.added}", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: DELIVERY, anchor: "slipped {r.carriedOut}", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: DELIVERY, anchor: 'data-testid="repeat-offenders"', unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: DELIVERY, anchor: "{blockedFor(b.daysBlocked)}", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: STAFFING, anchor: "if (ok)", unit: "return", want: { return: [DONE_T] } },
  { file: STAFFING, anchor: "if (warn)", unit: "return", want: { return: [BLOCKED_T] } },
  { file: STAFFING, anchor: /^\s+Compliant$/m, unit: "jsx", want: { "style.color": [DONE_T] } },
  { file: STAFFING, anchor: /^\s+Compliant$/m, unit: "jsx", want: { "style.background": [DONE_T] } },
  { file: STAFFING, anchor: /^\s+Compliant$/m, unit: "jsx", want: { "style.border": [DONE_T] } },
  { file: STAFFING, anchor: "{cacPending}", unit: "jsx", want: { "style.color": [BLOCKED_T] } },
  { file: STAFFING, anchor: "{trainingBad}", unit: "jsx", want: { "style.color": [BLOCKED_T] } },
  { file: STAFFING, anchor: "{accessPending}", unit: "jsx", want: { "style.color": [BLOCKED_T] } },
  { file: STAFFING, anchor: "{ndaBad}", unit: "jsx", want: { "style.color": [BLOCKED_T] } },
  { file: "src/components/pm-dashboard/deliverable-tracker.tsx", anchor: ": isEarly", unit: "jsx", want: { className: [DONE_C] } },
  { file: "src/components/pm-dashboard/vendor-tracker.tsx", anchor: ">On file<", focus: "On file", unit: "jsx", want: { "style.color": [DONE_T] } },
  { file: PM, anchor: 'label="Schedule"', unit: "jsx", want: { accent: [BLOCKED_T] } },
  { file: PM, anchor: 'label="Open risks"', unit: "jsx", want: { accent: [BLOCKED_T] } },
  { file: PM, anchor: 'label="Personnel compliant"', unit: "jsx", want: { accent: [BLOCKED_T] } },
  { file: PM, anchor: "{c.scheduleDaysImpact > 0 ? `+", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: "src/components/pm-dashboard/allocation-panel.tsx", anchor: "Team split {teamSum}%", unit: "jsx", want: { className: [BLOCKED_C] } },
  { file: "src/components/import/work-item-import-wizard.tsx", anchor: '<CheckCircle2 className="mx-auto mb-3', unit: "jsx", want: { className: [DONE_C] } },
  { file: "src/components/import/import-wizard.tsx", anchor: '<CheckCircle2 className="mx-auto mb-3', unit: "jsx", want: { className: [DONE_C] } },
  // --- props and maps
  { file: RAID, anchor: 'columnLabel: "Risks"', unit: "object", want: { ink: ["var(--danger)"] } },
  { file: TIMELINE, anchor: 'label="Critical path"', unit: "jsx", want: { accent: ["var(--danger)"] } },
  { file: TIMELINE, anchor: 'label="Blocked"', unit: "jsx", want: { accent: ["var(--danger)"] } },
  { file: TIMELINE, anchor: "label={HIDE_DONE_LABEL}", unit: "jsx", want: { accent: [DONE_T] } },
  { file: TIMELINE, anchor: /^\s+Enabler$/m, unit: "jsx", want: { className: ["text-[var(--status-review-text)]", "bg-[var(--type-enabler)]/15"] } },
  { file: "src/components/boards/dependencies/dependency-map.tsx", anchor: /⟳\s*<\/text>/, unit: "jsx", want: { fill: ["var(--danger)"] } },
  { file: CLIN_EVM, anchor: 'label: "Forecast (EAC)"', unit: "object", want: { ink: ["var(--danger)"] } },
  { file: CLIN_EVM, anchor: 'value: "Ceiling"', unit: "object", want: { fill: ["var(--danger)"] } },
  {
    file: "src/components/boards/shared/board-scope-notice.tsx",
    anchor: '{scope.kind === "filter"',
    unit: "jsx",
    want: { className: ["bg-[var(--status-blocked)]/12", BLOCKED_C] },
  },
  // --- hand-built neutral chips
  { file: RAID, anchor: "{priorityLabel[item.priority]}", unit: "jsx", want: { className: [NEUTRAL_C, MUTED_12] } },
  { file: RAID, anchor: "{prettifyStatus(item.columnKey)}", unit: "jsx", want: { className: [NEUTRAL_C, MUTED_12] } },
  { file: RAID, anchor: 'label="Unclassified"', unit: "jsx", want: { ink: [NEUTRAL_T] } },
  { file: STAFFING, anchor: /^\s+Pending$/m, unit: "jsx", want: { "style.color": [NEUTRAL_T] } },
  // --- red text on a solid red-100 chip: both grounds stay, the ink is --danger
  {
    file: "src/components/meetings/meeting-detail.tsx",
    anchor: 'label: "Cancelled"',
    unit: "object",
    want: { color: ["bg-red-100", "text-danger", "dark:bg-red-900"] },
  },
  {
    file: "src/components/meetings/meetings-list.tsx",
    anchor: 'label: "Cancelled"',
    unit: "object",
    want: { color: ["bg-red-100", "text-danger", "dark:bg-red-900"] },
  },
  {
    file: "src/components/time-tracking/time-tracker.tsx",
    anchor: /const STATUS_COLORS: Record<[^>]+> = \{/,
    focus: "{",
    unit: "object",
    want: { REJECTED: ["bg-red-100", "text-danger", "dark:bg-red-900"] },
  },
  // --- the hover card's "Started Nd late"
  { file: TIMELINE, anchor: "Started {sd}d late", unit: "jsx", want: { className: [BLOCKED_C] } },
  // --- USMCPO-114: green text and icons that used the --status-done fill (#10B981, 2.5:1)
  { file: "src/components/accounting/journal-entry-dialog.tsx", anchor: '{balanced ? "Balanced"', unit: "jsx", want: { className: [DONE_C, "text-danger"] } },
  {
    file: "src/app/(dashboard)/[orgSlug]/projects/[projectKey]/settings/project-settings-client.tsx",
    anchor: /<Check className="h-3\.5 w-3\.5[^"]*" \/>\s*All changes saved/,
    unit: "jsx",
    want: { className: [DONE_C] },
  },
  { file: "src/components/work-items/card-detail-sheet.tsx", anchor: /\{state === "saved" && \(\s*<Check/, focus: "<Check", unit: "jsx", want: { className: [DONE_C] } },
  // --- USMCPO-114: the Dependencies lens passes its ink and its tint apart (status-tone.contrast.test.ts scores the pair)
  { file: TIMELINE, anchor: 'label="Dependencies"', unit: "jsx", want: { accent: ["DEPENDENCIES_LENS.ink"], tint: ["DEPENDENCIES_LENS.tint"] } },
];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `utility` as a whole class (with its own prefix and modifier, nothing more) in `text`. */
function hasUtility(text: string, utility: string): boolean {
  return new RegExp(`(?<![^\\s"'\`{(])${esc(utility)}(?![^\\s"'\`})])`).test(text);
}

function holds(text: string, want: string): boolean {
  return want.startsWith("var(") ? text.includes(want) : hasUtility(text, want);
}

/** Nodes from the root down to the deepest one containing `pos`. */
function path(sf: ts.SourceFile, pos: number): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (n: ts.Node) => {
    if (pos < n.getStart(sf) || pos >= n.getEnd()) return;
    out.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function propName(n: ts.PropertyName, sf: ts.SourceFile): string {
  return ts.isStringLiteral(n) || ts.isIdentifier(n) ? n.text : n.getText(sf);
}

function objectProp(obj: ts.ObjectLiteralExpression, key: string, sf: ts.SourceFile): string | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propName(p.name, sf) === key) return p.initializer.getText(sf);
  }
  return undefined;
}

/** The text of `prop` in the unit around `pos`, or why there is none. */
function read(sf: ts.SourceFile, pos: number, unit: Unit, prop: string): { value?: string; error?: string } {
  const nodes = path(sf, pos).reverse();
  if (unit === "object") {
    const obj = nodes.find(ts.isObjectLiteralExpression);
    if (!obj) return { error: "no object literal around the anchor" };
    const value = objectProp(obj, prop, sf);
    return value === undefined ? { error: `no "${prop}" in that object` } : { value };
  }
  if (unit === "return") {
    const st = nodes.find((n) => ts.isIfStatement(n) || ts.isReturnStatement(n));
    const ret = st && ts.isIfStatement(st) ? st.thenStatement : st;
    if (!ret || !ts.isReturnStatement(ret) || !ret.expression) return { error: "no return statement at the anchor" };
    return { value: ret.expression.getText(sf) };
  }
  const el = nodes.find((n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n));
  if (!el) return { error: "no JSX element around the anchor" };
  const attrs = (ts.isJsxElement(el) ? el.openingElement : (el as ts.JsxSelfClosingElement)).attributes.properties;
  const [name, key] = prop.split(".");
  const attr = attrs.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === name);
  if (!attr?.initializer) return { error: `no ${name}= on that element` };
  if (!key) return { value: attr.initializer.getText(sf) };
  const expr = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
  if (!expr || !ts.isObjectLiteralExpression(expr)) return { error: `${name}= is not an object literal` };
  const value = objectProp(expr, key, sf);
  return value === undefined ? { error: `no ${prop}` } : { value };
}

function anchorAt(raw: string, row: Row): { pos?: number; error?: string } {
  const src = typeof row.anchor === "string" ? esc(row.anchor) : row.anchor.source;
  const flags = typeof row.anchor === "string" ? "g" : `${row.anchor.flags.replace("g", "")}g`;
  const hits = [...raw.matchAll(new RegExp(src, flags))];
  if (hits.length !== 1) return { error: `anchor ${String(row.anchor)} matches ${hits.length} times (needs exactly 1)` };
  const m = hits[0];
  const at = row.focus ? m[0].indexOf(row.focus) : m[0].search(/\S/);
  if (at < 0) return { error: `focus "${row.focus}" not in the anchor` };
  return { pos: m.index + at };
}

describe("binding table (USMCPO-110)", () => {
  it("has one row per site: 61", () => {
    // USMCPO-114 moved 9 rows (the amber pills in the PM dashboard, risk and
    // change trackers) to status-tone.test.ts's meaning table: they name a
    // tone now, not a token (66 - 9 = 57), and added 4 (the green labels and
    // icons, and the Dependencies lens).
    expect(ROWS.length).toBe(61);
  });

  const parsed = new Map<string, { raw: string; sf: ts.SourceFile }>();
  const source = (file: string) => {
    let p = parsed.get(file);
    if (!p) {
      const raw = readFileSync(join(ROOT, file), "utf8");
      p = { raw, sf: ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) };
      parsed.set(file, p);
    }
    return p;
  };

  it("every site holds the expected colour", () => {
    const bad: string[] = [];
    for (const row of ROWS) {
      const where = `${row.file} @ ${String(row.anchor)}`;
      const { raw, sf } = source(row.file);
      const a = anchorAt(raw, row);
      if (a.error !== undefined || a.pos === undefined) {
        bad.push(`${where}: ${a.error}`);
        continue;
      }
      for (const [prop, wants] of Object.entries(row.want)) {
        const r = read(sf, a.pos, row.unit, prop);
        if (r.value === undefined) {
          bad.push(`${where}: ${r.error}`);
          continue;
        }
        for (const w of wants) if (!holds(r.value, w)) bad.push(`${where}: ${prop} is ${r.value.slice(0, 140)}, expected ${w}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the matchers: a token needs its closing ), a utility is matched whole", () => {
    expect(holds('"var(--status-blocked-text)"', "var(--status-blocked)")).toBe(false);
    expect(holds('"text-[var(--status-blocked-text)]"', BLOCKED_C)).toBe(true);
    expect(holds('"hover:text-danger"', "text-danger")).toBe(false);
    expect(holds('"text-danger/50"', "text-danger")).toBe(false);
    expect(holds('"bg-[var(--status-blocked)]"', "bg-[var(--status-blocked)]/12")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Replacement floors
// ---------------------------------------------------------------------------
//
// red-text.floors.json: per file, per variant prefix, the number of old
// sites USMCPO-110 moved to each new spelling (counted on main before the
// change, with the old spellings mapped to the new ones; a dropped `dark:`
// partner is not a site). The bans stop the old spellings coming back; this stops a
// fixed site being swapped to something else (a plain `text-muted-foreground`
// where the slip label was red). New uses only raise a count.

const NEW_SPELLINGS = [
  "text-danger",
  "text-[var(--status-done-text)]",
  "text-[var(--status-blocked-text)]",
  "text-[var(--status-neutral-text)]",
  "text-[var(--status-review-text)]",
];

function spellingCounts(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const u of NEW_SPELLINGS) {
    // Whole utility, no `/` modifier; the prefix is everything up to the utility in that class token.
    const m = text.matchAll(new RegExp(`(?<![^\\s"'\`{(])((?:[^\\s"'\`{}()]*?:)?)${esc(u)}(?![\\w/-])`, "g"));
    for (const [, p] of m) out[`${p}|${u}`] = (out[`${p}|${u}`] ?? 0) + 1;
  }
  return out;
}

describe("replacement floors (USMCPO-110)", () => {
  const floors = FLOORS as Record<string, Record<string, number>>;

  it("cover the 189 sites in 95 files", () => {
    expect(Object.keys(floors).length).toBe(95);
    expect(Object.values(floors).flatMap((f) => Object.values(f)).reduce((a, b) => a + b, 0)).toBe(189);
  });

  it("no file has fewer red/status text classes than USMCPO-110 put there", () => {
    const bad: string[] = [];
    for (const [file, want] of Object.entries(floors)) {
      const f = FILES.find((x) => x.file === file);
      if (!f) {
        bad.push(`${file}: missing; if it moved, move its floor too`);
        continue;
      }
      const got = spellingCounts(f.text);
      for (const [k, n] of Object.entries(want)) {
        if ((got[k] ?? 0) < n) {
          const [p, u] = k.split("|");
          bad.push(
            `${file}: ${got[k] ?? 0} × ${p}${u}, floor ${n}. A red/status text class was removed here; ` +
              "if on purpose, lower this file's floor in the table.",
          );
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
