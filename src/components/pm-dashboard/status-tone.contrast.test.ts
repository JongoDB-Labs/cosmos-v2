// @vitest-environment node
//
// USMCPO-114: every status pill's label must clear WCAG AA (4.5:1; the text is
// 10-12px) on its own tint and on the bare ground, in every skin and all 5
// theme modes.
//
// A pill is a label colour (`color`) on a tint (`backgroundColor:
// color-mix(in srgb, <fill> N%, transparent)`), which the browser composites
// over whatever is behind it. Grounds: the page grounds (bg, surface,
// overlay), each also under the skin's `--primary-tint` (row hover and
// selection). Tokens come from the real cascade (cascade.testkit.ts:
// globals.css plus the skin blocks).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIN_PRESETS } from "@/lib/theme/skins";
import { MODES, over, ratio, resolve } from "@/lib/theme/cascade.testkit";
import {
  BLOCKER_META,
  CHANGE_META,
  DECISION_SOURCE_COLOR,
  DELIVERABLE_META,
  GOAL_META,
  MILESTONE_META,
  RISK_META,
} from "./pm-dashboard";
import { LEVEL_META } from "./risk-tracker";
import { STATUS_COLOR } from "./change-tracker";
import { RAID_CATEGORIES } from "@/components/boards/raid/raid-view";
import { DEPENDENCIES_LENS } from "@/components/boards/timeline/timeline-view";

const ROOT = process.cwd();
const src = (f: string) => readFileSync(join(ROOT, f), "utf8");

/** One pill: the label colour and the colour its tint is mixed from. */
type Pair = { ink: string; fill: string };

// ── Adapters: one per map shape ──────────────────────────────────────────────
// Today the label and the tint are one colour (`{ label, color }`, or a plain
// string map), so the pair is (color, color).

type Legacy = { label: string; color: string };
const fromMeta = (m: Record<string, Legacy>): Record<string, Pair> =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ink: v.color, fill: v.color }]));
const fromColours = (m: Record<string, string>): Record<string, Pair> =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ink: v, fill: v }]));

