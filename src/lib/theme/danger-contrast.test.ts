// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./contrast";
import { DANGER, SKIN_PRESETS, allSkinsCss } from "./skins";

/**
 * `--danger` (red text: over-100% people, overdue counts, staffing pills) must
 * clear WCAG AA, 4.5:1, on every ground, in every skin and mode (USMCPO-92).
 *
 * It is set in every block `allSkinsCss()` writes, so the red always comes
 * from the same block as the grounds. This test reads that CSS and works out,
 * for each skin and each of 4 modes, which blocks apply to `<html>`:
 *   - light cookie: `.light` on <html>; dark cookie: `.dark`; System: neither.
 *   - the skin's base block always applies; its `.dark` block with `.dark`;
 *     its OS-dark block in System mode with a dark OS, only for skins that
 *     follow the OS (Atelier does not: it stays light).
 * Later blocks are more specific, so they win; tokens are merged in order.
 */
type Mode = { name: string; cls: "light" | "dark" | null; osDark: boolean };
const MODES: Mode[] = [
  { name: "light cookie", cls: "light", osDark: false },
  { name: "light cookie, OS dark", cls: "light", osDark: true },
  { name: "dark cookie", cls: "dark", osDark: false },
  { name: "System, OS light", cls: null, osDark: false },
  { name: "System, OS dark", cls: null, osDark: true },
];

const CSS = allSkinsCss();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function tokens(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const decl of body.split(";")) {
    const i = decl.indexOf(":");
    if (i < 0) continue;
    out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
  }
  return out;
}

/** The skin's three token blocks as written; null when a block is absent. */
function blocks(id: string) {
  const root = esc(`:root.skin-${id}.skin-${id}`);
  const one = (re: RegExp) => {
    const m = CSS.match(re);
    return m ? tokens(m[1]) : null;
  };
  return {
    base: one(new RegExp(`(?:^|\\n)${root} \\{ ([^}]*) \\}`)),
    dark: one(new RegExp(`(?:^|\\n)${root}\\.dark \\{ ([^}]*) \\}`)),
    osDark: one(new RegExp(`@media \\(prefers-color-scheme: dark\\) \\{ ${root}:not\\(\\.light\\):not\\(\\.dark\\) \\{ ([^}]*) \\} \\}`)),
  };
}

function resolve(id: string, mode: Mode): Record<string, string> {
  const b = blocks(id);
  let t = { ...b.base };
  if (mode.cls === "dark") t = { ...t, ...b.dark };
  if (mode.cls === null && mode.osDark && b.osDark) t = { ...t, ...b.osDark };
  return t;
}

describe("--danger contrast (USMCPO-92)", () => {
  it("every block allSkinsCss writes sets --danger", () => {
    for (const p of SKIN_PRESETS) {
      const b = blocks(p.id);
      expect(b.base?.["--danger"], `${p.id} light`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(b.dark?.["--danger"], `${p.id} dark`).toMatch(/^#[0-9a-f]{6}$/i);
      if (p.systemFollowsOs) expect(b.osDark?.["--danger"], `${p.id} OS dark`).toMatch(/^#[0-9a-f]{6}$/i);
      else expect(b.osDark, `${p.id} has no OS-dark block`).toBeNull();
    }
  });

  for (const p of SKIN_PRESETS) {
    for (const mode of MODES) {
      it(`${p.label}, ${mode.name}: --danger is at least 4.5:1 on bg, surface and overlay`, () => {
        const t = resolve(p.id, mode);
        const danger = t["--danger"];
        expect(danger, "--danger is set").toBeTruthy();
        for (const ground of ["--bg", "--surface", "--overlay"]) {
          const ratio = contrastRatio(danger, t[ground]);
          expect(ratio, `${danger} on ${ground} ${t[ground]}`).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }

  it("Atelier in System mode with a dark OS stays light, with the light red", () => {
    const t = resolve("atelier", { name: "System, OS dark", cls: null, osDark: true });
    expect(t["--surface"].toLowerCase()).toBe("#edeae2");
    expect(t["--danger"]).toBeTruthy();
    expect(t["--danger"]).toBe(resolve("atelier", MODES[0])["--danger"]);
  });

  it("globals.css's fallback --danger is the same pair: light in :root, dark in both dark blocks", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const values = [...css.matchAll(/--danger:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1].toUpperCase());
    expect(values).toEqual([DANGER.light, DANGER.dark, DANGER.dark]);
  });
});
