/**
 * Test-only. Works out which custom properties reach `<html>` for a skin in
 * each theme mode, from the real CSS: globals.css plus the skin blocks
 * `allSkinsCss()` writes. It reads the selectors themselves (a gate like
 * `:root:not(.light):where(:not(.skin-atelier))` is evaluated, not assumed),
 * and applies the cascade: the highest specificity wins, later source wins a
 * tie.
 *
 * Used by badge-contrast, danger-contrast, os-dark-gate and the highlight
 * tests. Before USMCPO-110 each test merged blocks by hand, and the one that
 * skipped globals.css could not see that its OS-dark block painted dark badge
 * ink on Atelier's light page.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./contrast";
import { allSkinsCss } from "./skins";

export type Mode = { name: string; cls: "light" | "dark" | null; osDark: boolean };

/** The 5 ways a page can be themed: the theme cookie's class (or none, System) × the OS setting. */
export const MODES: readonly Mode[] = [
  { name: "light cookie", cls: "light", osDark: false },
  { name: "light cookie, OS dark", cls: "light", osDark: true },
  { name: "dark cookie", cls: "dark", osDark: false },
  { name: "System, OS light", cls: null, osDark: false },
  { name: "System, OS dark", cls: null, osDark: true },
];

export const OS_DARK = "@media (prefers-color-scheme: dark)";
const OS_LIGHT = "@media (prefers-color-scheme: light)";

export type Rule = {
  /** Enclosing at-rules and parent rules, outermost first (e.g. `["@custom-variant dark", OS_DARK]`). */
  path: string[];
  selector: string;
  decls: Record<string, string>;
  /** Position in the combined source (globals.css first, then the skin CSS). */
  order: number;
};

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

export const GLOBALS_CSS = stripComments(
  readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8"),
);

function decls(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of body.split(";")) {
    const i = d.indexOf(":");
    if (i < 0) continue;
    const k = d.slice(0, i).trim();
    if (/^[a-z0-9-]+$/i.test(k)) out[k] = d.slice(i + 1).trim();
  }
  return out;
}

/** Every block in a stylesheet, innermost and outer alike, with its enclosing preludes. */
export function parseRules(css: string, startOrder = 0): Rule[] {
  const out: Rule[] = [];
  const stack: Array<{ prelude: string; body: string }> = [];
  let buf = "";
  for (const ch of stripComments(css)) {
    if (ch === "{") {
      stack.push({ prelude: buf.trim(), body: "" });
      buf = "";
    } else if (ch === "}") {
      const top = stack.pop();
      if (!top) throw new Error("unbalanced } in CSS");
      top.body += buf;
      buf = "";
      out.push({
        path: stack.map((s) => s.prelude),
        selector: top.prelude,
        decls: decls(top.body),
        order: startOrder + out.length,
      });
    } else if (ch === ";") {
      if (stack.length) stack[stack.length - 1].body += buf + ";";
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (stack.length) throw new Error("unbalanced { in CSS");
  return out;
}

/** Split on `sep` outside parentheses. */
export function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === sep && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** The compound before the first combinator (descendant space, >, +, ~). */
function firstCompound(sel: string): { head: string; rest: boolean } {
  let depth = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && /[\s>+~]/.test(ch)) return { head: sel.slice(0, i), rest: sel.slice(i).trim() !== "" };
  }
  return { head: sel, rest: false };
}

/** The `(...)` argument starting at s[i] === "("; returns [inner, index after ")"]. */
function args(s: string, i: number): [string, number] {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "(") depth++;
    if (s[j] === ")" && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  throw new Error(`unclosed ( in ${s}`);
}

const IDENT = /^-?[a-z_][a-z0-9_-]*/i;

/**
 * Does this compound selector match `<html>` with these classes? Reads
 * `:root`, `html`, classes, `:not` / `:where` / `:is`, `&` and `*`. Anything
 * else (`:hover`, `[attr]`, another element) cannot be one of the theme gates:
 * with `strict` it throws, so the gate guard cannot misread a new gate form;
 * without, it does not match.
 */