/** Tint percent, read from each pill's source; every pattern must be found exactly as often as listed. */
const TINT_SOURCES = [
  { file: "src/components/pm-dashboard/pm-dashboard.tsx", count: 2 },
  { file: "src/components/pm-dashboard/risk-tracker.tsx", count: 1 },
  { file: "src/components/pm-dashboard/change-tracker.tsx", count: 1 },
];
const tintHits = TINT_SOURCES.map((s) => [...src(s.file).matchAll(/color-mix\(in srgb, \$\{color\} (\d+)%/g)].map((m) => Number(m[1])));
const PILL_PCT = tintHits.flat()[0];

const MAPS: Record<string, { pairs: Record<string, Pair>; pct: number }> = {
  MILESTONE_META: { pairs: fromMeta(MILESTONE_META), pct: PILL_PCT },
  GOAL_META: { pairs: fromMeta(GOAL_META), pct: PILL_PCT },
  RISK_META: { pairs: fromMeta(RISK_META), pct: PILL_PCT },
  DELIVERABLE_META: { pairs: fromMeta(DELIVERABLE_META), pct: PILL_PCT },
  BLOCKER_META: { pairs: fromMeta(BLOCKER_META), pct: PILL_PCT },
  CHANGE_META: { pairs: fromMeta(CHANGE_META), pct: PILL_PCT },
  DECISION_SOURCE: { pairs: fromColours(DECISION_SOURCE_COLOR), pct: PILL_PCT },
  "risk-tracker LEVEL_META": { pairs: fromMeta(LEVEL_META), pct: PILL_PCT },
  "change-tracker STATUS": { pairs: fromColours(STATUS_COLOR), pct: PILL_PCT },
};

// ── The same label/tint split elsewhere (Q4): RAID count chips, the timeline's Dependencies lens ──

const RAID_PCT = Number(src("src/components/boards/raid/raid-view.tsx").match(/color-mix\(in oklab, \$\{color\} (\d+)%/)?.[1]);
const LENS_PCT = Number(src("src/components/boards/timeline/timeline-view.tsx").match(/color-mix\(in srgb, \$\{(?:tint \?\? )?accent\} (\d+)%/)?.[1]);
const CHIPS: Record<string, { pair: Pair; pct: number }> = {
  ...Object.fromEntries(
    RAID_CATEGORIES.map((c) => [`RAID ${c.columnLabel}`, { pair: { ink: c.ink ?? c.color, fill: c.color }, pct: RAID_PCT }]),
  ),
  "timeline Dependencies lens": {
    pair: { ink: DEPENDENCIES_LENS.ink, fill: "tint" in DEPENDENCIES_LENS ? DEPENDENCIES_LENS.tint : DEPENDENCIES_LENS.ink },
    pct: LENS_PCT,
  },
};

// ── Colour resolution ────────────────────────────────────────────────────────

/** `var(--x)`, `var(--x, fallback)` (a defined token wins, as in the browser) or a literal colour. */
function colourOf(v: string, t: Record<string, string>, depth = 0): string {
  if (depth > 5) throw new Error(`var() nested too deep: ${v}`);
  const m = v.trim().match(/^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([\s\S]+))?\)$/i);
  if (!m) return v.trim();
  const own = t[m[1]];
  if (own !== undefined) return colourOf(own, t, depth + 1);
  if (m[2] === undefined) throw new Error(`${m[1]} is not defined and has no fallback`);
  return colourOf(m[2], t, depth + 1);
}

const PAGE = ["--bg", "--surface", "--overlay"] as const;

/** Every ground a pill sits on for this skin and mode, by name. */
function grounds(t: Record<string, string>): Array<[string, string]> {
  return PAGE.flatMap((g) => [
    [g, t[g]],
    [`${g} + hover`, over(t["--primary-tint"], 1, t[g])],
  ] as Array<[string, string]>);
}

/** Failures of one pill in one skin and mode: ink on its tint, and ink on the bare ground. */
function fails(name: string, pair: Pair, pct: number, t: Record<string, string>): string[] {
  const ink = colourOf(pair.ink, t);
  const fill = colourOf(pair.fill, t);
  const out: string[] = [];
  for (const [g, ground] of grounds(t)) {
    for (const [what, bg] of [
      [g, ground],
      [`${pct}% ${pair.fill} over ${g}`, over(fill, pct / 100, ground)],
    ] as const) {
      const r = ratio(ink, bg);
      if (r < 4.5) out.push(`${name}: ${pair.ink} (${ink}) on ${what} (${bg}): ${r.toFixed(2)}:1`);
    }
  }
  return out;
}

describe("status pill label contrast (USMCPO-114)", () => {
  it("reads one tint percent from every pill source, exactly as often as listed", () => {
    expect(tintHits.map((h) => h.length)).toEqual(TINT_SOURCES.map((s) => s.count));
    expect(new Set(tintHits.flat())).toEqual(new Set([14]));
    expect(RAID_PCT).toBe(14);
    expect(LENS_PCT).toBe(12);
  });

  it("scores every entry of every map: 49 (an entry it cannot score fails, it is never skipped)", () => {
    const counts = Object.fromEntries(Object.entries(MAPS).map(([k, m]) => [k, Object.keys(m.pairs).length]));
    expect(counts).toEqual({
      MILESTONE_META: 4,
      GOAL_META: 5,
      RISK_META: 4,
      DELIVERABLE_META: 11,
      BLOCKER_META: 5,
      CHANGE_META: 6,
      DECISION_SOURCE: 4,
      "risk-tracker LEVEL_META": 4,
      "change-tracker STATUS": 6,
    });
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(49);
    expect(Object.keys(CHIPS).length).toBe(5);
    const t = resolve("universe", MODES[0]);
    for (const [k, m] of Object.entries(MAPS)) {
      for (const [key, p] of Object.entries(m.pairs)) {
        expect(() => [colourOf(p.ink, t), colourOf(p.fill, t)].map((c) => ratio(c, "#ffffff")), `${k}.${key}`).not.toThrow();
      }
    }
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`every pill label clears 4.5:1 on its tint and its ground: ${p.label}, ${mode.name}`, () => {
        const t = resolve(p.id, mode);
        const bad: string[] = [];
        for (const [map, m] of Object.entries(MAPS)) {
          for (const [key, pair] of Object.entries(m.pairs)) bad.push(...fails(`${map}.${key}`, pair, m.pct, t));
        }
        for (const [name, c] of Object.entries(CHIPS)) bad.push(...fails(name, c.pair, c.pct, t));
        expect(bad).toEqual([]);
      });
    }
  }
});
