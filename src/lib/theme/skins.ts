/**
 * Skin registry. Each preset is a look-token map (light + dark) plus optional
 * extra CSS. All presets emit as doubled-class rules `:root.skin-<id>.skin-<id>{…}`
 * (+ `.dark`), injected once by app/layout.tsx; the active one is chosen by a
 * `skin-<id>` class on <html> (set from the `skin` cookie by the no-FOUC script).
 * A skin owns the LOOK tokens; the status fills (`--status-*`) stay in globals.css.
 * Two sets of text colours are written into every block below too, with the
 * values for that block's mode: `--danger` (red text, USMCPO-92) and the 8
 * `--status-*-text` badge inks (USMCPO-110). One pair for every skin, so the
 * ink always comes from the same block as the grounds it sits on; globals.css
 * keeps the same values as a fallback.
 */
export type SkinId = string;

export type SkinPreset = {
  id: SkinId;
  label: string;
  description: string;
  sectors: string[];
  motif?: "starfield";
  systemFollowsOs?: boolean;
  light: Record<string, string>;
  dark: Record<string, string>;
  extras?: string;
};

const UNIVERSE: SkinPreset = {
  id: "universe",
  label: "Universe",
  description: "The original cosmos look — deep space, high contrast.",
  sectors: [],
  motif: "starfield",
  systemFollowsOs: true,
  light: {
    "color-scheme": "light",
    "--bg": "#FFFFFF", "--surface": "#F8F9FC", "--overlay": "#FFFFFF",
    // #5A687C: #64748B's hue and saturation, darkened until small muted text
    // clears 4.5:1 on every ground it was measured on. #64748B was 4.32:1 on a
    // calendar weekend cell and 3.91:1 on a RAID card chip, a 12% tint of
    // itself; the selected row in the files list is now the lowest, at 4.53:1.
    // globals.css had already darkened this token for the same reason, but
    // this skin is the default and re-set it. Held by
    // src/lib/theme/muted-text-contrast.test.ts.
    "--border": "#E5E7EB", "--text": "#0F172A", "--text-muted": "#5A687C",
    "--primary": "#0F172A", "--primary-hover": "#1E293B",
    "--primary-tint": "rgb(15 23 42 / 0.08)", "--primary-foreground": "#FFFFFF",
    "--radius-sm": "4px", "--radius": "6px", "--radius-md": "6px", "--radius-lg": "10px",
    "--sidebar-gradient": "linear-gradient(180deg, rgb(255 255 255 / 0.85) 0%, rgb(248 249 252 / 0.85) 100%)",
  },
  dark: {
    "color-scheme": "dark",
    "--bg": "#0B0E1A", "--surface": "#141828", "--overlay": "#1B2034",
    // #8E92AA: #8B8FA8's hue and saturation, lightened until small muted text
    // clears 4.5:1 on every ground it was measured on. #8B8FA8 was 4.40:1 on
    // a ticked scope in the Create API key dialog. Held by
    // src/lib/theme/muted-text-contrast.test.ts.
    "--border": "#252B40", "--text": "#E8EAF2", "--text-muted": "#8E92AA",
    "--primary": "#F8F9FC", "--primary-hover": "#E8EAF2",
    "--primary-tint": "rgb(248 249 252 / 0.10)", "--primary-foreground": "#0F172A",
    "--radius-sm": "4px", "--radius": "6px", "--radius-md": "6px", "--radius-lg": "10px",
    "--sidebar-gradient": "linear-gradient(180deg, rgb(11 14 26 / 0.85) 0%, rgb(19 23 34 / 0.85) 100%)",
  },
};