export function matchesRoot(compound: string, classes: ReadonlySet<string>, strict = false): boolean {
  const unknown = (what: string) => {
    if (strict) throw new Error(`matchesRoot: unsupported ${what} in ${compound}`);
    return false;
  };
  let i = 0;
  let ok = true;
  while (i < compound.length) {
    const ch = compound[i];
    if (ch === "&" || ch === "*") {
      i++;
    } else if (ch === ".") {
      const m = compound.slice(i + 1).match(IDENT);
      if (!m) return unknown("class");
      ok &&= classes.has(m[0]);
      i += 1 + m[0].length;
    } else if (compound.startsWith("::", i)) {
      const m = compound.slice(i + 2).match(IDENT);
      i += 2 + (m?.[0].length ?? 0); // a pseudo-element: matches on the root element's box
    } else if (ch === ":") {
      const m = compound.slice(i + 1).match(IDENT);
      if (!m) return unknown("pseudo-class");
      const name = m[0];
      i += 1 + name.length;
      if (name === "root") continue;
      if (!["not", "where", "is"].includes(name) || compound[i] !== "(") return unknown(`:${name}`);
      const [inner, next] = args(compound, i);
      i = next;
      // An item with a combinator (`:root:not(.light) *`) reaches <html> only through its own root compound.
      const any = splitTop(inner, ",").some((item) => matchesRoot(firstCompound(item).head, classes, strict));
      ok &&= name === "not" ? !any : any;
    } else {
      const m = compound.slice(i).match(IDENT);
      if (!m) return unknown(`"${compound.slice(i)}"`);
      if (m[0] !== "html" && strict) return unknown(`element ${m[0]}`);
      ok &&= m[0] === "html";
      i += m[0].length;
    }
  }
  return ok;
}

/** True when the rule's selector (any list item) can apply to elements on a page whose `<html>` has these classes. */
export function gateOpen(selector: string, classes: ReadonlySet<string>): boolean {
  return splitTop(selector, ",").some((item) => matchesRoot(firstCompound(item).head, classes, true));
}

/** CSS specificity [ids, classes, types] of one complex selector. `&` and `*` add nothing. */
export function specificity(sel: string): [number, number, number] {
  const s: [number, number, number] = [0, 0, 0];
  const add = (o: [number, number, number]) => o.forEach((v, k) => (s[k] += v));
  let i = 0;
  while (i < sel.length) {
    const ch = sel[i];
    if (ch === "#") {
      const m = sel.slice(i + 1).match(IDENT);
      s[0]++;
      i += 1 + (m?.[0].length ?? 0);
    } else if (ch === "." ) {
      const m = sel.slice(i + 1).match(IDENT);
      s[1]++;
      i += 1 + (m?.[0].length ?? 0);
    } else if (ch === "[") {
      s[1]++;
      i = sel.indexOf("]", i) + 1;
    } else if (sel.startsWith("::", i)) {
      const m = sel.slice(i + 2).match(IDENT);
      s[2]++;
      i += 2 + (m?.[0].length ?? 0);
    } else if (ch === ":") {
      const m = sel.slice(i + 1).match(IDENT);
      const name = m?.[0] ?? "";
      i += 1 + name.length;
      if (sel[i] === "(") {
        const [inner, next] = args(sel, i);
        i = next;
        if (name === "where") continue;
        if (["not", "is", "has"].includes(name)) {
          const parts = splitTop(inner, ",").map(specificity);
          add(parts.reduce((a, b) => (cmpSpec(a, b) >= 0 ? a : b)));
          continue;
        }
      }
      s[1]++;
    } else if (/[a-z]/i.test(ch)) {
      const m = sel.slice(i).match(IDENT);
      s[2]++;
      i += m?.[0].length ?? 1;
    } else {
      i++;
    }
  }
  return s;
}

export function cmpSpec(a: readonly number[], b: readonly number[]): number {
  for (let k = 0; k < 3; k++) if (a[k] !== b[k]) return a[k] - b[k];
  return 0;
}

export const GLOBAL_RULES = parseRules(GLOBALS_CSS);
export const SKIN_CSS = allSkinsCss();
export const SKIN_RULES = parseRules(SKIN_CSS, GLOBAL_RULES.length);

