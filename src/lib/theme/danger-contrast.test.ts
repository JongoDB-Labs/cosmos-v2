// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DANGER, SKIN_PRESETS } from "./skins";
import { GLOBAL_RULES, MODES, OS_DARK, SKIN_RULES, over, ratio, resolve } from "./cascade.testkit";

/**
 * `--danger` (red text: over-100% people, overdue counts, staffing pills) must
 * clear WCAG AA, 4.5:1, on every ground, in every skin and mode (USMCPO-92),
 * and on the red tints red text sits on (USMCPO-110).
 *
 * It is set in every block `allSkinsCss()` writes, so the red always comes
 * from the same block as the grounds. The tokens come from the real cascade
 * (cascade.testkit.ts: globals.css plus the skin blocks) for each skin and each
 * of the 5 modes, so an OS-dark rule leaking onto Atelier's light page shows.
 */
const PAGE = ["--bg", "--surface", "--overlay"] as const;

/**
 * Red tints under red text: `bg-destructive/5…20` and `bg-[var(--status-critical)]/5…15`
 * (#EF4444), the destructive Button's hover /20 and dark /20, /30; Tailwind v4
 * `bg-red-500/10…20` (#fb2c36) and `bg-rose-500/15` (#ff2056). Light pages use
 * up to 20%, dark up to 30%.
 */
const RED_TINTS = ["--status-critical", "#fb2c36", "#ff2056"];
const MAX_TINT = { light: 20, dark: 30 } as const;
/** Solid red grounds that red text sits on: `bg-red-100` and `dark:bg-red-900` (time-tracker, meeting-detail, meetings-list). */
const SOLID = { light: "#ffe2e2", dark: "#82181a" } as const;

const schemeOf = (t: Record<string, string>) => (t["color-scheme"] === "dark" ? "dark" : "light");

describe("--danger contrast (USMCPO-92, USMCPO-110)", () => {
  it("every block allSkinsCss writes sets --danger", () => {
    for (const p of SKIN_PRESETS) {
      const mine = SKIN_RULES.filter((r) => r.selector.startsWith(`:root.skin-${p.id}.skin-${p.id}`) && "--bg" in r.decls);
      const base = mine.find((r) => r.path.length === 0 && !r.selector.includes(".dark"));
      const dark = mine.find((r) => r.path.length === 0 && r.selector.endsWith(".dark"));
      const osDark = mine.find((r) => r.path.join() === OS_DARK);
      expect(base?.decls["--danger"], `${p.id} light`).toBe(DANGER.light);
      expect(dark?.decls["--danger"], `${p.id} dark`).toBe(DANGER.dark);
      if (p.systemFollowsOs) expect(osDark?.decls["--danger"], `${p.id} OS dark`).toBe(DANGER.dark);
      else expect(osDark, `${p.id} has no OS-dark block`).toBeUndefined();
    }
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`${p.label}, ${mode.name}: --danger clears 4.5:1 on every ground and red tint`, () => {
        const t = resolve(p.id, mode);
        const danger = t["--danger"];
        const scheme = schemeOf(t);
        expect(danger, "--danger is the pair's value for this page").toBe(DANGER[scheme]);
        const fails: string[] = [];
        const check = (bg: string, what: string) => {
          const r = ratio(danger, bg);
          if (r < 4.5) fails.push(`${danger} on ${what} (${bg}): ${r.toFixed(2)}:1`);
        };
        for (const g of PAGE) {
          check(t[g], g);
          for (const tint of RED_TINTS) {
            const colour = tint.startsWith("--") ? t[tint] : tint;
            for (let pct = 1; pct <= MAX_TINT[scheme]; pct++) check(over(colour, pct / 100, t[g]), `${pct}% ${tint} over ${g}`);
          }
        }
        check(SOLID[scheme], scheme === "dark" ? "dark:bg-red-900" : "bg-red-100");
        expect(fails).toEqual([]);
      });
    }
  }

  it("the destructive Button's ink (--status-critical-text) is the same red in every skin and mode", () => {
    // button.tsx:19 puts --status-critical-text on red tints up to 30%, which
    // only --danger is tested on.
    for (const p of SKIN_PRESETS) {
      for (const mode of MODES) {
        const t = resolve(p.id, mode);
        expect(t["--status-critical-text"], `${p.id}, ${mode.name}`).toBe(t["--danger"]);
      }
    }
  });

  it("Atelier in System mode with a dark OS stays light, with the light red", () => {
    const t = resolve("atelier", { name: "System, OS dark", cls: null, osDark: true });
    expect(t["color-scheme"]).toBe("light");
    expect(t["--surface"].toLowerCase()).toBe("#edeae2");
    expect(t["--danger"]).toBe(DANGER.light);
  });

  it("--danger-fill (solid red under white text) clears 4.5:1 against white, solid and at its /90 hover, in every skin and mode", () => {
    // The chat delete button, the feedback attachment "×" and the mobile nav
    // badge (USMCPO-110). #EF4444 (`bg-destructive`) under white is 3.76:1.
    const fails: string[] = [];
    for (const p of SKIN_PRESETS) {
      for (const mode of MODES) {
        const t = resolve(p.id, mode);
        const fill = t["--danger-fill"];
        for (const g of PAGE) {
          for (const [what, bg] of [
            ["solid", fill],
            ["90% (hover)", over(fill, 0.9, t[g])],
          ] as const) {
            const r = ratio("#FFFFFF", bg);
            if (r < 4.5) fails.push(`${p.id}, ${mode.name}: white on ${what} --danger-fill over ${g} (${bg}): ${r.toFixed(2)}:1`);
          }
        }
      }
    }
    expect(fails).toEqual([]);
  });

  it("globals.css's fallback --danger is the same pair: light in :root, dark in both dark blocks", () => {
    const values = GLOBAL_RULES.filter((r) => "--danger" in r.decls).map((r) => r.decls["--danger"].toUpperCase());
    expect(values).toEqual([DANGER.light, DANGER.dark, DANGER.dark]);
  });
});
