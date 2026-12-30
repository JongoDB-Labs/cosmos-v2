// @vitest-environment node
/**
 * Text straight on the page ground (USMCPO-117 I).
 *
 * Page text (not on a card or panel) sits on a different ground per skin, and
 * this file reads each one from the CSS instead of assuming `--bg`:
 *
 *   - Universe keeps the background picture. In dark mode the shell is
 *     see-through (dashboard-shell.tsx `dark:bg-transparent`) and the page is
 *     the body picture (the user's own, or /bg-dark.jpeg) under a fixed scrim,
 *     `body::after` in globals.css. The picture can be anything, so it is
 *     modelled as pure white under the scrim. Its light mode is the solid
 *     shell, `--bg`.
 *   - Every other skin turns the picture and scrim off in its extras
 *     (`body::after { content: none }`, skins.ts) and paints a faint pattern
 *     on `[data-app-canvas]` over `--bg`, in both modes. The pattern's colour
 *     and alpha are read from that one rule. Its strongest point is where its
 *     layers cross: n layers of alpha a give 1-(1-a)^n (Atelier's grid is two,
 *     its lines crossing).
 *
 * On each skin's page, in all 5 modes: every text token, each badge on its
 * tint, the row grey on each highlight wash, and in dark modes grey and the
 * row grey on the input fill (rest and hover, plain and washed) clear 4.5:1.
 * Then the stacked grounds: backlog rows are see-through, so a highlighted
 * row's wash sits on the page, and a badge's tint or the story-point chip on
 * the wash.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIN_PRESETS, type SkinPreset } from "./skins";
import {
  GLOBAL_RULES,
  MODES,
  OS_DARK,
  inputFill,
  mutedOnWash,
  over,
  parseColour,
  parseRules,
  ratio,
  resolve,
  rowTokens,
  splitTop,
  toHex,
  type Mode,
} from "./cascade.testkit";
import { WORK_ITEM_HIGHLIGHTS, WORK_ITEM_HIGHLIGHT_ORDER, highlightRowStyle } from "@/lib/work-items/highlights";

/** A badge's tint percent (badge.tsx; badge-contrast.test.ts reads it from the rendered Badge and pins 12). */
const BADGE_TINT = 0.12;
const TYPED = ["progress", "review", "done", "blocked", "critical", "strategic", "discovery"] as const;
const WASH = Number(highlightRowStyle("RED")?.backgroundColor?.toString().match(/ (\d+)%, transparent\)$/)?.[1]) / 100;

// ── The page ground, from the CSS ──

/** Each skin's extras, parsed. */
const extrasRules = (p: SkinPreset) => (p.extras ? parseRules(p.extras) : []);
const turnsPictureOff = (p: SkinPreset) =>
  extrasRules(p).some((r) => /\bbody::after$/.test(r.selector) && r.decls.content === "none");

/** The `[data-app-canvas]` pattern: one colour (a literal, or a `var()` token), in n gradient layers. */
function pattern(p: SkinPreset): { colour: string; layers: number } {
  const rules = extrasRules(p).filter((r) => r.selector.includes("[data-app-canvas]"));
  if (rules.length !== 1) throw new Error(`${p.id}: expected 1 [data-app-canvas] rule, found ${rules.length}`);
  const image = rules[0].decls["background-image"];
  if (!image) throw new Error(`${p.id}: [data-app-canvas] has no background-image`);
  const layers = splitTop(image, ",");
  const colours = layers.map((layer) => {
    const inner = layer.match(/^(?:repeating-)?(?:linear|radial)-gradient\((.*)\)$/)?.[1];
    if (!inner) throw new Error(`${p.id}: not a gradient layer: ${layer}`);
    const found = [...inner.matchAll(/rgba?\([^)]*\)|var\(--[a-z0-9-]+\)/g)].map((m) => m[0]);
    if (found.length !== 1) throw new Error(`${p.id}: expected one colour in ${layer}, found ${found.join(", ")}`);
    return found[0];
  });
  if (new Set(colours).size !== 1) throw new Error(`${p.id}: layers differ in colour: ${colours.join(", ")}`);
  return { colour: colours[0], layers: layers.length };
}

/** Both dark `body::after` scrims in globals.css: the theme cookie's and the OS-dark one. */
const SCRIMS = [
  GLOBAL_RULES.filter((r) => r.path.length === 0 && r.selector === ":root.dark body::after"),
  GLOBAL_RULES.filter((r) => r.path.join(" | ") === OS_DARK && r.selector === ":root:not(.light) body::after"),
];

function scrim() {
  const [a, b] = SCRIMS.map((rules) => {
    if (rules.length !== 1) throw new Error(`expected 1 scrim rule, found ${rules.length}`);
    return rules[0].decls.background;
  });
  return { cookie: a, os: b, colour: parseColour(a) };
}

const isDark = (t: Record<string, string>) => t["color-scheme"] === "dark";

/** The page colour behind page text, at its worst point, for one skin and mode. */
function page(p: SkinPreset, t: Record<string, string>): { colour: string; what: string } {
  if (!turnsPictureOff(p)) {
    if (!isDark(t)) return { colour: t["--bg"], what: "--bg (solid shell)" };
    const s = scrim().colour;
    return { colour: over(toHex(s.rgb), s.a, "#ffffff"), what: `white picture under the ${s.a} scrim` };
  }
  const pat = pattern(p);
  const raw = pat.colour.startsWith("var(") ? t[pat.colour.slice(4, -1)] : pat.colour;
  const c = parseColour(raw);
  const strongest = 1 - (1 - c.a) ** pat.layers;
  return { colour: over(toHex(c.rgb), strongest, t["--bg"]), what: `${raw} x${pat.layers} at ${strongest.toFixed(4)} over --bg` };
}

