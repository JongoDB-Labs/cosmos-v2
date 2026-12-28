// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SKIN_PRESETS } from "./skins";
import { orgThemeCss } from "./server-styles";
import {
  GLOBAL_RULES,
  MODES,
  OS_DARK,
  SKIN_RULES,
  cmpSpec,
  gateOpen,
  parseRules,
  resolve,
  rootClasses,
  specificity,
  splitTop,
} from "./cascade.testkit";

/**
 * Every rule inside `@media (prefers-color-scheme: dark)` is an OS-dark gate:
 * in System mode (no `.light` / `.dark` on <html>) it fires whenever the OS is
 * dark. A skin without `systemFollowsOs` (Atelier) stays light in System mode,
 * so each gate must exclude it, or dark ink lands on its light page
 * (USMCPO-110: badges at 1.2-1.8:1, every `dark:` utility, `.pc-chip`).
 *
 * The exclusion must sit inside `:where()`, so the gate keeps today's
 * specificity: a gate that rose to (0,3,0) would tie the skin blocks and let
 * file order decide which wins.
 */
const SYSTEM_OS_DARK = MODES.find((m) => m.cls === null && m.osDark)!;
const STAY_LIGHT = SKIN_PRESETS.filter((p) => !p.systemFollowsOs);
const FOLLOW = SKIN_PRESETS.filter((p) => p.systemFollowsOs);

const GATES = GLOBAL_RULES.filter((r) => r.path.includes(OS_DARK));

/** The gates in globals.css, with the specificity each had before USMCPO-110 added the exclusion. */
const EXPECTED: Array<{ match: RegExp; spec: [number, number, number]; what: string }> = [
  { match: /^&:where\(/, spec: [0, 0, 0], what: "the `dark:` variant (the utility adds its own)" },
  { match: /^:root:not\(\.light\)\S*$/, spec: [0, 2, 0], what: "the dark token block" },
  { match: /^:where\(.*\) \.pc-chip$/, spec: [0, 1, 0], what: "the program-calendar chip ink" },
];
/** Exceptions: these gates do not need to exclude a skin, and why. */
const EXCEPTIONS: Array<{ match: RegExp; why: string }> = [
  { match: /^:root:not\(\.light\) body::(before|after)$/, why: "each skin's extras replace the page background layers with a doubled-class rule" },
];

describe("OS-dark gates exclude skins that stay light in System mode (USMCPO-110)", () => {
  it("finds every gate in globals.css, and each is a known gate or a listed exception", () => {
    // Positive control: a parse that finds nothing fails here.
    expect(GATES.map((g) => g.selector)).toHaveLength(5);
    for (const g of GATES) {
      const known = EXPECTED.some((e) => e.match.test(g.selector)) || EXCEPTIONS.some((e) => e.match.test(g.selector));
      expect(known, `unlisted OS-dark gate: ${g.selector}`).toBe(true);
    }
    expect(STAY_LIGHT.map((p) => p.id)).toEqual(["atelier"]);
  });

  for (const e of EXPECTED) {
    it(`${e.what}: excludes ${STAY_LIGHT.map((p) => p.label).join(", ")}, still fires for the others, at today's specificity`, () => {
      const gate = GATES.find((g) => e.match.test(g.selector));
      expect(gate, e.what).toBeDefined();
      for (const p of STAY_LIGHT) {
        expect(gateOpen(gate!.selector, rootClasses(p.id, SYSTEM_OS_DARK)), `${gate!.selector} reaches ${p.id}`).toBe(false);
      }
      for (const p of FOLLOW) {
        expect(gateOpen(gate!.selector, rootClasses(p.id, SYSTEM_OS_DARK)), `${gate!.selector} misses ${p.id}`).toBe(true);
      }
      // The highest-specificity item of the list (the variant's `:where` list counts as one).
      const spec = splitTop(gate!.selector, ",").map(specificity).reduce((a, b) => (cmpSpec(a, b) >= 0 ? a : b));
      expect(spec, gate!.selector).toEqual(e.spec);
    });
  }

  it("the page-background gates are overridden by every skin's extras", () => {
    for (const g of GATES.filter((x) => EXCEPTIONS.some((e) => e.match.test(x.selector)))) {
      const layer = g.selector.match(/::(before|after)$/)![1];
      for (const p of SKIN_PRESETS.filter((s) => s.extras)) {
        const own = SKIN_RULES.find((r) => r.selector === `:root.skin-${p.id}.skin-${p.id} body::${layer}`);
        expect(own, `${p.id} body::${layer}`).toBeDefined();
        expect(cmpSpec(specificity(own!.selector), specificity(g.selector)), `${p.id} beats ${g.selector}`).toBeGreaterThan(0);
      }
    }
  });

  it("allSkinsCss writes an OS-dark block only for skins that follow the OS", () => {
    const os = SKIN_RULES.filter((r) => r.path.includes(OS_DARK));
    expect(os.map((r) => r.selector).sort()).toEqual(
      FOLLOW.map((p) => `:root.skin-${p.id}.skin-${p.id}:not(.light):not(.dark)`).sort(),
    );
  });

  it("an org's OS-dark primary colour (orgThemeCss) loses to a light-staying skin's own block", () => {
    // Listed exception: orgThemeCss gates on `:root:not(.light)` too, but every
    // property it sets is set by the skin's base block at higher specificity.
    const css = orgThemeCss("#123456");
    const rules = parseRules(css).filter((r) => r.path.includes(OS_DARK));
    expect(rules, "orgThemeCss has an OS-dark rule").toHaveLength(1);
    for (const p of STAY_LIGHT) {
      const without = resolve(p.id, SYSTEM_OS_DARK);
      const withOrg = resolve(p.id, SYSTEM_OS_DARK, css);
      for (const k of Object.keys(rules[0].decls)) expect(withOrg[k], `${p.id} ${k}`).toBe(without[k]);
    }
  });
});
