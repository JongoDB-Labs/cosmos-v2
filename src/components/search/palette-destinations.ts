import {
  CalendarOff,
  FileBarChart,
  History,
  MessageSquarePlus,
  Tag,
  type LucideIcon,
} from "lucide-react";
import type { DrawerTool } from "@/components/drawers/drawer-provider";
import {
  visibleSidebarNav,
  type SidebarOrgSettings,
} from "@/components/layouts/nav-plugins";
import { visibleTopbarNav } from "@/components/layouts/topbar-nav";
import {
  SETTINGS_NAV_GROUPS,
  canViewSettings,
} from "@/lib/rbac/settings-access";

/**
 * One place the ⌘K palette jumps to: a page (org-relative `href`, "" is the
 * org overview) or a docked drawer (Chat has no page, only its drawer).
 */
export type PaletteDestination = {
  key: string;
  label: string;
  group: "goto" | "settings";
  icon: LucideIcon;
} & ({ href: string; drawer?: undefined } | { href?: undefined; drawer: DrawerTool });

/**
 * Pages no menu links to (some are reachable only from a button inside
 * another page, Reports from nowhere but its URL), keyed by the id of the
 * sidebar entry they belong under. Each one is offered exactly when its parent
 * is, so it follows the parent's permission, module switch and hidden-section
 * setting. That permission is the page's own gate: Labels checks ITEM_READ,
 * Reports ANALYTICS_READ (as Work Items and Analytics do). Past timesheets and
 * Time off check nothing themselves, but every API they load needs TIME_READ,
 * the same rule the palette already uses for Time Tracking.
 */
const PAGES_INSIDE: Record<string, { label: string; href: string; icon: LucideIcon }[]> = {
  issues: [{ label: "Labels", href: "/work-items/labels", icon: Tag }],
  analytics: [{ label: "Reports", href: "/analytics/reports", icon: FileBarChart }],
  "time-tracking": [
    { label: "Past timesheets", href: "/time-tracking/past", icon: History },
    { label: "Time off", href: "/time-tracking/time-off", icon: CalendarOff },
  ],
};

/**
 * Every page the palette offers, built from the same lists and filters the
 * sidebar, the topbar and the Settings menu use. A page appears here exactly
 * when the person would see it in one of those menus, plus a few pages linked
 * only from inside another page (`PAGES_INSIDE`), which appear exactly when
 * that page does. So the palette can't fall behind the menus or offer a page
 * that only shows a no-access screen.
 *
 * Without a current org (/admin, /onboarding) there is nothing to jump to, and
 * the permissions there are only a VIEWER fallback, so the list is empty.
 */
export function paletteDestinations({
  can,
  permissions,
  org,
}: {
  can: (p: bigint) => boolean;
  permissions: bigint;
  org: SidebarOrgSettings | undefined;
}): PaletteDestination[] {
  if (!org) return [];

  const out: PaletteDestination[] = [];

  for (const entry of visibleSidebarNav(can, org)) {
    if (entry.type === "leaf") {
      out.push({
        key: `goto:${entry.href}`,
        label: entry.label,
        group: "goto",
        icon: entry.icon,
        href: entry.href,
      });
      for (const page of PAGES_INSIDE[entry.id] ?? []) {
        out.push({
          key: `goto:${page.href}`,
          label: `${entry.label} › ${page.label}`,
          group: "goto",
          icon: page.icon,
          href: page.href,
        });
      }
    } else {
      for (const leaf of entry.children) {
        out.push({
          key: `goto:${leaf.href}`,
          label: `${entry.label} › ${leaf.label}`,
          group: "goto",
          icon: leaf.icon,
          href: leaf.href,
        });
      }
    }
  }

  for (const item of visibleTopbarNav(can)) {
    // Meetings and Notes have pages, so the palette goes there (as it always
    // has); Chat has only its drawer.
    if (item.href !== undefined) {
      out.push({ key: `goto:${item.href}`, label: item.label, group: "goto", icon: item.icon, href: item.href });
    } else if (item.drawer !== undefined) {
      out.push({ key: `goto:${item.drawer}`, label: item.label, group: "goto", icon: item.icon, drawer: item.drawer });
    }
  }

  out.push({ key: "goto:/feedback", label: "Feedback", group: "goto", icon: MessageSquarePlus, href: "/feedback" });

  for (const group of SETTINGS_NAV_GROUPS) {
    for (const item of group.items) {
      if (!canViewSettings({ permissions }, item.href)) continue;
      out.push({
        key: `settings:${item.href}`,
        label: `Settings › ${item.label}`,
        group: "settings",
        icon: item.icon,
        href: item.href,
      });
    }
  }

  const seen = new Set<string>();
  return out.filter((d) => (seen.has(d.key) ? false : (seen.add(d.key), true)));
}

/**
 * Word-by-word match for the ">" actions view: every word typed must appear
 * somewhere in the label, ignoring case, so "settings api" finds
 * "Settings › API Keys". An empty query matches everything. The plain-text
 * Pages group uses the stricter `rankPageMatches` instead.
 */
export function matchesWords(label: string, query: string): boolean {
  const typed = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = label.toLowerCase();
  return typed.every((w) => hay.includes(w));
}

/** Lowercase words of a text, split on anything that is not a letter or digit. */
function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * The pages to show above the search results for plain text (no ">"), best
 * first. Enter opens the top one, so a page must earn its place: every word
 * typed has to start a word of the label ("settings api" finds
 * "Settings › API Keys", "tim" finds "Time Tracking"), and a fragment from the
 * middle of a word ("ed", "art") matches nothing, leaving Enter to the first
 * search result. Order: exact name, then names that start with what was typed,
 * then the other matches; ties keep the list's own order.
 */
export function rankPageMatches(
  destinations: PaletteDestination[],
  query: string,
): PaletteDestination[] {
  const q = words(query);
  if (q.length === 0) return [];
  const typed = q.join(" ");
  // Symbols typed must be in the name too, so "c++" or "#5" (which split down
  // to "c" and "5") don't put an unrelated page on top, while "ai/model" still
  // finds "AI / Model".
  const symbols = [...new Set(query.toLowerCase().replace(/[\p{L}\p{N}\s]+/gu, ""))];

  const rank = (label: string): number | null => {
    const lower = label.toLowerCase();
    if (!symbols.every((c) => lower.includes(c))) return null;
    const all = words(label);
    if (!q.every((w) => all.some((lw) => lw.startsWith(w)))) return null;
    const segments = label.split("›");
    const names = [all.join(" "), words(segments[segments.length - 1]).join(" ")];
    if (names.includes(typed)) return 0;
    if (names.some((n) => n.startsWith(typed))) return 1;
    return 2;
  };

  return destinations
    .map((d, i) => ({ d, i, r: rank(d.label) }))
    .filter((x): x is { d: PaletteDestination; i: number; r: number } => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.d);
}
