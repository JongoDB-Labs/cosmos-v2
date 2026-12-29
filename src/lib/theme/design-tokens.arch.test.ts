// @vitest-environment node
//
// A component may only name a design token that something actually defines.
//
// `var(--x)` with no definition and no fallback is not an error anywhere in the
// stack. CSS drops the declaration, the element keeps whatever it inherited,
// tsc has nothing to say, and the component renders -- just without the thing
// the token was for. So the failures were all silent and all visual:
//
//   --accent          the SELECTED filter pill in Files, Inbox, Bills and the
//                     project pulse: no background, and `text-white` on the
//                     pearl canvas, about 1.04:1. The selected filter was the
//                     one you could not see.
//   --accent          the unread dot in Inbox -- so read and unread looked the
//                     same.
//   --surface-2       the briefing's hours bar: undefined track AND undefined
//   + --accent        fill, i.e. no bar.
//   --bg-elevated     every error page's card, and --status-danger its icon, so
//   + --status-danger the one screen whose whole job is to be legible when
//                     something has gone wrong had no card and no icon.
//   --surface-hover   the tour's callout and its feedback input.
//
// None of these was a colour choice gone wrong. The tokens had simply never
// existed: no skin defines them, globals.css does not, nothing does. They read
// like a second, parallel vocabulary someone expected to be there.
//
// A fallback is fine and is deliberately allowed -- `var(--x, #fff)` says what
// happens when the token is absent. This rule is only about the bare form.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { code, declared, isKnownToken, rel, sources, SET_BY_ROW_STYLE } from "./source-scan.testkit";
import { highlightRowStyle } from "@/lib/work-items/highlights";

const BARE_USE = /var\((--[a-z0-9-]+)\)/g;

describe("design tokens", () => {
  it("has a non-trivial vocabulary to check against", () => {
    // Guard the guard: if the declaration scan ever breaks, `declared` goes
    // empty, everything looks undefined, and someone "fixes" it by deleting
    // the rule. A floor makes that failure loud and obviously wrong.
    expect(declared.size).toBeGreaterThan(30);
    expect(declared.has("--primary")).toBe(true);
    expect(declared.has("--surface")).toBe(true);
  });

  it("are all defined somewhere, or carry a fallback", () => {
    const offenders: string[] = [];
    for (const f of sources) {
      const text = code(readFileSync(f, "utf8"));
      for (const [, token] of text.matchAll(BARE_USE)) {
        if (isKnownToken(token, text)) continue;
        offenders.push(`${rel(f)} → var(${token})`);
      }
    }
    expect([...new Set(offenders)].sort()).toEqual([]);
  });

  it("counts a row-style token as known only while highlightRowStyle sets it", () => {
    // SET_BY_ROW_STYLE lets cells read --row-* tokens that no stylesheet
    // declares. That is only true while a highlighted row really sets them.
    const style = highlightRowStyle("RED") as Record<string, unknown>;
    for (const token of SET_BY_ROW_STYLE) expect(style[token], token).toEqual(expect.any(String));
  });
});
