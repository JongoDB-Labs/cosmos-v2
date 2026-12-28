// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./contrast";
import { SKIN_PRESETS } from "./skins";
import { MODES, over, resolve, type Mode } from "./cascade.testkit";
import { WORK_ITEM_HIGHLIGHTS, WORK_ITEM_HIGHLIGHT_ORDER, highlightRowStyle } from "@/lib/work-items/highlights";

/**
 * Every Badge variant's label must clear WCAG AA (4.5:1; the text is 12px) on
 * every ground a badge sits on, in every skin and all 5 theme modes
 * (USMCPO-110; this used to check the default skin only).
 *
 * A Badge (components/ui/badge.tsx) is its `--status-<variant>-text` ink on
 * `color-mix(in oklab, <tint> 12%, transparent)`. Mixed with `transparent`,
 * that is the tint itself at 12% opacity, which the browser composites over
 * whatever is behind the badge, per sRGB channel. The model reproduces axe
 * exactly: the old blocked ink #B45309 over `--surface` measured 4.37:1 on a
 * #f8eedf ground in Chromium, and an `it` below pins that.
 *
 * Grounds: the page grounds (bg, surface, overlay); each under the 12% wash a
 * highlighted row paints (highlights.ts, one per highlight colour); and each
 * under the skin's `--primary-tint` (row hover and selection). The label is
 * checked on its own tint over each ground, and on the ground itself (the
 * badge's padding edge and a badge whose tint has not painted yet).
 *
 * Tokens come from the real cascade (cascade.testkit.ts: globals.css plus the
 * skin blocks), so a gate that leaks dark ink onto a light page fails here.
 */
const ROOT = process.cwd();
const BADGE = readFileSync(join(ROOT, "src/components/ui/badge.tsx"), "utf8");

const TINT_PERCENT = Number(BADGE.match(/color-mix\(in oklab, \$\{tint\} (\d+)%, transparent\)/)?.[1]);