const ATELIER_LIGHT: Record<string, string> = {
  "color-scheme": "light",
  "--bg": "#f9f7f4", "--surface": "#edeae2", "--overlay": "#f5f1e8",
  "--border": "rgb(33 65 68 / 0.14)", "--text": "#214144", "--text-muted": "#61655f",
  "--primary": "#214144", "--primary-hover": "#1a3134",
  "--primary-tint": "rgb(33 65 68 / 0.08)", "--primary-foreground": "#f9f7f4",
  "--laser": "#e9ff14",
  // Exact values from the frozen brand guide (PMS 404 C and PMS 2336 C). They
  // are warm grey-greens, NOT the terracotta the earlier placeholders guessed
  // at. Contrast against --bg is 3.6:1 and 5.6:1 — accent weights, not body
  // copy. Note --text-muted above is already the second of these; the muted
  // text role and this token are the same colour by coincidence, so changing
  // one does not imply changing the other.
  "--clay": "#828279", "--clay-burnt": "#61655f",
  "--radius-sm": "2px", "--radius": "2px", "--radius-md": "2px", "--radius-lg": "4px",
  "--sidebar-gradient": "linear-gradient(180deg, #f9f7f4 0%, #edeae2 100%)",
  // 0.05, not 0.10 (USMCPO-117 I): page text sits on this grid, and where two
  // lines cross at 0.10 grey text fell to 3.97:1; a badge on a highlighted
  // row over a crossing needs 0.05 (page-ground-contrast.test.ts).
  "--atelier-grid": "rgb(33 65 68 / 0.05)",
};
const ATELIER_DARK: Record<string, string> = {
  "color-scheme": "dark",
  // --text-muted #a9bab5, one step lighter than #9fb0ab (USMCPO-117 C), which
  // was 4.29:1 on this skin's own --overlay.
  "--bg": "#16282a", "--surface": "#1f3a3d", "--overlay": "#244a4d",
  "--border": "rgb(249 247 244 / 0.16)", "--text": "#f4f1ea", "--text-muted": "#a9bab5",
  "--primary": "#f9f7f4", "--primary-hover": "#edeae2",
  "--primary-tint": "rgb(249 247 244 / 0.10)", "--primary-foreground": "#16282a",
  // --laser was light-only, but the ::selection rule below references it in BOTH
  // modes — so dark-mode selection resolved var(--laser) to nothing and fell back
  // to the UA highlight while keeping the hardcoded midnight text, i.e. dark on
  // dark. Same accent value: laser on midnight reads in either mode.
  "--laser": "#e9ff14",
  // DERIVED, not brand. The guide defines one flat value per colour with no
  // dark-mode variant, and on this canvas BURNT CLAY lands at 2.6:1 — under
  // even the 3:1 bar. Both are lifted toward the page by the SAME 26%, the
  // factor BURNT CLAY needs to clear 4.5:1, so their relationship survives and
  // CLAY stays the lighter of the two (6.0:1 and 4.6:1 here). Lifting each only
  // as far as it individually needed collapsed the two onto the same colour.
  // The guide states no dark-canvas values; its rule is that contrast stays
  // high, which is what this follows.
  "--clay": "#a3a39c", "--clay-burnt": "#8a8d89",
  "--sidebar-gradient": "linear-gradient(180deg, #1a3134 0%, #16282a 100%)",
  "--atelier-grid": "rgb(249 247 244 / 0.08)",
  // Solid input fills (USMCPO-117 H). The default --input-fill is --border at
  // 30% (50% hovered); here --border is a light see-through white, so that fill
  // lightened the teal grounds until the grey placeholder failed (3.80:1).
  "--input-fill": "var(--bg)", "--input-fill-hover": "var(--surface)",
};
const GRID =
  "linear-gradient(to right, var(--atelier-grid) 1px, transparent 1px), " +
  "linear-gradient(to bottom, var(--atelier-grid) 1px, transparent 1px)";
const ATELIER: SkinPreset = {
  id: "atelier", // internal id kept stable (cookies/classes/persisted skinId)
  label: "Atelier",
  description: "Pearl canvas, midnight ink, drafting grid — the architecture studio look.",
  sectors: ["aec"],
  light: ATELIER_LIGHT,
  dark: ATELIER_DARK,
  extras: [
    // The cv*/ss* sets below are Inter-specific and inert on other faces; they
    // stay because --font-atelier is a var an org's theme can still override
    // back to Inter, and they cost nothing when unrecognised.
    `:root.skin-atelier { --font-sans: var(--font-atelier); font-feature-settings: "ss01", "cv11", "cv05", "ss03"; font-variant-ligatures: contextual common-ligatures; }`,
    `:root.skin-atelier.skin-atelier body::before { content: ""; position: fixed; inset: 0; z-index: -2; background-color: var(--bg); background-image: none; pointer-events: none; }`,
    `:root.skin-atelier.skin-atelier body::after { content: none; }`,
    `:root.skin-atelier [data-app-canvas] { background-color: transparent; background-image: ${GRID}; background-size: 48px 48px; }`,
    `:root.skin-atelier ::selection { background: var(--laser); color: #214144; }`,
  ].join("\n"),
};

