// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./contrast";
import { DEFAULT_SKIN_ID, SKIN_PRESETS, getSkinPreset } from "./skins";
import { GLOBAL_RULES, MODES, MUTED_ON_WASH_FORM, mutedOnWash, over as layer, ratio, resolve } from "./cascade.testkit";
import { WORK_ITEM_HIGHLIGHTS, WORK_ITEM_HIGHLIGHT_ORDER, highlightRowStyle } from "@/lib/work-items/highlights";

/**
 * Small muted text (`--text-muted`, 10px in the places below) must clear WCAG
 * AA, 4.5:1, on every ground it sits on, in light and dark, in the default skin.
 *
 * The skin, not globals.css, decides the colour at runtime: a skin's look
 * tokens override the :root ones. globals.css had darkened `--text-muted` for
 * this reason, and the default skin kept setting the old #64748B, which axe
 * measured at 4.32:1 on a calendar weekend cell (and 3.91:1 on a RAID card
 * chip, which since USMCPO-110 has the neutral Badge ink instead of muted text:
 * badge-contrast.test.ts checks that pair on the chip's own tint).
 *
 * Some grounds are translucent layers, so they are composited per sRGB
 * channel (alpha over), with the percentages read from the components:
 *   - a calendar weekend cell: `bg-muted/20` over the grid's `bg-border/50`
 *     over the page;
 *   - the selected row in the files list: `--primary` at 10% over the list's
 *     panel, itself `--surface` at 40% over the page;
 *   - a ticked scope in the Create API key dialog: `--primary` at 5% over the
 *     dialog.
 * The model reproduces axe's measurements; the first two `it`s pin that.
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const CALENDAR = read("src/components/boards/calendar/calendar-view.tsx");
const FILES = read("src/components/files/files-workspace.tsx");
const API_KEYS = read("src/components/settings/api-keys-manager.tsx");

function share(src: string, re: RegExp, what: string): number {
  const m = src.match(re);
  if (!m) throw new Error(`could not find ${what}`);
  return Number(m[1]) / 100;
}
const GRID_BORDER = share(CALENDAR, /grid grid-cols-7 gap-px bg-border\/(\d+)/, "the calendar grid's border tint");
const WEEKEND = share(CALENDAR, /isWeekend && "bg-muted\/(\d+)"/, "the calendar weekend cell's tint");
const FILES_PANEL = share(FILES, /<aside className="[^"]*bg-\[var\(--surface\)\]\/(\d+)"/, "the files list panel's tint");
const FILES_SELECTED = share(FILES, /selectedId === d\.id \? "bg-\[var\(--primary\)\]\/(\d+)"/, "the selected file row's tint");
const SCOPE_TICKED = share(
  API_KEYS,
  /\? "cursor-pointer border-\[var\(--primary\)\] bg-\[var\(--primary\)\]\/(\d+)"/,
  "a ticked API key scope's tint",
);

const SKIN = getSkinPreset(DEFAULT_SKIN_ID);
const OLD_LIGHT_INK = "#64748B";
const OLD_DARK_INK = "#8B8FA8";

const channels = (h: string) => {
  expect(h, `not a #rrggbb colour: ${h}`).toMatch(/^#[0-9a-f]{6}$/i);
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
};
const toHex = (rgb: number[]) => "#" + rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");
/** `top` at opacity `a` over `under`, per channel. */
const over = (top: string, a: number, under: string) =>
  toHex(channels(top).map((c, i) => a * c + (1 - a) * channels(under)[i]));

/** Every ground small muted text sits on, named, for one mode's look tokens. */
function grounds(t: Record<string, string>): Record<string, string> {
  return {
    "--bg": t["--bg"],
    "--surface": t["--surface"],
    "--overlay": t["--overlay"],
    "calendar day cell": t["--bg"],
    "calendar weekend cell": over(t["--surface"], WEEKEND, over(t["--border"], GRID_BORDER, t["--bg"])),
    "selected file row": over(t["--primary"], FILES_SELECTED, over(t["--surface"], FILES_PANEL, t["--bg"])),
    "ticked API key scope": over(t["--primary"], SCOPE_TICKED, t["--overlay"]),
  };
}

function hsl(h: string): [number, number, number] {
  const [r, g, b] = channels(h).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, s, l];
}

