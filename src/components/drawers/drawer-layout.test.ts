// The docked drawer narrows so the page keeps room (USMCPO-103).
//
// The page gets `window - sidebar - drawer`. The drawer used to take its whole
// stored width whatever the window, so on a small screen the page could get
// nothing at all. Now the drawer shows min(stored, room), where room leaves the
// page 512px, and never goes under its 320px minimum.
import { describe, it, expect } from "vitest";
import { drawerLayout, PAGE_PREFERRED } from "./drawer-layout";

// The cap per window and sidebar, worked out by hand from the rule.
const CAPS: Record<number, Record<number, number>> = {
  768: { 256: 320, 56: 320 },
  895: { 256: 320, 56: 327 },
  896: { 256: 320, 56: 328 },
  920: { 256: 320, 56: 352 },
  1024: { 256: 320, 56: 456 },
  1088: { 256: 320, 56: 520 },
  1280: { 256: 512, 56: 712 },
  1440: { 256: 672, 56: 872 },
};

const rows = Object.entries(CAPS).flatMap(([vp, bySidebar]) =>
  Object.entries(bySidebar).flatMap(([sb, cap]) =>
    [320, 460, 720, 900].map((stored) => ({
      viewport: Number(vp),
      sidebar: Number(sb),
      stored,
      cap,
    })),
  ),
);

describe("drawerLayout", () => {
  it("keeps the page its preferred 512px", () => {
    expect(PAGE_PREFERRED).toBe(512);
  });

  it.each(rows)(
    "window $viewport, sidebar $sidebar, stored $stored -> cap $cap",
    ({ viewport, sidebar, stored, cap }) => {
      const out = drawerLayout({ viewport, sidebar, stored });
      expect(out.cap).toBe(cap);
      expect(out.width).toBe(Math.min(stored, cap));
      // The rules hold for every row.
      expect(out.width).toBeLessThanOrEqual(stored);
      expect(out.width).toBeGreaterThanOrEqual(320);
      expect(out.width).toBeLessThanOrEqual(viewport - 48);
      if (out.width > 320) {
        expect(viewport - sidebar - out.width).toBeGreaterThanOrEqual(512);
      }
    },
  );

  it("matches the plan's table cells", () => {
    expect(drawerLayout({ viewport: 768, sidebar: 256, stored: 460 }).width).toBe(320);
    expect(drawerLayout({ viewport: 920, sidebar: 56, stored: 900 }).width).toBe(352);
    expect(drawerLayout({ viewport: 1280, sidebar: 256, stored: 460 }).width).toBe(460);
    expect(drawerLayout({ viewport: 1440, sidebar: 56, stored: 720 }).width).toBe(720);
    expect(drawerLayout({ viewport: 1440, sidebar: 56, stored: 900 }).width).toBe(872);
  });

  it("never caps above the drawer's 900 maximum", () => {
    expect(drawerLayout({ viewport: 2560, sidebar: 56, stored: 900 })).toEqual({
      width: 900,
      cap: 900,
    });
  });
});