// ── Sector presets (Phase 4): additive look options, sector-tagged for the
//    picker filter. Each owns LOOK tokens only (allSkinsCss adds the text colours).
//    systemFollowsOs:true so "system" theme mode follows the OS, like universe.

const FIELD: SkinPreset = {
  id: "field",
  label: "Field",
  description: "Rugged industrial — concrete, steel ink, safety amber. Built for the field.",
  sectors: ["field", "construction", "ops"],
  systemFollowsOs: true,
  light: {
    "color-scheme": "light",
    "--bg": "#f3f3f1", "--surface": "#e6e6e2", "--overlay": "#fbfbf9",
    "--border": "#cfcfc8", "--text": "#1b1e22", "--text-muted": "#5c6066",
    // Darker than the brand's #ea580c: white text on that was 3.56:1, under AA.
    "--primary": "#b23a0a", "--primary-hover": "#9a3412",
    "--primary-tint": "rgb(234 88 12 / 0.10)", "--primary-foreground": "#ffffff",
    "--radius-sm": "3px", "--radius": "4px", "--radius-md": "4px", "--radius-lg": "6px",
    "--sidebar-gradient": "linear-gradient(180deg, #f3f3f1 0%, #e6e6e2 100%)",
  },
  dark: {
    "color-scheme": "dark",
    "--bg": "#17191d", "--surface": "#21242a", "--overlay": "#2a2e35",
    "--border": "#343941", "--text": "#e8e9ea", "--text-muted": "#9aa0a8",
    "--primary": "#f97316", "--primary-hover": "#ea580c",
    "--primary-tint": "rgb(249 115 22 / 0.12)", "--primary-foreground": "#17191d",
    "--radius-sm": "3px", "--radius": "4px", "--radius-md": "4px", "--radius-lg": "6px",
    "--sidebar-gradient": "linear-gradient(180deg, #1b1e22 0%, #17191d 100%)",
  },
  extras: `:root.skin-field { --font-sans: var(--font-field); }
:root.skin-field.skin-field body::before { background-image: none; background-color: var(--bg); }
:root.skin-field.skin-field body::after { content: none; }
:root.skin-field [data-app-canvas] { background-color: transparent; background-image: repeating-linear-gradient(135deg, rgb(234 88 12 / 0.05) 0 7px, transparent 7px 22px); }
:root.skin-field ::selection { background: rgb(234 88 12 / 0.20); }`,
};

const LEDGER: SkinPreset = {
  id: "ledger",
  label: "Ledger",
  description: "Precise finance — deep navy, ink green, tabular figures. Conservative and dense.",
  sectors: ["finance", "accounting"],
  systemFollowsOs: true,
  light: {
    "color-scheme": "light",
    "--bg": "#fbfcfd", "--surface": "#eef2f6", "--overlay": "#ffffff",
    "--border": "#d6dee7", "--text": "#11233f", "--text-muted": "#586a80",
    "--primary": "#15604d", "--primary-hover": "#0f4a3b",
    "--primary-tint": "rgb(21 96 77 / 0.09)", "--primary-foreground": "#ffffff",
    "--radius-sm": "2px", "--radius": "3px", "--radius-md": "3px", "--radius-lg": "5px",
    "--sidebar-gradient": "linear-gradient(180deg, #fbfcfd 0%, #eef2f6 100%)",
  },
  dark: {
    "color-scheme": "dark",
    "--bg": "#0d1626", "--surface": "#15233a", "--overlay": "#1d2f4a",
    "--border": "#263a59", "--text": "#e6ebf2", "--text-muted": "#93a3ba",
    "--primary": "#34d399", "--primary-hover": "#10b981",
    "--primary-tint": "rgb(52 211 153 / 0.12)", "--primary-foreground": "#0d1626",
    "--radius-sm": "2px", "--radius": "3px", "--radius-md": "3px", "--radius-lg": "5px",
    "--sidebar-gradient": "linear-gradient(180deg, #11233f 0%, #0d1626 100%)",
  },
  extras: `:root.skin-ledger { --font-sans: var(--font-ledger); font-feature-settings: "tnum", "lnum"; }
:root.skin-ledger.skin-ledger body::before { background-image: none; background-color: var(--bg); }
:root.skin-ledger.skin-ledger body::after { content: none; }
:root.skin-ledger [data-app-canvas] { background-color: transparent; background-image: repeating-linear-gradient(to bottom, transparent 0 21px, rgb(21 96 77 / 0.08) 21px 22px); }
:root.skin-ledger ::selection { background: rgb(21 96 77 / 0.18); }`,
};

