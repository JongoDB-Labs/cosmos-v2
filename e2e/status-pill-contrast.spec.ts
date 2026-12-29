import { expect, test } from "@playwright/test";
import { contrastRatio } from "../src/lib/theme/contrast";
import { PILL_TINT_PERCENT, TONES_FOR_TEST, pillStyle, type Tone } from "../src/components/pm-dashboard/status-tone";

/**
 * USMCPO-114: each status tone's pill (status-tone.ts `pillStyle`) is readable
 * in the real cascade, for the default skin, Atelier and Field, in each of 5
 * modes. A cascade check, not page proof: the component tests cover the real
 * pages, and status-tone.contrast.test.ts every skin from the CSS text. This
 * checks what the browser resolves: an ink token that does not exist would
 * inherit the parent's colour here, and fail.
 *
 * Run on /login: on a dashboard page a saved user or org skin replaces the
 * cookie's, so the cookie would not decide the skin.
 */
type Case = { skin: string; theme: "light" | "dark" | null; os: "light" | "dark"; surface: string };
const SURFACE: Record<string, { light: string; dark: string }> = {
  universe: { light: "#f8f9fc", dark: "#141828" },
  atelier: { light: "#edeae2", dark: "#1f3a3d" },
  field: { light: "#e6e6e2", dark: "#21242a" },
};
const MODES: Array<{ theme: Case["theme"]; os: Case["os"] }> = [
  { theme: "light", os: "light" },
  { theme: "light", os: "dark" },
  { theme: "dark", os: "light" },
  { theme: null, os: "light" },
  { theme: null, os: "dark" },
];
const CASES: Case[] = Object.keys(SURFACE).flatMap((skin) =>
  MODES.map(({ theme, os }) => {
    // Atelier does not follow the OS: System mode with a dark OS stays light.
    const dark = theme === "dark" || (theme === null && os === "dark" && skin !== "atelier");
    return { skin, theme, os, surface: SURFACE[skin][dark ? "dark" : "light"] };
  }),
);

const TONES = Object.keys(TONES_FOR_TEST) as Tone[];
const PILLS = TONES.map((t) => ({ tone: t, ...TONES_FOR_TEST[t], style: pillStyle(t) }));

type Px = [number, number, number, number];
const toHex = (p: readonly number[]) => "#" + p.slice(0, 3).map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");

for (const c of CASES) {
  const name = `${c.skin}, ${c.theme ?? "System"} theme, OS ${c.os}`;
  test(`status pills: ${name}`, async ({ page, context, baseURL }) => {
    const cookies = [{ name: "skin", value: c.skin, url: baseURL! }];
    if (c.theme) cookies.push({ name: "theme", value: c.theme, url: baseURL! });
    await context.addCookies(cookies);
    await page.emulateMedia({ colorScheme: c.os });
    await page.goto("/login");

    const got = await page.evaluate((pills) => {
      const html = document.documentElement;
      const css = getComputedStyle(html);
      const cv = document.createElement("canvas");
      cv.width = cv.height = 1;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!;
      /** Any computed colour (rgb(), color(srgb …), oklab(…)) → its sRGB pixel. */
      const px = (colour: string): [number, number, number, number] => {
        ctx.clearRect(0, 0, 1, 1);
        // An invalid colour leaves fillStyle unchanged: it would keep both sentinels.
        ctx.fillStyle = "#000000";
        ctx.fillStyle = colour;
        const a = ctx.fillStyle;
        ctx.fillStyle = "#ffffff";
        ctx.fillStyle = colour;
        if (a !== ctx.fillStyle) throw new Error(`canvas cannot paint ${colour}`);
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data] as [number, number, number, number];
      };
      /** `var(--x)` read from <html> (must be set); a literal used as is. */
      const value = (v: string) => {
        const m = v.match(/^var\((--[a-z0-9-]+)\)$/);
        if (!m) return v;
        const got = css.getPropertyValue(m[1]).trim();
        if (!got) throw new Error(`${m[1]} is not set`);
        return got;
      };
      const wrap = document.createElement("div");
      wrap.style.background = "var(--surface)";
      wrap.style.color = "rgb(1, 2, 3)"; // an undefined ink would inherit this
      document.body.appendChild(wrap);
      const probe = (style: Partial<CSSStyleDeclaration>) => {
        const el = document.createElement("span");
        Object.assign(el.style, style);
        el.textContent = "x";
        wrap.appendChild(el);
        const s = getComputedStyle(el);
        const out = { color: s.color, background: s.backgroundColor };
        el.remove();
        return out;
      };
      const out = pills.map((p) => {
        const pill = probe(p.style);
        return {
          tone: p.tone,
          pillColour: px(pill.color),
          pillBackground: px(pill.background),
          ink: px(value(p.ink)),
          fill: px(value(p.fill)),
          fillProbe: px(probe({ backgroundColor: p.fill }).background),
        };
      });
      wrap.remove();
      return {
        classes: [...html.classList],
        osDark: matchMedia("(prefers-color-scheme: dark)").matches,
        surface: css.getPropertyValue("--surface").trim().toLowerCase(),
        pills: out,
      };
    }, PILLS);

    // The case is the one named: skin class, mode class (or none), OS setting, ground.
    expect(got.classes).toContain(`skin-${c.skin}`);
    expect(got.classes.includes("light")).toBe(c.theme === "light");
    expect(got.classes.includes("dark")).toBe(c.theme === "dark");
    expect(got.osDark).toBe(c.os === "dark");
    expect(got.surface).toBe(c.surface);

    const surface = [1, 3, 5].map((i) => parseInt(c.surface.slice(i, i + 2), 16));
    for (const p of got.pills) {
      const all = [p.pillColour, p.pillBackground, p.ink, p.fill, p.fillProbe] as Px[];
      for (const v of all) for (const n of v) expect(Number.isFinite(n), `${p.tone}: finite channels`).toBe(true);
      // The label is the ink itself (not an inherited colour), opaque.
      expect(p.pillColour, `${p.tone} label colour`).toEqual(p.ink);
      expect(p.ink[3], `${p.tone} ink is opaque`).toBe(255);
      // The tint is the fill at 14%: alpha from the pill, channels from an opaque probe.
      expect(Math.abs(p.pillBackground[3] / 255 - PILL_TINT_PERCENT / 100), `${p.tone} tint alpha`).toBeLessThanOrEqual(0.01);
      for (let i = 0; i < 3; i++) expect(Math.abs(p.fillProbe[i] - p.fill[i]), `${p.tone} fill channel ${i}`).toBeLessThanOrEqual(1);
      const a = PILL_TINT_PERCENT / 100;
      const ground = toHex(p.fill.slice(0, 3).map((f, i) => a * f + (1 - a) * surface[i]));
      const r = contrastRatio(toHex(p.ink), ground);
      expect(r, `${p.tone}: ${toHex(p.ink)} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });
}
