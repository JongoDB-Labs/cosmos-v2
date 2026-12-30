/**
 * Test-only (USMCPO-117 C, D). What a rendered row element's inline style says
 * about its highlight: the wash and the four custom properties
 * `highlightRowStyle` sets so grey text, hover tints and accent text stay
 * readable on the wash. Read from the element, so a view that stops passing
 * the row style on shows up as a plain row.
 */
export const ROW_STYLE_PROPS = ["--text-muted", "--color-muted-foreground", "--row-hover-tint", "--row-accent-text"] as const;

export function rowHighlightStyle(el: HTMLElement): Record<string, string> {
  const out: Record<string, string> = { backgroundColor: el.style.backgroundColor };
  for (const p of ROW_STYLE_PROPS) out[p] = el.style.getPropertyValue(p).trim();
  return out;
}

/** What `rowHighlightStyle` reads on a row highlighted with `key` (e.g. "RED"). */
export function expectedHighlightedRow(key: string): Record<string, string> {
  return {
    backgroundColor: `color-mix(in oklab, var(--highlight-${key.toLowerCase()}) 12%, transparent)`,
    "--text-muted": "var(--text-muted-on-wash)",
    "--color-muted-foreground": "var(--text-muted-on-wash)",
    "--row-hover-tint": "transparent",
    "--row-accent-text": "var(--text)",
  };
}

/** What `rowHighlightStyle` reads on a plain row: nothing. */
export const PLAIN_ROW: Record<string, string> = {
  backgroundColor: "",
  "--text-muted": "",
  "--color-muted-foreground": "",
  "--row-hover-tint": "",
  "--row-accent-text": "",
};
