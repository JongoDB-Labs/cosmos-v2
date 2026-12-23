import { expect, type Page } from "@playwright/test";

/**
 * Geometry helpers for open picker lists with long names (USMCPO-88/96).
 * Copied from team-layout.spec.ts (88's tests stay there until USMCPO-98
 * merges), with the popup kind as a parameter:
 *  - "select": the shared Select, popup `[data-slot=select-content]`;
 *  - "search": SearchableSelect / SearchableMultiSelect, popup = the parent of
 *    the `[role=listbox]` that holds the option (`Combobox.List` is a direct
 *    child of `Combobox.Popup` in both).
 * Every lookup starts from the option with the given full text, so it is
 * scoped to the open popup, not the first listbox in the page.
 */
export type PopupKind = "select" | "search";
export type Rect = { left: number; top: number; right: number; bottom: number };
export type ListGeom = {
  popup: Rect;
  visible: Rect;
  option: Rect;
  optScroll: { sw: number; cw: number; sh: number; ch: number };
  lines: Rect[];
};

/** One read of the open list: the popup, the visible area, the option and its text lines. */
export async function listGeom(page: Page, name: string, kind: PopupKind): Promise<ListGeom> {
  return page.evaluate(
    ({ name, kind }) => {
      const r = (e: Element): Rect => {
        const b = e.getBoundingClientRect();
        return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      };
      const option = [...document.querySelectorAll("[role=option]")].find((o) => (o.textContent ?? "").trim() === name)!;
      const list = option.closest("[role=listbox]")!;
      const popup = kind === "select" ? option.closest("[data-slot=select-content]")! : list.parentElement!;
      // The visible area: the popup and the list both clip, so intersect them.
      const p = r(popup);
      const l = r(list);
      const visible = {
        left: Math.max(p.left, l.left),
        top: Math.max(p.top, l.top),
        right: Math.min(p.right, l.right),
        bottom: Math.min(p.bottom, l.bottom),
      };
      // The name's own text node only (not the check mark).
      const walker = document.createTreeWalker(option, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && !(node.textContent ?? "").trim()) node = walker.nextNode();
      const range = document.createRange();
      range.selectNodeContents(node!);
      const lines = [...range.getClientRects()]
        .filter((b) => b.width > 0)
        .map((b) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom }));
      const o = option as HTMLElement;
      return {
        popup: p,
        visible,
        option: r(option),
        optScroll: { sw: o.scrollWidth, cw: o.clientWidth, sh: o.scrollHeight, ch: o.clientHeight },
        lines,
      };
    },
    { name, kind },
  );
}

/** The list's boxes once two spaced reads agree (covers the open animation). */
export async function listSettled(page: Page, name: string, kind: PopupKind): Promise<ListGeom> {
  let last = "";
  let geom = {} as ListGeom;
  await expect(async () => {
    geom = await listGeom(page, name, kind);
    const now = JSON.stringify(geom);
    const same = geom.lines.length > 0 && now === last;
    last = now;
    expect(same).toBe(true);
  }).toPass({ timeout: 30_000, intervals: [250, 250, 500] });
  return geom;
}

export const inside = (a: Rect, b: Rect) =>
  a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;

/**
 * The list checks of USMCPO-88's Test B, all soft: with the list open on the
 * long name, (picked) the option is in view on open with no test scrolling,
 * or (not picked) it is scrolled into view; then it does not overflow, wraps
 * onto more than one line, every line is inside the option and the visible
 * list, and the popup is inside the screen.
 */
export async function checkList(
  page: Page,
  opts: { name: string; kind: PopupKind; at: string; selected: boolean; size: { width: number; height: number } },
) {
  const { name, kind, at, selected, size } = opts;
  const option = page.getByRole("option", { name, exact: true });
  await expect(option).toBeAttached({ timeout: 30_000 });
  let g = await listSettled(page, name, kind);
  if (selected) {
    expect.soft(inside(g.option, g.visible), `${at}: picked option in view on open`).toBe(true);
  } else {
    await option.scrollIntoViewIfNeeded();
    g = await listSettled(page, name, kind);
  }
  expect.soft(g.optScroll.sw, `${at}: option scrollWidth <= clientWidth`).toBeLessThanOrEqual(g.optScroll.cw + 1);
  expect.soft(g.optScroll.sh, `${at}: option scrollHeight <= clientHeight`).toBeLessThanOrEqual(g.optScroll.ch + 1);
  const tops = new Set(g.lines.map((b) => Math.round(b.top)));
  expect.soft(tops.size, `${at}: the name wraps onto more than one line`).toBeGreaterThan(1);
  for (const line of g.lines) {
    expect.soft(inside(line, g.option), `${at}: text line inside its option ${JSON.stringify(line)} ${JSON.stringify(g.option)}`).toBe(true);
    expect.soft(inside(line, g.visible), `${at}: text line inside the visible list ${JSON.stringify(line)} ${JSON.stringify(g.visible)}`).toBe(true);
  }
  const viewport = { left: 0, top: 0, right: size.width, bottom: size.height };
  expect.soft(inside(g.popup, viewport), `${at}: list inside the screen ${JSON.stringify(g.popup)}`).toBe(true);
  return g;
}

/** A box's scroll size against its client size. */
export async function scrollFits(page: Page, selector: string): Promise<{ sw: number; cw: number }> {
  return page.locator(selector).first().evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
}