const CLINICAL: SkinPreset = {
  id: "clinical",
  label: "Clinical",
  description: "Calm healthcare — soft teal on white, generous spacing, high legibility.",
  sectors: ["healthcare", "clinical"],
  systemFollowsOs: true,
  light: {
    "color-scheme": "light",
    "--bg": "#ffffff", "--surface": "#eff6f7", "--overlay": "#ffffff",
    "--border": "#d6e6e8", "--text": "#16323a", "--text-muted": "#5d7379",
    // Darker than #0d9488: white text on that was 3.74:1, under AA.
    "--primary": "#0f766e", "--primary-hover": "#115e59",
    "--primary-tint": "rgb(13 148 136 / 0.09)", "--primary-foreground": "#ffffff",
    "--radius-sm": "8px", "--radius": "10px", "--radius-md": "10px", "--radius-lg": "14px",
    "--sidebar-gradient": "linear-gradient(180deg, #ffffff 0%, #eff6f7 100%)",
  },
  dark: {
    "color-scheme": "dark",
    "--bg": "#0f1f24", "--surface": "#162e34", "--overlay": "#1d3a42",
    "--border": "#244850", "--text": "#eaf3f4", "--text-muted": "#9bb4b8",
    "--primary": "#2dd4bf", "--primary-hover": "#14b8a6",
    "--primary-tint": "rgb(45 212 191 / 0.12)", "--primary-foreground": "#0f1f24",
    "--radius-sm": "8px", "--radius": "10px", "--radius-md": "10px", "--radius-lg": "14px",
    "--sidebar-gradient": "linear-gradient(180deg, #16323a 0%, #0f1f24 100%)",
  },
  extras: `:root.skin-clinical { --font-sans: var(--font-clinical); }
:root.skin-clinical.skin-clinical body::before { background-image: none; background-color: var(--bg); }
:root.skin-clinical.skin-clinical body::after { content: none; }
:root.skin-clinical [data-app-canvas] { background-color: transparent; background-image: radial-gradient(rgb(13 148 136 / 0.085) 1px, transparent 1px); background-size: 16px 16px; }
:root.skin-clinical ::selection { background: rgb(13 148 136 / 0.18); }`,
};

const STUDIO: SkinPreset = {
  id: "studio",
  label: "Studio",
  description: "Expressive creative — electric violet, airy spacing, modern and bold.",
  sectors: ["design", "creative", "agency"],
  systemFollowsOs: true,
  light: {
    "color-scheme": "light",
    "--bg": "#faf9fb", "--surface": "#f2f1f5", "--overlay": "#ffffff",
    "--border": "#e6e3ec", "--text": "#1a1625", "--text-muted": "#6e6880",
    "--primary": "#7c3aed", "--primary-hover": "#6d28d9",
    "--primary-tint": "rgb(124 58 237 / 0.09)", "--primary-foreground": "#ffffff",
    "--radius-sm": "8px", "--radius": "12px", "--radius-md": "12px", "--radius-lg": "18px",
    "--sidebar-gradient": "linear-gradient(180deg, #faf9fb 0%, #f2f1f5 100%)",
  },
  dark: {
    "color-scheme": "dark",
    "--bg": "#131218", "--surface": "#1c1a24", "--overlay": "#251f33",
    "--border": "#2e2940", "--text": "#f0eef5", "--text-muted": "#a39db5",
    "--primary": "#a78bfa", "--primary-hover": "#8b5cf6",
    "--primary-tint": "rgb(167 139 250 / 0.14)", "--primary-foreground": "#131218",
    "--radius-sm": "8px", "--radius": "12px", "--radius-md": "12px", "--radius-lg": "18px",
    "--sidebar-gradient": "linear-gradient(180deg, #1a1625 0%, #131218 100%)",
  },
  extras: `:root.skin-studio { --font-sans: var(--font-studio); }
:root.skin-studio.skin-studio body::before { background-image: none; background-color: var(--bg); }
:root.skin-studio.skin-studio body::after { content: none; }
:root.skin-studio [data-app-canvas] { background-color: transparent; background-image: radial-gradient(rgb(124 58 237 / 0.08) 2px, transparent 2px); background-size: 28px 28px; }
:root.skin-studio ::selection { background: rgb(124 58 237 / 0.22); }`,
};

