import { expect, test } from "@playwright/test";
import { contrastRatio } from "../src/lib/theme/contrast";

/**
 * USMCPO-110: `text-danger` is wired to `--danger` in the real build (the
 * @theme `--color-danger` mapping), and the red it paints is readable on the
 * ground it sits on. The unit tests read the CSS text; this checks what the
 * browser resolves, through Tailwind's generated class.
 *
 * /reset-password with no token shows "This reset link is invalid or has
 * expired." in `text-danger` on the card (`bg-[var(--surface)]`). It is
 * outside the dashboard, so the skin cookie decides the skin (as on /login in
 * danger-colour.spec.ts).
 */
type Case = { skin: string; theme: "light" | "dark" };
const CASES: Case[] = ["universe", "atelier"].flatMap((skin) =>
  (["light", "dark"] as const).map((theme) => ({ skin, theme })),
);

/** `rgb(r, g, b)` from getComputedStyle → `#rrggbb`. */
const hex = (rgb: string) => {
  const m = rgb.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) throw new Error(`not an rgb() colour: ${rgb}`);
  return "#" + m.slice(1, 4).map((c) => Number(c).toString(16).padStart(2, "0")).join("");
};

for (const c of CASES) {
  test(`text-danger is --danger and readable on its card: ${c.skin}, ${c.theme}`, async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: "skin", value: c.skin, url: baseURL! },
      { name: "theme", value: c.theme, url: baseURL! },
    ]);
    await page.emulateMedia({ colorScheme: c.theme });
    await page.goto("/reset-password");

    const text = page.getByText("This reset link is invalid or has expired.");
    await expect(text).toBeVisible();

    const got = await text.evaluate((el) => {
      const html = document.documentElement;
      const probe = document.createElement("span");
      probe.style.color = "var(--danger)";
      document.body.appendChild(probe);
      const danger = getComputedStyle(probe).color;
      probe.remove();
      let card: Element | null = el;
      while (card && getComputedStyle(card).backgroundColor === "rgba(0, 0, 0, 0)") card = card.parentElement;
      return {
        classes: [...html.classList],
        dangerVar: getComputedStyle(html).getPropertyValue("--danger").trim().toLowerCase(),
        osDark: matchMedia("(prefers-color-scheme: dark)").matches,
        color: getComputedStyle(el).color,
        danger,
        ground: card ? getComputedStyle(card).backgroundColor : "",
        groundIsCard: !!card?.className.includes("bg-[var(--surface)]"),
      };
    });

    // The case is the one named: skin class, mode class, OS setting.
    expect(got.classes).toContain(`skin-${c.skin}`);
    expect(got.classes).toContain(c.theme);
    expect(got.osDark).toBe(c.theme === "dark");

    // --danger itself is set (an unset one would leave the probe on the
    // inherited text colour, and the equality below would still hold).
    expect(got.dangerVar, "--danger is set").toMatch(/^#[0-9a-f]{6}$/);
    expect(got.color, "the text is painted with --danger").toBe(got.danger);
    expect(got.groundIsCard, "the nearest painted ground is the card").toBe(true);
    const r = contrastRatio(hex(got.color), hex(got.ground));
    expect(r, `${hex(got.color)} on ${hex(got.ground)}`).toBeGreaterThanOrEqual(4.5);
  });
}
