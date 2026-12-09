// The ⌘K palette's page list is built from the sidebar, topbar and Settings
// menus, through their own filters. These tests pin that: each role gets only
// pages it may open, org switches hide what the sidebar hides, and a page added
// to either menu reaches the palette without anyone editing it.
import { beforeAll, describe, expect, it } from "vitest";
import { Blocks } from "lucide-react";
import {
  paletteDestinations,
  matchesWords,
  rankPageMatches,
  type PaletteDestination,
} from "./palette-destinations";
import { SIDEBAR_NAV } from "@/components/layouts/nav-config";
import { visibleTopbarNav } from "@/components/layouts/topbar-nav";
import { SETTINGS_NAV_GROUPS, canViewSettings } from "@/lib/rbac/settings-access";
import { canViewPage } from "@/lib/nav/page-access";
import { Permission, RolePermissions, hasPermission } from "@/lib/rbac/permissions";
import { PluginRegistry, PLUGIN_API_VERSION } from "@/lib/plugins/registry";

const ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER", "GUEST", "BILLING_ADMIN"] as const;
type Role = (typeof ROLES)[number];

// A stub plugin, registered once for the whole file (the registry has no
// unregister). It is enabled only where a test lists its slug.
const STUB = "palette-test-stub";
beforeAll(() => {
  PluginRegistry.register({
    apiVersion: PLUGIN_API_VERSION,
    slug: STUB,
    name: "Stub",
    description: "",
    icon: Blocks,
    version: "1.0.0",
    modules: [
      {
        key: "palette-stub",
        label: "Stub Module",
        nav: { type: "leaf", id: "palette-stub", icon: Blocks, label: "Stub Module", href: "/stub-module" },
      },
    ],
  });
});

function forRole(role: Role, org: Parameters<typeof paletteDestinations>[0]["org"] = {}) {
  const permissions = RolePermissions[role];
  return paletteDestinations({
    can: (p) => hasPermission(permissions, p),
    permissions,
    org,
  });
}

const labels = (role: Role, org?: Parameters<typeof forRole>[1]) => forRole(role, org).map((d) => d.label);

const sidebarLeafHrefs = SIDEBAR_NAV.flatMap((e) =>
  e.type === "leaf" ? [e.href] : e.children.map((c) => c.href),
);
const settingsHrefs = SETTINGS_NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));

// Pages no menu links to, with each page's own gate (the check the page itself
// runs, or for the two time pages, the permission every API they load needs).
const INSIDE_PAGES: Record<string, { label: string; gate: (p: bigint) => boolean }> = {
  "/work-items/labels": {
    label: "Work Items › Labels",
    gate: (p) => hasPermission(p, Permission.ITEM_READ),
  },
  "/analytics/reports": {
    label: "Analytics › Reports",
    gate: (p) => canViewPage(p, "/analytics"),
  },
  "/time-tracking/past": {
    label: "Time Tracking › Past timesheets",
    gate: (p) => hasPermission(p, Permission.TIME_READ),
  },
  "/time-tracking/time-off": {
    label: "Time Tracking › Time off",
    gate: (p) => hasPermission(p, Permission.TIME_READ),
  },
};

