// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./contrast";
import { SKIN_PRESETS } from "./skins";
import { MODES, over, resolve } from "./cascade.testkit";

/**
 * The batch timeline's warning bars and diamonds (plan-items/batch-timeline.tsx)
 * are empty buttons: their fill is the only thing that shows where they are and
 * how long they run. So the fill must clear WCAG 1.4.11, 3:1, against every
 * ground behind it, in every skin and mode (USMCPO-110).
 *
 * Grounds: the page (`--bg`; the timeline box has no fill), a PI band
 * (`bg-muted/40`, `--surface` at 40%) and an IP band (`bg-primary/5`).
 */
const TIMELINE = readFileSync(join(process.cwd(), "src/components/plan-items/batch-timeline.tsx"), "utf8");
const TOKEN = "--status-review-bar";

describe("batch-timeline warning bar fill (USMCPO-110)", () => {
  it("both warning shapes (bar and diamond) use the bar token", () => {
    const uses = TIMELINE.match(/warn \? "bg-\[var\((--[a-z-]+)\)\]" : "bg-primary"/g) ?? [];
    expect(uses).toHaveLength(2);
    for (const u of uses) expect(u).toContain(`var(${TOKEN})`);
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`clears 3:1 on every ground: ${p.label}, ${mode.name}`, () => {
        const t = resolve(p.id, mode);
        const fill = t[TOKEN];
        expect(fill, TOKEN).toBeTruthy();
        const grounds = {
          page: t["--bg"],
          "PI band": over(t["--surface"], 0.4, t["--bg"]),
          "IP band": over(t["--primary"], 0.05, t["--bg"]),
        };
        for (const [name, g] of Object.entries(grounds)) {
          const r = contrastRatio(fill, g);
          expect(r, `${fill} on ${name} (${g}): ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }
});
