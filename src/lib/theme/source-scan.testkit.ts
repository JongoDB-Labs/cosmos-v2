/**
 * Test-only. The source files the theme arch tests read, and the tokens our
 * stylesheets declare. Shared by design-tokens.arch.test.ts and
 * red-text.arch.test.ts so the two agree on what counts as "our code" and
 * what counts as "a token that exists".
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

export const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const all = walk(join(ROOT, "src"));

/** Every token declared in a stylesheet or in the skin presets. */
export const declared = new Set<string>();
for (const f of all) {
  if (extname(f) === ".css" || f.endsWith("lib/theme/skins.ts")) {
    for (const [, name] of readFileSync(f, "utf8").matchAll(/(--[a-z0-9-]+)"?\s*:/g)) declared.add(name);
  }
}

/**
 * Namespaces Tailwind owns. `--color-*`, `--radius-*`, `--font-*` and friends
 * come from Tailwind's own theme (and from next/font, for the face variables),
 * so they are real at runtime while being declared nowhere we can read.
 */
export const TAILWIND_NAMESPACE =
  /^--(color|radius|font|text|tracking|leading|spacing|breakpoint|container|aspect|ease|animate|blur|perspective|shadow|inset|drop|backdrop|tw)-/;

/**
 * Set for us by a library at runtime, not by our stylesheets. Base UI's
 * positioner writes the anchor geometry onto the popup element, so the token is
 * real by the time anything reads it.
 */
export const PROVIDED_BY_LIBRARY = new Set(["--available-height", "--anchor-width", "--transform-origin"]);

/**
 * Set inline on a highlighted row by `highlightRowStyle` (lib/work-items/
 * highlights.ts, USMCPO-117 D) and read, with a fallback, by cells inside the
 * row: on a plain row the fallback (today's colour) is meant to show.
 * design-tokens.arch.test.ts checks highlightRowStyle still sets each one.
 */
export const SET_BY_ROW_STYLE = new Set(["--row-accent-text", "--row-hover-tint"]);

/** Absolute paths of our .ts/.tsx sources: no tests, no `src/plugins/**`. */
export const sources = all.filter((f) => {
  const rel = relative(ROOT, f);
  if (!/\.(ts|tsx)$/.test(rel)) return false;
  if (/\.(test|spec)\.(ts|tsx)$/.test(rel) || rel.includes("__tests__")) return false;
  // src/plugins/** is COMPOSED from private plugin repos and is not ours to
  // edit from here -- a violation there has to be fixed in that repo and
  // released, so failing this build on it would block core on a third party.
  // The composed build still gets the benefit: each plugin's own CI composes
  // core and runs these files, so adopting a rule is a per-plugin decision
  // rather than a cross-repo lockstep.
  return !rel.startsWith(join("src", "plugins"));
});

/**
 * Strip comments before matching. Every guard in this repo that skipped this
 * step ended up reading its own explanation: the prose above names the tokens
 * it exists to forbid, and so does the comment in lib/work-items/highlights.ts
 * that discusses `border-[var(--x)]` as a technique. Both would "fail" a rule
 * that greps raw source.
 */
export function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** `style={{ "--x": ... }}` — the file defines the token it then reads. */
export function setsInline(text: string, token: string): boolean {
  return new RegExp(`["']${token}["']\\s*:`).test(text);
}

/** A token is real if a stylesheet declares it, Tailwind or a library provides it, or the file sets it inline. */
export function isKnownToken(token: string, fileText: string): boolean {
  return (
    declared.has(token) ||
    TAILWIND_NAMESPACE.test(token) ||
    PROVIDED_BY_LIBRARY.has(token) ||
    SET_BY_ROW_STYLE.has(token) ||
    setsInline(fileText, token)
  );
}

export const rel = (f: string) => relative(ROOT, f);
