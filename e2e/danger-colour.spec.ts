import { expect, test } from "@playwright/test";
import { contrastRatio } from "../src/lib/theme/contrast";

/**
 * USMCPO-92 / USMCPO-110: red text and the badge inks are readable in the real
 * cascade, for the default skin, Atelier (the one skin that stays light in
 * System mode) and Field, in each of 5 modes. The unit tests
 * (src/lib/theme/danger-contrast.test.ts, badge-contrast.test.ts,
 * os-dark-gate.test.ts) cover every skin from the CSS text; this checks what
 * the browser resolves.
 *
 * Run on /login: on a dashboard page a saved user or org skin replaces the
 * cookie's, so the cookie would not decide the skin.
 */
type Case = { skin: string; theme: "light" | "dark" | null; os: "light" | "dark"; surface: string; dark: boolean };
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
    return { skin, theme, os, dark, surface: SURFACE[skin][dark ? "dark" : "light"] };
  }),
);

const VARIANTS = ["progress", "review", "done", "blocked", "critical", "strategic", "discovery", "neutral"];

/** `rgb(r, g, b)` from getComputedStyle → `#rrggbb`. */
const hex = (rgb: string) => {
  const m = rgb.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) throw new Error(`not an rgb() colour: ${rgb}`);
  return "#" + m.slice(1, 4).map((c) => Number(c).toString(16).padStart(2, "0")).join("");
};

/**
 * The alpha of a computed background colour. `color-mix` may serialise as
 * `oklab(… / a)`, `color(srgb … / a)` or `rgba(…, a)`; an opaque colour has no
 * alpha part (1), and no background is `rgba(0, 0, 0, 0)`.
 */
const alpha = (c: string) => {
  const slash = c.match(/\/\s*([\d.]+)\s*\)$/);
  if (slash) return Number(slash[1]);
  const rgba = c.match(/^rgba\([^)]*,\s*([\d.]+)\s*\)$/);
  return rgba ? Number(rgba[1]) : 1;
};

for (const c of CASES) {
  const name = `${c.skin}, ${c.theme ?? "System"} theme, OS ${c.os}`;
  test(`--danger, badge inks, the dark: variant and placeholders: ${name}`, async ({ page, context, baseURL }) => {
    const cookies = [{ name: "skin", value: c.skin, url: baseURL! }];
    if (c.theme) cookies.push({ name: "theme", value: c.theme, url: baseURL! });
    await context.addCookies(cookies);
    await page.emulateMedia({ colorScheme: c.os });
    await page.goto("/login");

    const got = await page.evaluate((variants) => {
      const html = document.documentElement;
      const css = getComputedStyle(html);
      const probe = (style: string, cls = "") => {
        const el = document.createElement("span");
        el.setAttribute("style", style);
        if (cls) el.className = cls;
        document.body.appendChild(el);
        const s = getComputedStyle(el);
        const out = { color: s.color, background: s.backgroundColor };
        el.remove();
        return out;
      };
      return {
        classes: [...html.classList],
        osDark: matchMedia("(prefers-color-scheme: dark)").matches,
        danger: css.getPropertyValue("--danger").trim().toLowerCase(),
        surface: css.getPropertyValue("--surface").trim().toLowerCase(),
        inks: Object.fromEntries(variants.map((v) => [v, probe(`color: var(--status-${v}-text)`).color])),
        // `dark:bg-[var(--input-fill)]` is built: the dark fill of every input,
        // select and outline button uses it (USMCPO-117 H). The inline
        // `--input-fill` makes its dark result exactly 30% black on every skin.
        darkVariant: probe("--input-fill: rgb(0 0 0 / 0.3)", "dark:bg-[var(--input-fill)]").background,
        // Placeholder text is the skin's grey (USMCPO-117 J), read through the
        // variable: an input with no class of its own, and one under a wrapper
        // that sets --text-muted to black.
        placeholder: (() => {
          const grey = probe("color: var(--text-muted)").color;
          const read = (wrapStyle: string) => {
            const wrap = document.createElement("div");
            if (wrapStyle) wrap.setAttribute("style", wrapStyle);
            const input = document.createElement("input");
            input.placeholder = "Type here";
            wrap.appendChild(input);
            document.body.appendChild(wrap);
            const c = getComputedStyle(input, "::placeholder").color;
            wrap.remove();
            return c;
          };
          return { grey, plain: read(""), underBlack: read("--text-muted: #000") };
        })(),
      };
    }, VARIANTS);

    // The case is the one named: skin class, mode class (or none), OS setting, ground.
    expect(got.classes).toContain(`skin-${c.skin}`);
    expect(got.classes.includes("light")).toBe(c.theme === "light");
    expect(got.classes.includes("dark")).toBe(c.theme === "dark");
    expect(got.osDark).toBe(c.os === "dark");
    expect(got.surface).toBe(c.surface);

    expect(got.danger, "--danger is set").toMatch(/^#[0-9a-f]{6}$/);
    expect(contrastRatio(got.danger, got.surface), `${got.danger} on ${got.surface}`).toBeGreaterThanOrEqual(4.5);

    for (const v of VARIANTS) {
      const ink = hex(got.inks[v]);
      expect(contrastRatio(ink, got.surface), `${v} ink ${ink} on ${got.surface}`).toBeGreaterThanOrEqual(4.5);
    }

    // `dark:` utilities fire on a dark page only: never on Atelier's light page in System mode.
    const a = alpha(got.darkVariant);
    if (c.dark) expect(a, `dark: fires (${got.darkVariant})`).toBeCloseTo(0.3, 2);
    else expect(a, `dark: stays off (${got.darkVariant})`).toBeLessThan(0.005);

    // Placeholders use --text-muted, not Preflight's `currentcolor` at 50%.
    expect(got.placeholder.plain, "placeholder is the skin grey").toBe(got.placeholder.grey);
    expect(got.placeholder.underBlack, "placeholder reads --text-muted").toBe("rgb(0, 0, 0)");
  });
}