describe("paletteDestinations", () => {
  it.each(ROLES)("offers %s only pages the role may open", (role) => {
    const permissions = RolePermissions[role];
    const can = (p: bigint) => hasPermission(permissions, p);
    const topbar = new Set(visibleTopbarNav(can).map((t) => t.href ?? t.drawer));
    for (const d of forRole(role)) {
      if (d.group === "settings") {
        expect(canViewSettings({ permissions }, d.href!), d.label).toBe(true);
      } else if (d.drawer !== undefined) {
        expect(topbar.has(d.drawer), d.label).toBe(true);
      } else if (sidebarLeafHrefs.includes(d.href)) {
        expect(canViewPage(permissions, d.href), d.label).toBe(true);
      } else if (d.href in INSIDE_PAGES) {
        expect(INSIDE_PAGES[d.href].gate(permissions), d.label).toBe(true);
      } else if (d.href !== "/feedback") {
        expect(topbar.has(d.href), d.label).toBe(true);
      }
    }
  });

  it.each(ROLES)("offers %s each page linked from inside another page iff the page's gate passes", (role) => {
    const permissions = RolePermissions[role];
    const l = labels(role);
    for (const { label, gate } of Object.values(INSIDE_PAGES)) {
      expect(l.includes(label), `${role}: ${label}`).toBe(gate(permissions));
    }
  });

  it("matches the role table for pages linked from inside another page", () => {
    const inside = (role: Role) => labels(role).filter((x) => Object.values(INSIDE_PAGES).some((p) => p.label === x));
    expect(inside("GUEST")).toEqual(["Work Items › Labels"]);
    expect(inside("BILLING_ADMIN")).toEqual(["Time Tracking › Past timesheets", "Time Tracking › Time off"]);
    expect(inside("MEMBER")).toHaveLength(4);
  });

  it("hides a page linked from inside another page when its parent's module is off or section hidden", () => {
    const off = labels("OWNER", { enabledModules: ["projects"] });
    for (const { label } of Object.values(INSIDE_PAGES)) expect(off, label).not.toContain(label);

    const hidden = labels("OWNER", { navLayout: { hidden: ["time-tracking"] } });
    expect(hidden).not.toContain("Time Tracking › Past timesheets");
    expect(hidden).not.toContain("Time Tracking › Time off");
    expect(hidden).toContain("Work Items › Labels");
  });

  it("gives a member API Keys but not Finance", () => {
    const l = labels("MEMBER");
    expect(l).toContain("Settings › API Keys");
    expect(l).not.toContain("Accounting › Finance");
  });

  it("gives a guest neither API Keys, Finance nor Projects", () => {
    const l = labels("GUEST");
    expect(l).not.toContain("Settings › API Keys");
    expect(l).not.toContain("Accounting › Finance");
    expect(l).not.toContain("Projects");
  });

  it("offers nothing without a current org", () => {
    const permissions = RolePermissions.OWNER;
    expect(paletteDestinations({ can: () => true, permissions, org: undefined })).toEqual([]);
  });

  it("offers an owner every sidebar page and every Settings page", () => {
    const hrefs = forRole("OWNER").map((d) => d.href);
    for (const h of [...sidebarLeafHrefs, ...settingsHrefs]) expect(hrefs, h).toContain(h);
  });

  it("drops modules the org has switched off", () => {
    const l = labels("OWNER", { enabledModules: ["projects"] });
    expect(l).toContain("Projects");
    expect(l.some((x) => x.startsWith("CRM ›"))).toBe(false);
    expect(l.some((x) => x.startsWith("Accounting ›"))).toBe(false);
  });

  it("drops sections an admin has hidden from the sidebar", () => {
    const l = labels("OWNER", { navLayout: { hidden: ["accounting"] } });
    expect(l).toContain("Projects");
    expect(l.some((x) => x.startsWith("Accounting ›"))).toBe(false);
  });

  it("offers a plugin's page only where the plugin is enabled", () => {
    expect(labels("OWNER")).not.toContain("Stub Module");
    expect(labels("OWNER", { enabledPlugins: [STUB] })).toContain("Stub Module");
  });

  it("gives every row a unique key", () => {
    const keys = forRole("OWNER", { enabledPlugins: [STUB] }).map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("matchesWords", () => {
  it("needs every word, in any order, ignoring case", () => {
    expect(matchesWords("Settings › API Keys", "api SETTINGS")).toBe(true);
    expect(matchesWords("Settings › API Keys", "api webhooks")).toBe(false);
    expect(matchesWords("Anything", "  ")).toBe(true);
  });
});

// The plain-text Pages group: Enter opens its top row, so a short fragment from
// the middle of a word must not put a page above the search results.
describe("rankPageMatches", () => {
  const owner = () => forRole("OWNER");
  const ranked = (query: string, list: PaletteDestination[] = owner()) =>
    rankPageMatches(list, query).map((d) => d.label);
  const fixture = (...names: string[]): PaletteDestination[] =>
    names.map((label) => ({ key: label, label, group: "goto", icon: Blocks, href: `/${label}` }));

  it("matches nothing for a fragment from the middle of a word", () => {
    // On the old substring match, "ed" hit Feedback and "art" hit CRM › Partners.
    expect(ranked("ed")).toEqual([]);
    expect(ranked("art")).toEqual([]);
  });

  it("matches a word start, not the same letters inside a word", () => {
    expect(ranked("tim")).toEqual([
      "Time Tracking",
      "Time Tracking › Past timesheets",
      "Time Tracking › Time off",
    ]);
  });

  it("matches several words, each at a word start, in any order", () => {
    expect(ranked("settings api")).toEqual(["Settings › API Keys"]);
    expect(ranked("api keys")).toEqual(["Settings › API Keys"]);
    expect(ranked("keys SETTINGS")).toEqual(["Settings › API Keys"]);
    expect(ranked("ai model")).toEqual(["Settings › AI / Model"]);
  });

  it("splits on symbols as well as spaces, so a name's own punctuation can be typed", () => {
    expect(ranked("ai/model")).toEqual(["Settings › AI / Model"]);
    expect(ranked("roles&access")).toEqual(["Settings › Roles & Access"]);
  });

  it("matches nothing when a typed symbol is not in the name", () => {
    // These split down to "c" and "me"; without the symbol check "c++" would put
    // CRM › Contacts on top, and "@me" Meetings.
    expect(ranked("c++")).toEqual([]);
    expect(ranked("c#")).toEqual([]);
    expect(ranked("@me")).toEqual([]);
    expect(ranked("+++")).toEqual([]);
    expect(ranked("c")).not.toEqual([]);
  });

  it("ranks an exact name first, then a name that starts with the text", () => {
    expect(ranked("org").slice(0, 2)).toEqual(["Org", "Settings › Organization"]);
    expect(ranked("security")).toEqual(["Settings › Security", "Settings › Account security"]);
    expect(ranked("settings")[0]).toBe("Settings");
  });

  it("puts a page linked from inside another page first for its own name", () => {
    expect(ranked("labels")[0]).toBe("Work Items › Labels");
    expect(ranked("reports")[0]).toBe("Analytics › Reports");
    expect(ranked("past timesheets")[0]).toBe("Time Tracking › Past timesheets");
    expect(ranked("time off")[0]).toBe("Time Tracking › Time off");
  });

  it("ranks by the page's own name inside a group", () => {
    // The name after the last "›" counts as the page's name.
    expect(ranked("webhooks", fixture("Webhooks Log", "Settings › Webhooks"))).toEqual([
      "Settings › Webhooks",
      "Webhooks Log",
    ]);
    expect(ranked("feed", fixture("Other › Big Feed", "Settings › Feedback Automation"))).toEqual([
      "Settings › Feedback Automation",
      "Other › Big Feed",
    ]);
  });

  it("keeps the list's own order between equally good matches", () => {
    expect(ranked("import")).toEqual(["Accounting › Import", "Settings › Import"]);
    expect(ranked("bo", fixture("Boards", "Bob", "Books"))).toEqual(["Boards", "Bob", "Books"]);
  });

  it("ignores case and extra spaces, and matches nothing for an empty query", () => {
    expect(ranked("  TIME   tracking ")).toEqual([
      "Time Tracking",
      "Time Tracking › Past timesheets",
      "Time Tracking › Time off",
    ]);
    expect(ranked("   ")).toEqual([]);
  });
});