export function rootClasses(skinId: string, mode: Mode): Set<string> {
  const c = new Set([`skin-${skinId}`]);
  if (mode.cls) c.add(mode.cls);
  return c;
}

/**
 * The custom properties (and `color-scheme`) `<html>` ends up with for this
 * skin and mode. Only top-level rules and rules inside the OS colour-scheme
 * media queries count; `@layer`, `@theme` and other at-rules set no tokens on
 * `<html>` today (a token added there would need this model extended).
 */
export function resolve(skinId: string, mode: Mode, extraCss = ""): Record<string, string> {
  const classes = rootClasses(skinId, mode);
  const extra = extraCss ? parseRules(extraCss, GLOBAL_RULES.length + SKIN_RULES.length) : [];
  const won: Record<string, { v: string; spec: [number, number, number]; order: number }> = {};
  for (const r of [...GLOBAL_RULES, ...SKIN_RULES, ...extra]) {
    const p = r.path.join(" | ");
    const live = p === "" || (p === OS_DARK && mode.osDark) || (p === OS_LIGHT && !mode.osDark);
    if (!live || r.selector.startsWith("@")) continue;
    // Only selectors that target <html> itself (no combinator) set its tokens.
    const items = splitTop(r.selector, ",").filter((item) => {
      const { head, rest } = firstCompound(item);
      return !rest && !head.includes("::") && matchesRoot(head, classes);
    });
    if (!items.length) continue;
    const spec = items.map(specificity).reduce((a, b) => (cmpSpec(a, b) >= 0 ? a : b));
    for (const [k, v] of Object.entries(r.decls)) {
      const cur = won[k];
      if (!cur || cmpSpec(spec, cur.spec) > 0 || (cmpSpec(spec, cur.spec) === 0 && r.order > cur.order)) {
        won[k] = { v, spec, order: r.order };
      }
    }
  }
  return Object.fromEntries(Object.entries(won).map(([k, w]) => [k, w.v]));
}

/** Declarations of the one top-level (or OS-dark) globals.css block with exactly this selector that declares `marker`. */
export function globalsBlock(selector: string, marker: string, path: string[] = []): Record<string, string> {
  const found = GLOBAL_RULES.filter(
    (r) => r.selector === selector && r.path.join(" | ") === path.join(" | ") && marker in r.decls,
  );
  if (found.length !== 1) throw new Error(`expected 1 "${selector}" block declaring ${marker}, found ${found.length}`);
  return found[0].decls;
}

// ── Colour maths (sRGB compositing, the model badge-contrast.test.ts has always used) ──

export type Rgba = { rgb: [number, number, number]; a: number };

/** `#rgb`, `#rrggbb` or `rgb(r g b / a)`. Anything else throws, so a token that is not a literal colour fails loudly. */
export function parseColour(v: string): Rgba {
  const s = v.trim();
  let m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) return { rgb: [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16)) as Rgba["rgb"], a: 1 };
  m = s.match(/^#([0-9a-f]{3})$/i);
  if (m) return { rgb: [0, 1, 2].map((i) => parseInt(m![1][i] + m![1][i], 16)) as Rgba["rgb"], a: 1 };
  m = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[/,]\s*([\d.]+)(%?))?\s*\)$/i);
  if (m) {
    const a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a };
  }
  throw new Error(`not a literal colour: ${v}`);
}

export const toHex = (rgb: readonly number[]) =>
  "#" + rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");

/** `colour` at `alpha` (0-1, times its own alpha) painted over an opaque `under`. Returns #rrggbb. */
export function over(colour: string, alpha: number, under: string): string {
  const c = parseColour(colour);
  const u = parseColour(under);
  if (u.a !== 1) throw new Error(`ground must be opaque: ${under}`);
  const a = alpha * c.a;
  return toHex(c.rgb.map((v, i) => a * v + (1 - a) * u.rgb[i]));
}

/**
 * WCAG contrast of two opaque literal colours, for the theme tests. Unlike the
 * raw `contrastRatio` (6-digit hex only; anything else gives NaN, which slips
 * past `<` and `>=` checks), it reads every form `parseColour` reads and throws
 * on anything else, on a see-through colour, or on a NaN result.
 */
