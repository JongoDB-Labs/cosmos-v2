// @vitest-environment jsdom
/**
 * Dark input fills and placeholders (USMCPO-117 H, J).
 *
 * In dark mode inputs, selects, the date picker, input groups and outline
 * buttons paint a fill over whatever is behind them. It used to be
 * `dark:bg-input/30` (hover `/50`): `--color-input` (= `--border`) at 30% /
 * 50%. Atelier dark's `--border` is a see-through light white, so that fill
 * lightened its teal grounds until the grey placeholder failed (4.23:1 at
 * rest, 3.85 hovered on `--overlay`). The fill is now two tokens,
 * `--input-fill` / `--input-fill-hover` (globals.css), equal to the old
 * classes by default; Atelier dark sets solid grounds (skins.ts).
 *
 * This file checks the tokens (their exact form, and the contrast of grey on
 * the fill every skin and dark mode really paints), that every fill site uses
 * them (source scan + per-site checks + rendered after `cn()`), and the
 * placeholder fixes of J (the base `::placeholder` rule, the builder
 * textareas, the bulk toolbars and the tour inputs).
 *
 * `color-mix(in oklab, X N%, transparent)` is modelled as X at alpha N, per
 * sRGB channel, like the other theme tests (badge-contrast.test.ts).
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { render, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIN_PRESETS } from "./skins";
import { GLOBAL_RULES, INPUT_FILL_FORM, MODES, THEME_DECLS, inputFill, mutedOnWash, over, ratio, resolve } from "./cascade.testkit";
import { code, rel, sources } from "./source-scan.testkit";
import { WORK_ITEM_HIGHLIGHTS, WORK_ITEM_HIGHLIGHT_ORDER, highlightRowStyle } from "@/lib/work-items/highlights";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { CommandInput } from "@/components/ui/command";
// cmdk's own root, not ui/command's `Command` wrapper: the app does not import
// that wrapper, and dead-exports.arch.test.ts keeps it on its unimported list.
import { Command as CmdkRoot } from "cmdk";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// ── The tokens ──

const ROOT_FILL = GLOBAL_RULES.filter((r) => r.path.length === 0 && r.selector === ":root" && "--input-fill" in r.decls);
const PAGE = ["--bg", "--surface", "--overlay"] as const;
const WASH_PERCENT = Number(highlightRowStyle("RED")?.backgroundColor?.toString().match(/ (\d+)%, transparent\)$/)?.[1]);

const DARK = SKIN_PRESETS.flatMap((p) =>
  MODES.map((mode) => ({ p, mode, t: resolve(p.id, mode) })).filter((c) => c.t["color-scheme"] === "dark"),
);

describe("--input-fill tokens", () => {
  it("are declared once on :root, exactly as the old classes painted (--color-input at 30% / 50%)", () => {
    expect(ROOT_FILL.length).toBe(1);
    const d = ROOT_FILL[0].decls;
    expect(d["--input-fill"]).toBe("color-mix(in oklab, var(--color-input) 30%, transparent)");
    expect(d["--input-fill-hover"]).toBe("color-mix(in oklab, var(--color-input) 50%, transparent)");
    expect(d["--input-fill"]).toMatch(INPUT_FILL_FORM);
    expect(THEME_DECLS["--color-input"]).toBe("var(--border)");
    expect(WASH_PERCENT).toBe(12);
  });

  it("are checked in every skin's dark modes (positive control)", () => {
    // Atelier has one dark mode (the dark cookie: it does not follow the OS); the others have two.
    expect(DARK.map((c) => c.p.id).filter((id) => id === "atelier").length).toBe(1);
    expect(new Set(DARK.map((c) => c.p.id))).toEqual(new Set(SKIN_PRESETS.map((p) => p.id)));
  });

  for (const { p, mode, t } of DARK) {
    it(`grey and the row grey clear 4.5:1 on the dark fill, at rest and hovered: ${p.label}, ${mode.name}`, () => {
      const grey = t["--text-muted"];
      const rowGrey = mutedOnWash(t);
      const fails: string[] = [];
      const check = (ink: string, inkName: string, bg: string, where: string) => {
        const r = ratio(ink, bg);
        if (r < 4.5) fails.push(`${inkName} ${ink} on ${where} (${bg}): ${r.toFixed(2)}:1`);
      };
      for (const token of ["--input-fill", "--input-fill-hover"] as const) {
        for (const g of PAGE) {
          check(grey, "--text-muted", inputFill(t, token, t[g]), `${token} over ${g}`);
          for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
            const washed = over(t[WORK_ITEM_HIGHLIGHTS[key].cssVar], WASH_PERCENT / 100, t[g]);
            // Inside a highlighted row grey text IS the row grey: the row sets
            // --text-muted and --color-muted-foreground to it (highlights.ts).
            check(rowGrey, "row grey", inputFill(t, token, washed), `${token} over ${g} + ${key} wash`);
          }
        }
      }
      expect(fails).toEqual([]);
    });
  }
});

// ── The sites ──

/** Double-quoted string literals in a file's code (comments stripped). */
const literals = (text: string) => [...code(text).matchAll(/"([^"\n]*)"/g)].map((m) => m[1]);
const classList = (s: string) => s.split(/\s+/).filter(Boolean);

