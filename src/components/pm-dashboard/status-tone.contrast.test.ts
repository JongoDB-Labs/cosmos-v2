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
  DECISION_SOURCE_TONE,
  DELIVERABLE_META,
  GOAL_META,
  MILESTONE_META,
  RISK_META,
} from "./pm-dashboard";
import { LEVEL_META } from "./risk-tracker";
import { STATUS_TONE } from "./change-tracker";
import { PILL_TINT_PERCENT, TONES_FOR_TEST, type Tone } from "./status-tone";
import { RAID_CATEGORIES } from "@/components/boards/raid/raid-view";
import { DEPENDENCIES_LENS } from "@/components/boards/timeline/timeline-view";

const ROOT = process.cwd();
const src = (f: string) => readFileSync(join(ROOT, f), "utf8");

/** One pill: the label colour and the colour its tint is mixed from. */
type Pair = { ink: string; fill: string };

// ── Adapters: one per map shape ──────────────────────────────────────────────
// A map entry names a tone; the pair is that tone's ink (label) and fill (tint).

const pairOf = (tone: Tone): Pair => {
  const t = TONES_FOR_TEST[tone];
  if (!t) throw new Error(`unknown tone: ${tone}`);
  return { ink: t.ink, fill: t.fill };
};
const fromMeta = (m: Record<string, { label: string; tone: Tone }>): Record<string, Pair> =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, pairOf(v.tone)]));
const fromTones = (m: Record<string, Tone>): Record<string, Pair> =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, pairOf(v)]));

const PILL_PCT = PILL_TINT_PERCENT;

const MAPS: Record<string, { pairs: Record<string, Pair>; pct: number }> = {
  MILESTONE_META: { pairs: fromMeta(MILESTONE_META), pct: PILL_PCT },
  GOAL_META: { pairs: fromMeta(GOAL_META), pct: PILL_PCT },
  RISK_META: { pairs: fromMeta(RISK_META), pct: PILL_PCT },
  DELIVERABLE_META: { pairs: fromMeta(DELIVERABLE_META), pct: PILL_PCT },
  BLOCKER_META: { pairs: fromMeta(BLOCKER_META), pct: PILL_PCT },
  CHANGE_META: { pairs: fromMeta(CHANGE_META), pct: PILL_PCT },
  DECISION_SOURCE: { pairs: fromTones(DECISION_SOURCE_TONE), pct: PILL_PCT },
  "risk-tracker LEVEL_META": { pairs: fromMeta(LEVEL_META), pct: PILL_PCT },
  "change-tracker STATUS": { pairs: fromTones(STATUS_TONE), pct: PILL_PCT },
};

// ── The same label/tint split elsewhere: RAID count chips, the timeline's Dependencies lens ──

const RAID_PCT = Number(src("src/components/boards/raid/raid-view.tsx").match(/color-mix\(in oklab, \$\{color\} (\d+)%/)?.[1]);
const LENS_PCT = Number(src("src/components/boards/timeline/timeline-view.tsx").match(/color-mix\(in srgb, \$\{(?:tint \?\? )?accent\} (\d+)%/)?.[1]);
const CHIPS: Record<string, { pair: Pair; pct: number }> = {
  ...Object.fromEntries(
    RAID_CATEGORIES.map((c) => [`RAID ${c.columnLabel}`, { pair: { ink: c.ink, fill: c.color }, pct: RAID_PCT }]),
  ),
  "timeline Dependencies lens": {
    pair: { ink: DEPENDENCIES_LENS.ink, fill: DEPENDENCIES_LENS.tint },
    pct: LENS_PCT,
  },
};

// ── The schedule register: the Variance "On track" pill and the on-time Actual End date ──
// Read from the source (neither is exported). A missing match fails the
// "reads" test below, and the pill then has no row to pass on.
const SCHEDULE = src("src/components/pm-dashboard/schedule-tracker.tsx");
const ON_TRACK_TONE = SCHEDULE.match(/style=\{pillStyle\("(\w+)"\)\}[^>]*>\s*On track\s*</)?.[1] as Tone | undefined;
const ACTUAL_END_INK = SCHEDULE.match(/health === "green" \? "text-\[(var\(--[a-z0-9-]+\))\]"/)?.[1];
if (ON_TRACK_TONE && ON_TRACK_TONE in TONES_FOR_TEST) {
  CHIPS["schedule Variance On track"] = { pair: pairOf(ON_TRACK_TONE), pct: PILL_PCT };
}
/** Plain labels (no tint): the ink on each bare ground. */
const PLAIN: Record<string, string> = ACTUAL_END_INK ? { "schedule Actual End (on time)": ACTUAL_END_INK } : {};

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

/** Failures of one plain label (no tint) in one skin and mode: ink on each bare ground. */
function failsPlain(name: string, inkToken: string, t: Record<string, string>): string[] {
  const ink = colourOf(inkToken, t);
  return grounds(t)
    .map(([g, ground]) => [g, ground, ratio(ink, ground)] as const)
    .filter(([, , r]) => r < 4.5)
    .map(([g, ground, r]) => `${name}: ${inkToken} (${ink}) on ${g} (${ground}): ${r.toFixed(2)}:1`);
}

describe("status pill label contrast (USMCPO-114)", () => {
  it("reads the tint percents: the pills' constant, the RAID chip and the lens", () => {
    expect(PILL_PCT).toBe(14);
    expect(RAID_PCT).toBe(14);
    expect(LENS_PCT).toBe(12);
  });

  it("reads the schedule register's sites: the On track pill is a green pillStyle, the on-time Actual End a text token", () => {
    expect(ON_TRACK_TONE).toBe("green");
    expect(ACTUAL_END_INK).toBe("var(--status-done-text)");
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
    expect(Object.keys(CHIPS).length).toBe(6);
    expect(Object.keys(PLAIN).length).toBe(1);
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
        for (const [name, ink] of Object.entries(PLAIN)) bad.push(...failsPlain(name, ink, t));
        expect(bad).toEqual([]);
      });
    }
  }
});