export function ratio(a: string, b: string): number {
  const [ca, cb] = [parseColour(a), parseColour(b)];
  if (ca.a !== 1 || cb.a !== 1) throw new Error(`contrast needs opaque colours: ${a} on ${b}`);
  const r = contrastRatio(toHex(ca.rgb), toHex(cb.rgb));
  if (!Number.isFinite(r)) throw new Error(`contrast is not a number: ${a} on ${b}`);
  return r;
}

// ── Derived tokens (USMCPO-117) ──

/** The one form `--text-muted-on-wash` may take (globals.css): an sRGB mix, so the model below is exact. */
export const MUTED_ON_WASH_FORM = /^color-mix\(in srgb, var\(--text\) (\d+(?:\.\d+)?)%, var\(--text-muted\)\)$/;

/**
 * The row grey: `--text-muted-on-wash` worked out for one skin and mode. A
 * custom property's `var()`s are substituted where it is declared (`:root`),
 * so the mix uses the root `--text` and `--text-muted`. Throws on any other form.
 */
export function mutedOnWash(t: Record<string, string>): string {
  const v = t["--text-muted-on-wash"];
  const m = v?.match(MUTED_ON_WASH_FORM);
  if (!m) throw new Error(`--text-muted-on-wash is not color-mix(in srgb, var(--text) N%, var(--text-muted)): ${v}`);
  return over(t["--text"], Number(m[1]) / 100, t["--text-muted"]);
}

/**
 * The tokens inside a row that carries `style` (e.g. `highlightRowStyle(key)`):
 * the root tokens, with each custom property the style sets on top. A value of
 * `var(--x)` takes the root's `--x` (the row grey is worked out by `mutedOnWash`);
 * anything else is kept as written.
 */
export function rowTokens(t: Record<string, string>, style: object | undefined): Record<string, string> {
  const out = { ...t };
  for (const [k, v] of Object.entries(style ?? {})) {
    if (!k.startsWith("--")) continue;
    const ref = String(v).match(/^var\((--[a-z0-9-]+)\)$/)?.[1];
    out[k] = !ref ? String(v) : ref === "--text-muted-on-wash" ? mutedOnWash(t) : t[ref];
  }
  return out;
}

/** The one form the default `--input-fill` / `--input-fill-hover` take (globals.css :root). */
export const INPUT_FILL_FORM = /^color-mix\(in oklab, var\((--[a-z0-9-]+)\) (\d+)%, transparent\)$/;

/** Tailwind's `@theme` block in globals.css (its aliases, e.g. `--color-input: var(--border)`). */
export const THEME_DECLS: Record<string, string> = (() => {
  const found = GLOBAL_RULES.filter((r) => r.path.length === 0 && r.selector === "@theme");
  if (found.length !== 1) throw new Error(`expected 1 @theme block, found ${found.length}`);
  return found[0].decls;
})();

/**
 * The dark-mode fill an input paints over `ground` (USMCPO-117 H), from the
 * resolved `--input-fill` / `--input-fill-hover`: either the default
 * `color-mix(in oklab, var(--color-input) N%, transparent)` (`--color-input`
 * followed through `@theme` to the skin token, at alpha N), or a solid
 * `var(--x)`. Throws on any other form, or on a see-through `var(--x)`.
 */
export function inputFill(t: Record<string, string>, token: "--input-fill" | "--input-fill-hover", ground: string): string {
  const v = t[token];
  const mix = v?.match(INPUT_FILL_FORM);
  if (mix) {
    const theme = THEME_DECLS[mix[1]];
    const target = theme ? theme.match(/^var\((--[a-z0-9-]+)\)$/)?.[1] : mix[1];
    if (!target || !t[target]) throw new Error(`${token}: cannot follow ${mix[1]}`);
    return over(t[target], Number(mix[2]) / 100, ground);
  }
  const ref = v?.match(/^var\((--[a-z0-9-]+)\)$/)?.[1];
  if (ref && t[ref]) {
    if (parseColour(t[ref]).a !== 1) throw new Error(`${token}: ${ref} (${t[ref]}) is not opaque`);
    return t[ref];
  }
  throw new Error(`${token}: unmodelled value ${v}`);
}