describe("muted text contrast in the default skin", () => {
  it("reads the real tints, and the model reproduces axe's measurements of the old light ink", () => {
    expect([GRID_BORDER, WEEKEND, FILES_PANEL, FILES_SELECTED, SCOPE_TICKED]).toEqual([0.5, 0.2, 0.4, 0.1, 0.05]);
    const g = grounds(SKIN.light);
    // axe, in Chromium, before this change: #64748b on #f3f4f6 = 4.32.
    expect(g["calendar weekend cell"]).toBe("#f3f4f6");
    expect(contrastRatio(OLD_LIGHT_INK, g["calendar weekend cell"])).toBeCloseTo(4.32, 2);
  });

  it("reproduces axe's measurements of the selected file row and a ticked scope", () => {
    // axe, in Chromium: the selected file row was #e4e6e9 in light and #262936
    // in dark; a ticked scope was #f3f3f4 in light and #262b3e in dark, where
    // the earlier #8B8FA8 measured 4.40:1.
    const light = grounds(SKIN.light);
    const dark = grounds(SKIN.dark);
    expect([light["selected file row"], dark["selected file row"]]).toEqual(["#e4e6e9", "#262936"]);
    expect([light["ticked API key scope"], dark["ticked API key scope"]]).toEqual(["#f3f3f4", "#262b3e"]);
    expect(contrastRatio(OLD_DARK_INK, dark["ticked API key scope"])).toBeCloseTo(4.4, 1);
  });

  for (const mode of ["light", "dark"] as const) {
    it(`clears 4.5:1 on every ground in ${mode}`, () => {
      const t = SKIN[mode];
      const ink = t["--text-muted"];
      for (const [where, ground] of Object.entries(grounds(t))) {
        const r = contrastRatio(ink, ground);
        expect(r, `${ink} on ${where} ${ground} (${mode}): ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("keeps the old light colour's hue and saturation, only darker", () => {
    const [h0, s0, l0] = hsl(OLD_LIGHT_INK);
    const [h1, s1, l1] = hsl(SKIN.light["--text-muted"]);
    expect(Math.abs(h1 - h0)).toBeLessThan(1);
    expect(Math.abs(s1 - s0)).toBeLessThan(0.015);
    expect(l1).toBeLessThan(l0);
  });

  it("keeps the old dark colour's hue and saturation, only lighter", () => {
    const [h0, s0, l0] = hsl(OLD_DARK_INK);
    const [h1, s1, l1] = hsl(SKIN.dark["--text-muted"]);
    expect(Math.abs(h1 - h0)).toBeLessThan(1);
    expect(Math.abs(s1 - s0)).toBeLessThan(0.015);
    expect(l1).toBeGreaterThan(l0);
  });
});

/**
 * Every skin (USMCPO-117 C). The default-skin checks above stay; these add the
 * other 5 skins, in all 5 theme modes, on the 3 page grounds, with the tokens
 * from the real cascade (cascade.testkit.ts). Atelier dark's grey was 4.29:1
 * on its own --overlay until it moved to #a9bab5.
 *
 * On a highlighted row the wash darkens (light) or lightens (dark) the ground,
 * so highlightRowStyle points --text-muted at the row grey,
 * `--text-muted-on-wash` in globals.css: --text mixed into --text-muted. Its
 * declaration is read and held to one exact sRGB form, then worked out from
 * each skin's resolved --text and --text-muted (the resolver returns the
 * declaration as written), and checked on each highlight's wash at the
 * percentage highlightRowStyle really paints.
 */
const PAGE = ["--bg", "--surface", "--overlay"] as const;
const WASH = highlightRowStyle("RED")?.backgroundColor?.toString().match(
  /^color-mix\(in oklab, var\(--highlight-red\) (\d+)%, transparent\)$/,
);
const ON_WASH = GLOBAL_RULES.filter((r) => r.path.length === 0 && "--text-muted-on-wash" in r.decls);

describe("muted text contrast in every skin and mode", () => {
  it("reads the wash from highlightRowStyle and the row grey's one declaration from globals.css", () => {
    expect(WASH?.[1]).toBe("12");
    expect(ON_WASH.map((r) => r.selector)).toEqual([":root"]);
    expect(ON_WASH[0].decls["--text-muted-on-wash"]).toMatch(MUTED_ON_WASH_FORM);
    // Positive control: every skin and mode sees that declaration.
    for (const p of SKIN_PRESETS) for (const mode of MODES) {
      expect(resolve(p.id, mode)["--text-muted-on-wash"], `${p.id}, ${mode.name}`).toBe(ON_WASH[0].decls["--text-muted-on-wash"]);
    }
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`--text-muted clears 4.5:1 on every page ground, and the row grey on every wash: ${p.label}, ${mode.name}`, () => {
        const t = resolve(p.id, mode);
        const grey = mutedOnWash(t);
        const fails: string[] = [];
        for (const g of PAGE) {
          const plain = ratio(t["--text-muted"], t[g]);
          if (plain < 4.5) fails.push(`--text-muted ${t["--text-muted"]} on ${g} ${t[g]}: ${plain.toFixed(2)}:1`);
          for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
            const ground = layer(t[WORK_ITEM_HIGHLIGHTS[key].cssVar], Number(WASH![1]) / 100, t[g]);
            const r = ratio(grey, ground);
            if (r < 4.5) fails.push(`row grey ${grey} on ${g} + ${key} wash ${ground}: ${r.toFixed(2)}:1`);
          }
        }
        expect(fails).toEqual([]);
      });
    }
  }
});
