// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIN_PRESETS } from "./skins";
import { MODES, mutedOnWash, over, ratio, resolve, rowTokens, type Mode } from "./cascade.testkit";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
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
/**
 * The colours come from rendering the real Badge, not from reading its source.
 * framer-motion is replaced by a stand-in that records each motion span's start
 * (`initial`) and settled (`animate`) styles, so both states are checked.
 */
type Styles = Record<string, string>;
const motionSpans = vi.hoisted(() => [] as Array<{ initial: Styles; animate: Styles }>);
vi.mock("framer-motion", async () => {
  const { createElement } = await import("react");
  const span = ({ initial, animate, children }: { initial: Styles; animate: Styles; children?: ReactNode }) => {
    motionSpans.push({ initial, animate });
    return createElement("span", null, children);
  };
  return { motion: { span } };
});

const VARIANTS: BadgeVariant[] = ["blocked", "critical", "discovery", "done", "neutral", "progress", "review", "strategic"];

/** The ink token, tint token and tint percent one Badge state paints. */
function readState(st: Styles) {
  const tint = st.backgroundColor?.match(/^color-mix\(in oklab, var\((--[a-z-]+)\) (\d+)%, transparent\)$/);
  return { ink: st.color?.match(/^var\((--[a-z-]+)/)?.[1], tint: tint?.[1], pct: Number(tint?.[2]) };
}

const RENDERED = Object.fromEntries(
  VARIANTS.map((v) => {
    motionSpans.length = 0;
    renderToStaticMarkup(Badge({ variant: v, showDot: false, children: "x" })); // Badge has no hooks
    const [label] = motionSpans;
    return [v, { initial: readState(label.initial), animate: readState(label.animate) }];
  }),
) as Record<BadgeVariant, { initial: ReturnType<typeof readState>; animate: ReturnType<typeof readState> }>;

const INK = Object.fromEntries(VARIANTS.map((v) => [v, RENDERED[v].animate.ink ?? ""])) as Record<BadgeVariant, string>;
const TINT = Object.fromEntries(VARIANTS.map((v) => [v, RENDERED[v].animate.tint ?? ""])) as Record<BadgeVariant, string>;
const TINT_PERCENT = RENDERED.progress.animate.pct;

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

/**
 * The worst ratio of a Badge variant's label over every ground. On a
 * highlighted row the ink and tint come from the row's tokens
 * (`highlightRowStyle`, USMCPO-117 C): the neutral badge tints with
 * `var(--text-muted)`, which the row points at the row grey, so its tint there
 * is the row grey, not the root grey.
 */
function badgeWorst(t: Record<string, string>, v: BadgeVariant) {
  let w = { ratio: Infinity, where: "" };
  for (const g of PAGE) {
    const rows: Array<[string, string, Record<string, string>]> = [
      [g, t[g], t],
      [`${g} + hover`, over(t["--primary-tint"], 1, t[g]), t],
    ];
    for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
      const wash = t[WORK_ITEM_HIGHLIGHTS[key].cssVar];
      rows.push([`${g} + ${key} row wash`, over(wash, WASH_PERCENT / 100, t[g]), rowTokens(t, highlightRowStyle(key))]);
    }
    for (const [name, ground, row] of rows) {
      const ink = row[INK[v]];
      for (const [label, bg] of [
        [name, ground],
        [`${TINT_PERCENT}% tint on ${name}`, over(row[TINT[v]], TINT_PERCENT / 100, ground)],
      ] as const) {
        const r = ratio(ink, bg);
        if (r < w.ratio) w = { ratio: r, where: `${ink} on ${label} (${bg})` };
      }
    }
  }
  return w;
}

/** The worst ratio of `ink` on its own `tint` at `pct`% (and on the bare ground) over every ground. */
function worst(t: Record<string, string>, ink: string, tint: string, pct: number) {
  let w = { ratio: Infinity, where: "" };
  for (const [name, ground] of grounds(t)) {
    for (const [label, bg] of [
      [`${name}`, ground],
      [`${pct}% tint on ${name}`, over(tint, pct / 100, ground)],
    ] as const) {
      const r = ratio(ink, bg);
      if (r < w.ratio) w = { ratio: r, where: `${ink} on ${label} (${bg})` };
    }
  }
  return w;
}

const label = (skin: string, mode: Mode) => `${skin}, ${mode.name}`;

