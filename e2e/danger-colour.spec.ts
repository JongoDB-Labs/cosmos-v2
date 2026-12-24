import { expect, test } from "@playwright/test";

/**
 * USMCPO-92: `--danger` (red text) is readable in the real cascade, for the
 * default skin and Atelier (the one skin that stays light in System mode), in
 * each of 4 modes. The unit test (src/lib/theme/danger-contrast.test.ts)
 * covers every skin from the CSS text; this checks what the browser resolves.
 *
 * Run on /login: on a dashboard page a saved user or org skin replaces the
 * cookie's, so the cookie would not decide the skin.
 */
type Case = { skin: string; theme: "light" | "dark" | null; os: "light" | "dark"; surface: string };
const CASES: Case[] = [
  { skin: "universe", theme: "light", os: "dark", surface: "#f8f9fc" },
  { skin: "universe", theme: "dark", os: "light", surface: "#141828" },
  { skin: "universe", theme: null, os: "light", surface: "#f8f9fc" },
  { skin: "universe", theme: null, os: "dark", surface: "#141828" },
  { skin: "atelier", theme: "light", os: "dark", surface: "#edeae2" },
  { skin: "atelier", theme: "dark", os: "light", surface: "#1f3a3d" },
  { skin: "atelier", theme: null, os: "light", surface: "#edeae2" },
  // Atelier does not follow the OS: System mode with a dark OS stays light.
  { skin: "atelier", theme: null, os: "dark", surface: "#edeae2" },
];

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

for (const c of CASES) {
  const name = `${c.skin}, ${c.theme ?? "System"} theme, OS ${c.os}`;
  test(`--danger is readable on --surface: ${name}`, async ({ page, context, baseURL }) => {
    const cookies = [{ name: "skin", value: c.skin, url: baseURL! }];
    if (c.theme) cookies.push({ name: "theme", value: c.theme, url: baseURL! });
    await context.addCookies(cookies);
    await page.emulateMedia({ colorScheme: c.os });
    await page.goto("/login");

    const got = await page.evaluate(() => {
      const html = document.documentElement;
      const css = getComputedStyle(html);
      return {
        classes: [...html.classList],
        osDark: matchMedia("(prefers-color-scheme: dark)").matches,
        danger: css.getPropertyValue("--danger").trim().toLowerCase(),
        surface: css.getPropertyValue("--surface").trim().toLowerCase(),
      };
    });
    // The case is the one named: skin class, mode class (or none), OS setting, ground.
    expect(got.classes).toContain(`skin-${c.skin}`);
    expect(got.classes.includes("light")).toBe(c.theme === "light");
    expect(got.classes.includes("dark")).toBe(c.theme === "dark");
    expect(got.osDark).toBe(c.os === "dark");
    expect(got.surface).toBe(c.surface);

    expect(got.danger, "--danger is set").toMatch(/^#[0-9a-f]{6}$/);
    expect(ratio(got.danger, got.surface), `${got.danger} on ${got.surface}`).toBeGreaterThanOrEqual(4.5);
  });
}
