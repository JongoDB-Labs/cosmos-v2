// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DANGER, SKIN_PRESETS, STATUS_TEXT } from "./skins";
import { MODES, OS_DARK, SKIN_RULES, globalsBlock, resolve } from "./cascade.testkit";

/**
 * The 8 `--status-*-text` inks are ONE set for every skin (USMCPO-110), written
 * into every skin block so the ink comes from the same block as the grounds,
 * with the same values in globals.css as the fallback. badge-contrast.test.ts
 * checks the contrast; this checks that every place says the same thing.
 */
const VARIANTS = Object.keys(STATUS_TEXT.light) as Array<keyof typeof STATUS_TEXT.light>;
const token = (v: string) => `--status-${v}-text`;

describe("status text tokens (USMCPO-110)", () => {
  it("the critical ink is the --danger pair, in both modes", () => {
    expect(STATUS_TEXT.light.critical).toBe(DANGER.light);
    expect(STATUS_TEXT.dark.critical).toBe(DANGER.dark);
  });

  it("every block allSkinsCss writes sets all 8, with its mode's values", () => {
    let blocks = 0;
    for (const p of SKIN_PRESETS) {
      const mine = SKIN_RULES.filter((r) => r.selector.startsWith(`:root.skin-${p.id}.skin-${p.id}`) && "--bg" in r.decls);
      expect(mine.length, `${p.id} blocks`).toBe(p.systemFollowsOs ? 3 : 2);
      for (const r of mine) {
        const mode = r.selector.endsWith(".dark") || r.path.join() === OS_DARK ? "dark" : "light";
        for (const v of VARIANTS) expect(r.decls[token(v)], `${r.selector} ${token(v)}`).toBe(STATUS_TEXT[mode][v]);
        blocks++;
      }
    }
    expect(blocks).toBe(17); // 6 base + 6 .dark + 5 OS-dark (Atelier has none)
  });

  it("globals.css's fallback values are the same set: light in :root, dark in both dark blocks", () => {
    const light = globalsBlock(":root", token("blocked"));
    const osDark = globalsBlock(":root:not(.light):where(:not(.skin-atelier))", token("blocked"), [OS_DARK]);
    const dark = globalsBlock(":root.dark", token("blocked"));
    for (const v of VARIANTS) {
      expect(light[token(v)], `:root ${v}`).toBe(STATUS_TEXT.light[v]);
      expect(osDark[token(v)], `OS dark ${v}`).toBe(STATUS_TEXT.dark[v]);
      expect(dark[token(v)], `.dark ${v}`).toBe(STATUS_TEXT.dark[v]);
    }
  });

  it("the page gets the set for its own colour scheme, in every skin and mode", () => {
    for (const p of SKIN_PRESETS) {
      for (const mode of MODES) {
        const t = resolve(p.id, mode);
        const scheme = t["color-scheme"] === "dark" ? "dark" : "light";
        for (const v of VARIANTS) expect(t[token(v)], `${p.id}, ${mode.name}, ${v}`).toBe(STATUS_TEXT[scheme][v]);
      }
    }
  });
});
