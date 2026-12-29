// @vitest-environment node
//
// USMCPO-114: the tone module's output, and what each status means (its tone).
import { describe, expect, it } from "vitest";
import { PILL_TINT_PERCENT, TONES_FOR_TEST, pillStyle, toneBar, toneInk, type Tone } from "./status-tone";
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

const TONES = Object.keys(TONES_FOR_TEST) as Tone[];

describe("status-tone.ts (USMCPO-114)", () => {
  it("has the seven tones", () => {
    expect(TONES.sort()).toEqual(["amber", "blue", "green", "neutral", "orange", "purple", "red"]);
  });

  for (const t of TONES) {
    it(`pillStyle("${t}") is its ink on a ${PILL_TINT_PERCENT}% tint of its fill; toneInk / toneBar are the ink / fill`, () => {
      const { ink, fill } = TONES_FOR_TEST[t];
      expect(pillStyle(t)).toEqual({
        color: ink,
        backgroundColor: "color-mix(in srgb, " + fill + " " + PILL_TINT_PERCENT + "%, transparent)",
      });
      expect(toneInk(t)).toBe(ink);
      expect(toneBar(t)).toBe(fill);
      // A label never takes its own fill (the bug this fixes).
      expect(ink).not.toBe(fill);
    });
  }

  it("the tint is 14%", () => {
    expect(PILL_TINT_PERCENT).toBe(14);
  });
});

/**
 * The meaning table: each status → its tone. Most reds here were written as
 * `--status-blocked` with a red fallback (`#dc2626`) that never showed, so they
 * read amber. High was plain orange (#ea580c); it is now a red label on an
 * orange tint. The rows USMCPO-110's binding table held (amber) moved here.
 */
const MEANING: Record<string, [Record<string, { tone: Tone } | Tone>, Record<string, Tone>]> = {
  MILESTONE_META: [MILESTONE_META, { COMPLETED: "green", IN_PROGRESS: "blue", UPCOMING: "neutral", MISSED: "red" }],
  GOAL_META: [GOAL_META, { ACHIEVED: "green", ON_TRACK: "green", AT_RISK: "amber", OFF_TRACK: "red", PLANNED: "neutral" }],
  RISK_META: [RISK_META, { CRITICAL: "red", HIGH: "orange", MEDIUM: "amber", LOW: "neutral" }],
  DELIVERABLE_META: [
    DELIVERABLE_META,
    {
      NOT_STARTED: "neutral",
      IN_PROGRESS: "blue",
      SUBMITTED: "blue",
      IN_GOVT_REVIEW: "amber",
      ACCEPTED: "green",
      REJECTED: "red",
      DRAFT_IN_PROGRESS: "blue",
      INTERNAL_REVIEW: "blue",
      ACCEPTED_WITH_COMMENTS: "green",
      REVISION_REQUIRED: "amber",
      OVERDUE: "red",
    },
  ],
  BLOCKER_META: [
    BLOCKER_META,
    { INTERNAL: "blue", EXTERNAL_GOVERNMENT: "amber", EXTERNAL_VENDOR: "purple", EXTERNAL_PROCUREMENT: "purple", EXTERNAL_THIRD_PARTY: "purple" },
  ],
  CHANGE_META: [
    CHANGE_META,
    { SUBMITTED: "blue", UNDER_REVIEW: "amber", APPROVED: "green", REJECTED: "red", IMPLEMENTED: "green", WITHDRAWN: "neutral" },
  ],
  DECISION_SOURCE_TONE: [DECISION_SOURCE_TONE, { Blocker: "red", Change: "blue", Risk: "amber", Deliverable: "purple" }],
  "risk-tracker LEVEL_META": [LEVEL_META, { CRITICAL: "red", HIGH: "orange", MEDIUM: "amber", LOW: "neutral" }],
  "change-tracker STATUS_TONE": [
    STATUS_TONE,
    { SUBMITTED: "neutral", UNDER_REVIEW: "amber", APPROVED: "green", REJECTED: "red", IMPLEMENTED: "blue", WITHDRAWN: "neutral" },
  ],
};

describe("what each status means (USMCPO-114)", () => {
  for (const [name, [map, want]] of Object.entries(MEANING)) {
    it(`${name}: every key has its tone`, () => {
      const got = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, typeof v === "string" ? v : v.tone]));
      expect(got).toEqual(want);
    });
  }

  it("key counts per map: 49", () => {
    const counts = Object.fromEntries(Object.entries(MEANING).map(([k, [m]]) => [k, Object.keys(m).length]));
    expect(counts).toEqual({
      MILESTONE_META: 4,
      GOAL_META: 5,
      RISK_META: 4,
      DELIVERABLE_META: 11,
      BLOCKER_META: 5,
      CHANGE_META: 6,
      DECISION_SOURCE_TONE: 4,
      "risk-tracker LEVEL_META": 4,
      "change-tracker STATUS_TONE": 6,
    });
  });
});