const SITES: Array<{ file: string; fill: number; hover: number }> = [
  { file: "src/components/ui/input.tsx", fill: 1, hover: 0 },
  { file: "src/components/ui/textarea.tsx", fill: 1, hover: 0 },
  { file: "src/components/ui/select.tsx", fill: 1, hover: 1 },
  { file: "src/components/ui/searchable-select.tsx", fill: 1, hover: 1 },
  { file: "src/components/ui/searchable-multi-select.tsx", fill: 1, hover: 1 },
  { file: "src/components/ui/date-picker.tsx", fill: 1, hover: 1 },
  { file: "src/components/ui/input-group.tsx", fill: 1, hover: 0 },
  { file: "src/components/ui/button.tsx", fill: 1, hover: 1 },
  { file: "src/components/boards/builder/config-panel.tsx", fill: 2, hover: 0 },
];
const FILL = "dark:bg-[var(--input-fill)]";
const HOVER = "dark:hover:bg-[var(--input-fill-hover)]";

describe("dark input fill sites", () => {
  it("no source paints the old dark:bg-input/30 or dark:hover:bg-input/50", () => {
    const offenders = sources
      .filter((f) => /dark:bg-input\/30|dark:hover:bg-input\/50/.test(code(readFileSync(f, "utf8"))))
      .map(rel);
    expect(sources.length).toBeGreaterThan(500);
    expect(offenders).toEqual([]);
  });

  it("10 fill sites and 5 hover sites, in all", () => {
    expect(SITES.reduce((n, s) => n + s.fill, 0)).toBe(10);
    expect(SITES.reduce((n, s) => n + s.hover, 0)).toBe(5);
  });

  for (const s of SITES) {
    it(`${s.file}: uses the tokens and no other dark fill`, () => {
      const lits = literals(read(s.file));
      const fills = lits.filter((l) => classList(l).includes(FILL));
      const hovers = lits.filter((l) => classList(l).includes(HOVER));
      expect(fills.length, "fill literals").toBe(s.fill);
      expect(hovers.length, "hover literals").toBe(s.hover);
      for (const l of fills) expect(classList(l).filter((c) => c.startsWith("dark:bg-") && c !== FILL)).toEqual([]);
      for (const l of [...fills, ...hovers]) {
        expect(classList(l).filter((c) => c.startsWith("dark:hover:bg-") && c !== HOVER)).toEqual([]);
      }
    });
  }

  it("the token sits on the outline button variant", () => {
    const outline = code(read("src/components/ui/button.tsx")).match(/outline:\s*"([^"]*)"/)?.[1] ?? "";
    expect(classList(outline)).toEqual(expect.arrayContaining([FILL, HOVER]));
  });

  it("the 2 builder textareas colour their placeholder", () => {
    const areas = [...code(read("src/components/boards/builder/config-panel.tsx")).matchAll(/<textarea\b[^>]*?className="([^"]*)"/g)];
    expect(areas.length).toBe(2);
    for (const a of areas) expect(classList(a[1])).toContain("placeholder:text-muted-foreground");
  });
});