const CASES = SKIN_PRESETS.flatMap((p) => MODES.map((mode) => ({ p, mode })));
const name = (p: SkinPreset, mode: Mode) => `${p.label}, ${mode.name}`;

describe("the page ground is read from the CSS", () => {
  it("Universe is the only skin that keeps the background picture", () => {
    expect(SKIN_PRESETS.filter((p) => !turnsPictureOff(p)).map((p) => p.id)).toEqual(["universe"]);
  });

  it("every other skin has one [data-app-canvas] pattern; Atelier's is its two-layer --atelier-grid", () => {
    const pats = Object.fromEntries(SKIN_PRESETS.filter(turnsPictureOff).map((p) => [p.id, pattern(p)]));
    expect(Object.keys(pats).sort()).toEqual(["atelier", "clinical", "field", "ledger", "studio"]);
    expect(pats.atelier).toEqual({ colour: "var(--atelier-grid)", layers: 2 });
    for (const id of ["clinical", "field", "ledger", "studio"]) expect(pats[id].layers, id).toBe(1);
  });

  it("Universe dark shows the picture through a see-through shell, and its light shell is solid", () => {
    const shell = readFileSync(join(process.cwd(), "src/components/layouts/dashboard-shell.tsx"), "utf8");
    const cls = shell.match(/data-app-canvas\s+className="([^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(cls).toEqual(expect.arrayContaining(["bg-[var(--bg)]", "dark:bg-transparent"]));
  });

  it("both dark scrims in globals.css are the same colour", () => {
    const s = scrim();
    expect(s.os).toBe(s.cookie);
    expect(s.colour.a).toBeGreaterThan(0);
    expect(s.colour.a).toBeLessThan(1);
  });

  it("the wash is highlightRowStyle's 12%", () => {
    expect(WASH).toBe(0.12);
  });
});

/** Every check on one ground, collected as failure strings. */
function checker() {
  const fails: string[] = [];
  let n = 0;
  const check = (fg: string, bg: string, what: string) => {
    n++;
    const r = ratio(fg, bg);
    if (r < 4.5) fails.push(`${what}: ${fg} on ${bg} ${r.toFixed(2)}:1`);
  };
  return { check, fails, count: () => n };
}

describe("text on the page ground", () => {
  for (const { p, mode } of CASES) {
    it(`every text token, badge and row grey clears 4.5:1 on the page: ${name(p, mode)}`, () => {
      const t = resolve(p.id, mode);
      const pg = page(p, t);
      const { check, fails } = checker();
      const tokens = Object.keys(t).filter((k) => /^--(text|text-muted|primary|danger|status-[a-z]+-text)$/.test(k));
      // Positive control: the 4 named tokens and the 8 badge inks are all here.
      expect(tokens.length, tokens.join(" ")).toBeGreaterThanOrEqual(12);
      for (const k of tokens) check(t[k], pg.colour, `${k} on the page (${pg.what})`);
      for (const v of TYPED) check(t[`--status-${v}-text`], over(t[`--status-${v}`], BADGE_TINT, pg.colour), `${v} badge`);
      check(t["--status-neutral-text"], over(t["--text-muted"], BADGE_TINT, pg.colour), "neutral badge");
      const rowGrey = mutedOnWash(t);
      for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
        const washed = over(t[WORK_ITEM_HIGHLIGHTS[key].cssVar], WASH, pg.colour);
        check(rowGrey, washed, `row grey on the ${key} wash`);
        if (!isDark(t)) continue;
        for (const token of ["--input-fill", "--input-fill-hover"] as const) {
          check(rowGrey, inputFill(t, token, washed), `row grey on ${token} on the ${key} wash`);
        }
      }
      if (isDark(t)) {
        for (const token of ["--input-fill", "--input-fill-hover"] as const) {
          check(t["--text-muted"], inputFill(t, token, pg.colour), `--text-muted on ${token} on the page`);
        }
      }
      expect(fails).toEqual([]);
    });
  }
});

describe("stacked: page, then a highlight wash, then a badge or chip", () => {
  it("every badge tint, the story-point chip and the row grey clear 4.5:1, in 1800 cases", () => {
    const { check, fails, count } = checker();
    for (const { p, mode } of CASES) {
      const t = resolve(p.id, mode);
      const pg = page(p, t).colour;
      for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
        const at = `${name(p, mode)}, ${key} wash`;
        const washed = over(t[WORK_ITEM_HIGHLIGHTS[key].cssVar], WASH, pg);
        // Inside the row: its tokens (the row grey replaces --text-muted).
        const row = rowTokens(t, highlightRowStyle(key));
        for (const v of TYPED) check(row[`--status-${v}-text`], over(row[`--status-${v}`], BADGE_TINT, washed), `${at}: ${v} badge`);
        // The neutral badge tints with var(--text-muted): the row grey here.
        check(row["--status-neutral-text"], over(row["--text-muted"], BADGE_TINT, washed), `${at}: neutral badge`);
        // The story-point chip: --text on bg-[var(--border)] (backlog-view.tsx).
        check(row["--text"], over(row["--border"], 1, washed), `${at}: story-point chip`);
        check(row["--text-muted"], washed, `${at}: row grey`);
      }
    }
    expect(count()).toBe(1800);
    expect(fails).toEqual([]);
  });
});