/** `{ variant: "var(--token…" }` entries of one `const NAME: Record<BadgeVariant, string> = { … }` map in badge.tsx. */
function badgeMap(name: string): Record<string, string> {
  const body = BADGE.match(new RegExp(`const ${name}: Record<BadgeVariant, string> = \\{([^}]*)\\}`))?.[1] ?? "";
  return Object.fromEntries([...body.matchAll(/(\w+): "var\((--[a-z-]+)/g)].map((m) => [m[1], m[2]]));
}
const INK = badgeMap("VARIANT_TEXT");
const TINT = badgeMap("VARIANT_TINT");
const VARIANTS = Object.keys(INK);

const WASH_PERCENT = Number(highlightRowStyle("GREEN")?.backgroundColor?.toString().match(/ (\d+)%/)?.[1]);
const PAGE = ["--bg", "--surface", "--overlay"] as const;

/** Every ground a badge can sit on for this skin and mode, by name. */
function grounds(t: Record<string, string>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const g of PAGE) {
    out.push([g, t[g]]);
    for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
      const wash = t[WORK_ITEM_HIGHLIGHTS[key].cssVar];
      out.push([`${g} + ${key} row wash`, over(wash, WASH_PERCENT / 100, t[g])]);
    }
    out.push([`${g} + hover`, over(t["--primary-tint"], 1, t[g])]);
  }
  return out;
}

/** The worst ratio of `ink` on its own `tint` at `pct`% (and on the bare ground) over every ground. */
function worst(t: Record<string, string>, ink: string, tint: string, pct: number) {
  let w = { ratio: Infinity, where: "" };
  for (const [name, ground] of grounds(t)) {
    for (const [label, bg] of [
      [`${name}`, ground],
      [`${pct}% tint on ${name}`, over(tint, pct / 100, ground)],
    ] as const) {
      const ratio = contrastRatio(ink, bg);
      if (ratio < w.ratio) w = { ratio, where: `${ink} on ${label} (${bg})` };
    }
  }
  return w;
}

const label = (skin: string, mode: Mode) => `${skin}, ${mode.name}`;

describe("Badge label contrast", () => {
  it("reads the real tint, wash and variants", () => {
    expect(TINT_PERCENT).toBe(12);
    expect(WASH_PERCENT).toBe(12);
    // Positive control: the variants badge.tsx renders are all found, in both maps.
    expect(VARIANTS.sort()).toEqual(["blocked", "critical", "discovery", "done", "neutral", "progress", "review", "strategic"]);
    expect(Object.keys(TINT).sort()).toEqual(VARIANTS.sort());
  });

  it("badge.tsx wires each variant to its own ink and tint", () => {
    // A miswired variant (progress ink on the review tint, say) would pass every
    // ratio below while showing the wrong colour pair.
    for (const v of VARIANTS) {
      expect(INK[v], `${v} ink`).toBe(`--status-${v}-text`);
      expect(TINT[v], `${v} tint`).toBe(v === "neutral" ? "--text-muted" : `--status-${v}`);
    }
  });

  it("the model reproduces axe's measurement of the old blocked ink", () => {
    const t = resolve("universe", MODES[0]);
    expect(over(t["--status-blocked"], 0.12, t["--surface"])).toBe("#f8eedf");
    const r = contrastRatio("#B45309", over(t["--status-blocked"], 0.12, t["--surface"]));
    expect(r).toBeCloseTo(4.37, 2);
    expect(r).toBeLessThan(4.5);
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      for (const v of VARIANTS) {
        it(`${v} clears 4.5:1 on every ground: ${label(p.label, mode)}`, () => {
          const t = resolve(p.id, mode);
          const w = worst(t, t[INK[v]], t[TINT[v]], TINT_PERCENT);
          expect(w.ratio, `${w.where}: ${w.ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});

/**
 * Status labels painted by hand with ONE colour for the label and its own
 * tint (a pill: `color: X; background: color-mix(X N%, transparent)`). The
 * tint is the label's own colour, so a `-text` token must clear 4.5:1 on a
 * tint of itself too. The percentages are read from each source; every listed
 * pattern must be found exactly as often as listed, so a refactor that moves a
 * tint cannot drop a site silently.
 */
const SELF_TINT_SOURCES = [
  { file: "src/components/pm-dashboard/staffing-tracker.tsx", re: /background: "color-mix\(in srgb, var\(--(?!text-muted)[a-z-]+(?:, ?#[0-9a-f]{6})?\) (\d+)%, transparent\)"/gi, count: 1 },
  { file: "src/components/pm-dashboard/pm-dashboard.tsx", re: /backgroundColor: `color-mix\(in srgb, \$\{color\} (\d+)%, transparent\)`/g, count: 2 },
  { file: "src/components/pm-dashboard/risk-tracker.tsx", re: /backgroundColor: `color-mix\(in srgb, \$\{color\} (\d+)%, transparent\)`/g, count: 1 },
  { file: "src/components/pm-dashboard/change-tracker.tsx", re: /backgroundColor: `color-mix\(in srgb, \$\{color\} (\d+)%, transparent\)`/g, count: 1 },
  { file: "src/components/boards/timeline/timeline-view.tsx", re: /color: accent, backgroundColor: `color-mix\(in srgb, \$\{accent\} (\d+)%, transparent\)`/g, count: 1 },
];
const SELF_TINT_PERCENTS = new Set<number>();
const selfTintFound: Record<string, number> = {};
for (const s of SELF_TINT_SOURCES) {
  const src = readFileSync(join(ROOT, s.file), "utf8");
  const hits = [...src.matchAll(s.re)];
  selfTintFound[s.file] = hits.length;
  for (const h of hits) SELF_TINT_PERCENTS.add(Number(h[1]));
}
const SELF_INKS = [...VARIANTS.map((v) => `--status-${v}-text`), "--danger"];

describe("A status label on a tint of its own colour", () => {
  it("finds every listed self-tint source, exactly as often as listed", () => {
    for (const s of SELF_TINT_SOURCES) expect(selfTintFound[s.file], s.file).toBe(s.count);
    // Positive control: today's two percentages are both read.
    expect([...SELF_TINT_PERCENTS].sort()).toEqual(expect.arrayContaining([12, 14]));
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`every -text token and --danger clears 4.5:1 on its own tint: ${label(p.label, mode)}`, () => {
        const t = resolve(p.id, mode);
        const fails: string[] = [];
        for (const ink of SELF_INKS) {
          for (const pct of SELF_TINT_PERCENTS) {
            for (const g of PAGE) {
              const bg = over(t[ink], pct / 100, t[g]);
              const r = contrastRatio(t[ink], bg);
              if (r < 4.5) fails.push(`${ink} ${t[ink]} on its ${pct}% tint over ${g}: ${r.toFixed(2)}:1`);
            }
          }
        }
        expect(fails).toEqual([]);
      });
    }
  }
});