describe("dark input fills, rendered after cn()", () => {
  const has = (el: Element | null, ...cs: string[]) => {
    expect(el).not.toBeNull();
    const list = classList(el!.getAttribute("class") ?? "");
    for (const c of cs) expect(list, c).toContain(c);
    expect(list.filter((c) => /^dark:(hover:)?bg-input\//.test(c))).toEqual([]);
  };

  it("Input and Textarea", () => {
    const { container } = render(createElement("div", null, createElement(Input, { placeholder: "a" }), createElement(Textarea, { placeholder: "b" })));
    has(container.querySelector("input"), FILL);
    has(container.querySelector("textarea"), FILL);
    cleanup();
  });

  it("the outline Button", () => {
    const { container } = render(createElement(Button, { variant: "outline" }, "Go"));
    has(container.querySelector("button"), FILL, HOVER);
    cleanup();
  });

  it("the InputGroup inside ui/command's input", () => {
    const { container } = render(createElement(CmdkRoot, null, createElement(CommandInput, { placeholder: "Search" })));
    has(container.querySelector('[data-slot="command-input-wrapper"] [data-slot="input-group"]'), FILL);
    cleanup();
  });
});

// ── Placeholders (J) ──

describe("placeholder text (USMCPO-117 J)", () => {
  it("globals.css's @layer base colours every placeholder the normal grey", () => {
    // Preflight paints it `currentcolor` at 50% (about 2.5:1). This rule comes
    // after Preflight in the same layer; a `placeholder:` utility still wins.
    const rules = GLOBAL_RULES.filter((r) => r.path.join(" | ") === "@layer base" && r.selector === "::placeholder");
    expect(rules.length).toBe(1);
    expect(rules[0].decls).toEqual({ color: "var(--text-muted)" });
  });

  /** The className literal of the first element after `anchor` in a file. */
  const classAfter = (file: string, anchor: string) => {
    const src = code(read(file));
    const at = src.indexOf(anchor);
    expect(at, `${anchor} in ${file}`).toBeGreaterThan(-1);
    return classList(src.slice(at).match(/className="([^"]*)"/)?.[1] ?? "");
  };
  const bg = (cs: string[]) => cs.filter((c) => c.startsWith("bg-"));

  it("the 2 bulk-action toolbars are solid, so their inputs and text sit on a plain ground", () => {
    // Two className literals follow the guard: the sticky wrapper, then the bar.
    const bar = (file: string) => {
      const src = code(read(file));
      const at = src.indexOf("selectedCount > 0 && (canBulkEdit || canBulkDelete)");
      expect(at, file).toBeGreaterThan(-1);
      const [, toolbar] = [...src.slice(at).matchAll(/className="([^"]*)"/g)].map((m) => classList(m[1]));
      expect(toolbar, file).toContain("rounded-xl");
      return toolbar;
    };
    expect(bg(bar("src/components/work-items/work-items-view.tsx"))).toEqual(["bg-[var(--surface)]"]);
    expect(bg(bar("src/components/boards/table/table-view.tsx"))).toEqual(["bg-popover"]);
  });

  it("the 2 product-tour inputs sit on the page colour, not the primary tint", () => {
    for (const [file, anchor] of [
      ["src/components/tour/tour-feedback.tsx", "aria-label={`Feedback about"],
      ["src/components/tour/tour-ask.tsx", "aria-label={`Ask about"],
    ] as const) {
      const cs = classAfter(file, anchor);
      expect(bg(cs), file).toEqual(["bg-[var(--bg)]"]);
      expect(cs.join(" "), file).not.toContain("primary-tint");
    }
  });
});