describe("Badge label contrast", () => {
  it("reads the real tint, wash and variants", () => {
    expect(TINT_PERCENT).toBe(12);
    expect(WASH_PERCENT).toBe(12);
    // The start and settled states paint the same ink, tint and percent, so the
    // ratios below hold for the badge on screen, not only for its first frame.
    for (const v of VARIANTS) {
      expect(RENDERED[v].animate, `${v} settled`).toEqual(RENDERED[v].initial);
      expect(RENDERED[v].animate.pct, `${v} tint %`).toBe(TINT_PERCENT);
    }
  });

  it("badge.tsx wires each variant to its own ink and tint", () => {
    // A miswired variant (progress ink on the review tint, say) would pass every
    // ratio below while showing the wrong colour pair.
    for (const v of VARIANTS) {
      expect(INK[v], `${v} ink`).toBe(`--status-${v}-text`);
      expect(TINT[v], `${v} tint`).toBe(v === "neutral" ? "--text-muted" : `--status-${v}`);
    }
  });

  it("on a highlighted row the neutral badge tints with the row grey, not the root grey (USMCPO-117 C)", () => {
    // Both pass 4.5:1 (worst 5.07 with the row grey, 5.23 with the root grey),
    // so the ratios alone cannot tell them apart: this pins the tint itself.
    for (const p of SKIN_PRESETS) {
      for (const mode of MODES) {
        const t = resolve(p.id, mode);
        for (const key of WORK_ITEM_HIGHLIGHT_ORDER) {
          const tint = rowTokens(t, highlightRowStyle(key))[TINT.neutral];
          const at = `${p.id}, ${mode.name}, ${key}`;
          expect(tint, at).toBe(mutedOnWash(t));
          expect(tint.toLowerCase(), at).not.toBe(t[TINT.neutral].toLowerCase());
        }
        // CONTROL: off the row, the tint is the root grey.
        expect(rowTokens(t, undefined)[TINT.neutral]).toBe(t["--text-muted"]);
      }
    }
  });

  it("the model reproduces axe's measurement of the old blocked ink", () => {
    const t = resolve("universe", MODES[0]);
    expect(over(t["--status-blocked"], 0.12, t["--surface"])).toBe("#f8eedf");
    const r = ratio("#B45309", over(t["--status-blocked"], 0.12, t["--surface"]));
    expect(r).toBeCloseTo(4.37, 2);
    expect(r).toBeLessThan(4.5);
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      for (const v of VARIANTS) {
        it(`${v} clears 4.5:1 on every ground: ${label(p.label, mode)}`, () => {
          const t = resolve(p.id, mode);
          const w = badgeWorst(t, v);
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
  // A lens with no `tint` is tinted with its own label colour.
  { file: "src/components/boards/timeline/timeline-view.tsx", re: /color: accent, backgroundColor: `color-mix\(in srgb, \$\{tint \?\? accent\} (\d+)%, transparent\)`/g, count: 1 },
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
    // Positive control: the percentage is read. The PM dashboard's 14% pills
    // left this list in USMCPO-114: their label and tint are two colours now
    // (status-tone.ts), scored by status-tone.contrast.test.ts.
    expect([...SELF_TINT_PERCENTS].sort()).toEqual([12]);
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
              const r = ratio(t[ink], bg);
              if (r < 4.5) fails.push(`${ink} ${t[ink]} on its ${pct}% tint over ${g}: ${r.toFixed(2)}:1`);
            }
          }
        }
        expect(fails).toEqual([]);
      });
    }
  }
});

/**
 * Hand-built neutral chips (USMCPO-110): the neutral Badge ink,
 * `--status-neutral-text`, on a `--text-muted` tint at a percentage other than
 * the Badge's 12%. The percentages are read from the sources, and each pattern
 * must be found once, so moving a tint cannot drop a site silently:
 *   - the staffing tracker's "Pending" pill, 10%;
 *   - the RAID board's column count chip, 14% of the column colour, which is
 *     `--text-muted` for the Unclassified column.
 */
const NEUTRAL_TINT_SOURCES = [
  { file: "src/components/pm-dashboard/staffing-tracker.tsx", re: /background: "color-mix\(in srgb, var\(--text-muted\) (\d+)%, transparent\)"/g },
  { file: "src/components/boards/raid/raid-view.tsx", re: /backgroundColor: `color-mix\(in oklab, \$\{color\} (\d+)%, transparent\)`/g },
];
const neutralTints = NEUTRAL_TINT_SOURCES.map((s) => {
  const hits = [...readFileSync(join(ROOT, s.file), "utf8").matchAll(s.re)];
  return { file: s.file, found: hits.length, pct: Number(hits[0]?.[1]) };
});

describe("The neutral ink on a --text-muted tint (hand-built chips)", () => {
  it("finds each tint once, and reads today's 10% and 14%", () => {
    expect(neutralTints.map((n) => [n.file, n.found, n.pct])).toEqual([
      [NEUTRAL_TINT_SOURCES[0].file, 1, 10],
      [NEUTRAL_TINT_SOURCES[1].file, 1, 14],
    ]);
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`--status-neutral-text clears 4.5:1 on each tint over every ground: ${label(p.label, mode)}`, () => {
        const t = resolve(p.id, mode);
        const fails: string[] = [];
        for (const n of neutralTints) {
          const w = worst(t, t["--status-neutral-text"], t["--text-muted"], n.pct);
          if (w.ratio < 4.5) fails.push(`${n.file} (${n.pct}%): ${w.where}: ${w.ratio.toFixed(2)}:1`);
        }
        expect(fails).toEqual([]);
      });
    }
  }
});