export const SKIN_PRESETS: SkinPreset[] = [UNIVERSE, ATELIER, FIELD, LEDGER, CLINICAL, STUDIO];
export const DEFAULT_SKIN_ID: SkinId = "universe";

export function getSkinPreset(id: string | null | undefined): SkinPreset {
  return SKIN_PRESETS.find((p) => p.id === id) ?? SKIN_PRESETS[0];
}

/**
 * Red text, one pair for every skin: at least 4.5:1 on each skin's bg, surface
 * and overlay in its own mode, and on the red and rose tints red text sits on
 * (up to 20% in light, 30% in dark; danger-contrast.test.ts). USMCPO-110 took
 * it from #B91C1C / #FCA5A5, which failed on those tints. The critical badge
 * ink is the same pair (STATUS_TEXT.critical).
 */
export const DANGER = { light: "#991B1B", dark: "#FECACA" } as const;

/**
 * Badge label inks (`--status-<variant>-text`), one set for every skin
 * (USMCPO-110). Each is the nearest Tailwind shade that clears 4.5:1 in every
 * skin on the badge's 12% tint and on the bare ground, over bg, surface and
 * overlay, each also under a highlighted row's 12% wash and under the skin's
 * `--primary-tint` (hover). Held by badge-contrast.test.ts.
 *
 * The same tokens colour other status text (form errors, the destructive
 * Button, toasts), so those follow. Row highlights do NOT use them: they have
 * their own `--highlight-*` tokens in globals.css, so their palette stays
 * easy to tell apart.
 */
export const STATUS_TEXT = {
  light: {
    progress: "#1E40AF", review: "#164E63", done: "#065F46", blocked: "#78350F",
    critical: "#991B1B", strategic: "#9D174D", discovery: "#5B21B6", neutral: "#334155",
  },
  dark: {
    progress: "#BFDBFE", review: "#A5F3FC", done: "#A7F3D0", blocked: "#FDE68A",
    critical: "#FECACA", strategic: "#FBCFE8", discovery: "#DDD6FE", neutral: "#E2E8F0",
  },
} as const;

/** The text colours allSkinsCss writes into a block for this mode. */
function textTokens(mode: "light" | "dark"): Record<string, string> {
  const out: Record<string, string> = { "--danger": DANGER[mode] };
  for (const [v, hex] of Object.entries(STATUS_TEXT[mode])) out[`--status-${v}-text`] = hex;
  return out;
}

function block(selector: string, tokens: Record<string, string>): string {
  const body = Object.entries(tokens).map(([k, v]) => `${k}: ${v};`).join(" ");
  return `${selector} { ${body} }`;
}

export function allSkinsCss(): string {
  const out: string[] = [];
  for (const p of SKIN_PRESETS) {
    const root = `:root.skin-${p.id}.skin-${p.id}`;
    const light = { ...p.light, ...textTokens("light") };
    const dark = { ...p.dark, ...textTokens("dark") };
    out.push(block(root, light));
    out.push(block(`${root}.dark`, dark));
    if (p.systemFollowsOs) {
      out.push(
        `@media (prefers-color-scheme: dark) { ${block(`${root}:not(.light):not(.dark)`, dark)} }`,
      );
    }
    if (p.extras) out.push(p.extras);
  }
  return out.join("\n");
}
