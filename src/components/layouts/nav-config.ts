import {
  LayoutDashboard,
  Settings,
  BarChart3,
  Clock,
  DollarSign,
  Briefcase,
  FolderKanban,
  FolderOpen,
  ListChecks,
  Activity,
  Handshake,
  Package,
  FileSignature,
  Landmark,
  Receipt,
  CreditCard,
  Wallet,
  Percent,
  BookOpen,
  type LucideIcon,
  Upload,
  Inbox,
  Gauge,
  CalendarClock,
} from "lucide-react";
import { Permission } from "@/lib/rbac/permissions";

/**
 * Single source of truth for the sidebar information architecture.
 *
 * Every gated item declares the permission(s) that make it visible. An item
 * with `anyOf` is shown when the user holds AT LEAST ONE of the listed
 * permissions; an item with no permission is always visible (Overview,
 * Settings). Items the user can't access are removed from the tree entirely
 * (not disabled) — see app-sidebar.tsx.
 *
 * `href` is the org-relative path (the org slug is prefixed at render time).
 */

export interface NavLeaf {
  type: "leaf";
  /** Stable id used for admin reordering + active-state keys. */
  id: string;
  icon: LucideIcon;
  label: string;
  /** Org-relative path, e.g. "/projects". "" is the org overview root. */
  href: string;
  /** Visible only if the user holds at least one of these permissions. */
  anyOf?: bigint[];
  /** Set (by composeSidebarNav, never by hand) on entries a plugin contributes.
   *  Plugin entries are governed by applyPluginEnablement (fail-closed), NOT by
   *  the fail-open module entitlements — see applyEntitlements. */
  pluginSlug?: string;
}

export interface NavGroupDef {
  type: "group";
  id: string;
  icon: LucideIcon;
  label: string;
  children: NavLeaf[];
  /**
   * A group is shown when the user can see at least one child. This is derived,
   * not declared, so a group never out-grants its members.
   */
  /** See NavLeaf.pluginSlug. */
  pluginSlug?: string;
}

export type NavEntry = NavLeaf | NavGroupDef;

/**
 * Top-level sidebar IA. Notes / Chat / Team / Meetings live in the topbar, the
 * COSMOS Agent is a floating bubble, and Feedback is a topbar affordance — so
 * none of them appear here.
 */
export const SIDEBAR_NAV: NavEntry[] = [
  {
    type: "leaf",
    id: "overview",
    icon: LayoutDashboard,
    label: "Overview",
    href: "",
  },
  {
    type: "leaf",
    id: "inbox",
    icon: Inbox,
    label: "Inbox",
    href: "/inbox",
    anyOf: [Permission.NOTIFICATION_READ],
  },
  {
    type: "leaf",
    id: "projects",
    icon: FolderKanban,
    label: "Projects",
    href: "/projects",
    anyOf: [Permission.PROJECT_READ],
  },
  {
    // Labelled "Work Items" since 2.544.0 -- the models (WorkItem,
    // WorkItemType), the API (/work-items) and the components all said so
    // already; the sidebar was the last place still calling them issues.
    //
    // The `id` deliberately does NOT follow the label. It is persisted: it is
    // the module key in `Organization.settings.enabledModules` (see
    // entitlements/modules.ts, where module keys ARE nav ids) and the key an
    // admin's custom nav order/hidden list is written against. Renaming it
    // would drop this entry for every org that has ever customised its nav or
    // holds an entitlement allowlist -- a silent loss of a page, with no
    // migration to point at. The label is what anyone actually reads.
    type: "leaf",
    id: "issues",
    icon: ListChecks,
    label: "Work Items",
    href: "/work-items",
    anyOf: [Permission.ITEM_READ],
  },
  {
    type: "leaf",
    id: "activity",
    icon: Activity,
    label: "Activity",
    href: "/activity",
    anyOf: [Permission.ITEM_READ],
  },
  {
    // Cosmo's scheduled checks (duplicates, stale items). Needs Cosmo itself;
    // the page and its API also require ITEM_READ.
    type: "leaf",
    id: "cosmo-routines",
    icon: CalendarClock,
    label: "Routines",
    href: "/assistant/routines",
    anyOf: [Permission.CHAT_USE],
  },
  {
    type: "leaf",
    id: "time-tracking",
    icon: Clock,
    label: "Time Tracking",
    href: "/time-tracking",
    anyOf: [Permission.TIME_READ],
  },
  {
    type: "leaf",
    id: "files",
    icon: FolderOpen,
    label: "Files",
    href: "/files",
    anyOf: [Permission.ORG_READ],
  },
  {
    type: "group",
    id: "crm",
    icon: Briefcase,
    label: "CRM",
    children: [
      {
        type: "leaf",
        id: "crm-contacts",
        icon: Briefcase,
        label: "Contacts",
        href: "/crm",
        anyOf: [Permission.CRM_READ],
      },
      {
        type: "leaf",
        id: "crm-partners",
        icon: Handshake,
        label: "Partners",
        href: "/partners",
        anyOf: [Permission.CRM_READ],
      },
      {
        type: "leaf",
        id: "crm-products",
        icon: Package,
        label: "Products",
        href: "/products",
        anyOf: [Permission.CRM_READ],
      },
      {
        type: "leaf",
        id: "crm-contracts",
        icon: FileSignature,
        label: "Contracts",
        href: "/contracts",
        anyOf: [Permission.CRM_READ],
      },
    ],
  },
  {
    // Every child's URL mirrors its breadcrumb trail:
    // /{orgSlug}/accounting/{page}. The section used to live under /finance/*,
    // which put a group called "Accounting" in front of pages called
    // /finance/… and produced TWO "Accounting" crumbs (the group, plus a
    // /finance/accounting ledger page). The ledger is now a set of tabs on the
    // Finance page, so "Accounting" appears exactly once. Old paths still
    // resolve — see src/lib/nav/legacy-redirects.ts.
    type: "group",
    id: "accounting",
    icon: BookOpen,
    label: "Accounting",
    children: [
      {
        type: "leaf",
        id: "acct-finance",
        icon: DollarSign,
        label: "Finance",
        href: "/accounting/finance",
        // Also visible to ACCOUNTING_READ: the chart of accounts, journal and
        // financial statements are tabs on this page now, so it is the only
        // way in to them.
        anyOf: [Permission.FINANCE_READ, Permission.ACCOUNTING_READ],
      },
      {
        type: "leaf",
        id: "acct-import",
        icon: Upload,
        label: "Import",
        href: "/accounting/import",
        // MANAGE, not READ: a preview reads every account balance in the org,
        // which is not something a viewer should reach by asking nicely.
        anyOf: [Permission.ACCOUNTING_MANAGE],
      },
      {
        type: "leaf",
        id: "acct-banking",
        icon: Landmark,
        label: "Banking",
        href: "/accounting/banking",
        anyOf: [Permission.FINANCE_READ, Permission.ACCOUNTING_READ],
      },
      {
        type: "leaf",
        id: "acct-payroll",
        icon: Wallet,
        label: "Payroll",
        href: "/accounting/payroll",
        anyOf: [Permission.FINANCE_READ, Permission.ACCOUNTING_READ],
      },
      {
        type: "leaf",
        id: "acct-tax",
        icon: Percent,
        label: "Tax",
        href: "/accounting/tax",
        anyOf: [Permission.FINANCE_READ, Permission.ACCOUNTING_READ],
      },
      {
        // Moved out of the CRM group: an invoice is an accounting artifact and
        // it lives at /accounting/invoices, so CRM was both the wrong label
        // and the wrong URL prefix.
        type: "leaf",
        id: "acct-invoices",
        icon: Receipt,
        label: "Invoices",
        href: "/accounting/invoices",
        anyOf: [Permission.FINANCE_READ, Permission.ACCOUNTING_READ],
      },
      {
        type: "leaf",
        id: "acct-bills",
        icon: CreditCard,
        label: "Bills",
        href: "/accounting/bills",
        anyOf: [Permission.FINANCE_READ, Permission.ACCOUNTING_READ],
      },
    ],
  },
  {
    type: "leaf",
    id: "analytics",
    icon: BarChart3,
    label: "Analytics",
    href: "/analytics",
    anyOf: [Permission.ANALYTICS_READ],
  },
  {
    // Portfolio (was Program Management, USMCPO-60): projects, people's
    // allocation, and schedule, risk and delivery across the org, scoped by a
    // project picker on the page rather than by a URL segment.
    //
    // This replaces the org-wide PM Dashboard roll-up that lived at
    // /pm-dashboard (and the page's old address /program-management), and is where the per-project PM Dashboard tab is headed
    // -- that tab is no longer offered on new projects (see
    // lib/project-features.ts) but still renders for projects that already
    // have it, so nothing disappears mid-migration.
    //
    // `id` stays "pm-dashboard" for the same reason the Work Items entry keeps
    // "issues": it is the key an admin's nav order/hidden list is written
    // against in Organization.settings, and renaming it would silently drop
    // the entry for anyone who has customised their sidebar.
    //
    // ANALYTICS_READ, as before -- this is portfolio reporting. Contract money
    // on the page (CLIN burn, change-request cost impact) is gated separately
    // inside it on FINANCE_READ / ACCOUNTING_READ: reading that a program has
    // slipped is a different question from reading what it is worth.
    type: "leaf",
    id: "pm-dashboard",
    icon: Gauge,
    label: "Portfolio",
    href: "/portfolio",
    anyOf: [Permission.ANALYTICS_READ],
  },
  {
    type: "leaf",
    id: "settings",
    icon: Settings,
    label: "Settings",
    href: "/settings",
  },
];

/**
 * Top-level entries surfaced to the admin nav-customization UI (item 12):
 * id + display label + whether it's a group. Overview and Settings are
 * intentionally NOT reorderable/hideable — they're the fixed anchors of the IA.
 */
export const FIXED_NAV_IDS = ["overview", "settings"] as const;

export function topLevelNavMeta(): {
  id: string;
  label: string;
  isGroup: boolean;
  fixed: boolean;
}[] {
  return SIDEBAR_NAV.map((e) => ({
    id: e.id,
    label: e.label,
    isGroup: e.type === "group",
    fixed: (FIXED_NAV_IDS as readonly string[]).includes(e.id),
  }));
}

/** True when the user (permission mask) may see this leaf. */
export function canSeeLeaf(
  leaf: NavLeaf,
  can: (p: bigint) => boolean,
): boolean {
  if (!leaf.anyOf || leaf.anyOf.length === 0) return true;
  return leaf.anyOf.some((p) => can(p));
}

/**
 * Filter the IA down to what the user may see. Groups with no visible children
 * are dropped. Returns leaves and groups (groups always carry >=1 child).
 */
export function visibleNav(
  entries: NavEntry[],
  can: (p: bigint) => boolean,
): NavEntry[] {
  const out: NavEntry[] = [];
  for (const entry of entries) {
    if (entry.type === "leaf") {
      if (canSeeLeaf(entry, can)) out.push(entry);
    } else {
      const kids = entry.children.filter((c) => canSeeLeaf(c, can));
      if (kids.length > 0) out.push({ ...entry, children: kids });
    }
  }
  return out;
}

/**
 * Apply an admin-defined order + visibility map (from Organization.settings)
 * to the top-level entries. Unknown ids in `order` are ignored; entries absent
 * from `order` keep their default position (appended in declaration order).
 * `hidden` ids are removed. Settings only constrain — they never reveal an
 * item the user lacks permission for (that filtering happens first).
 */
export function applyAdminLayout(
  entries: NavEntry[],
  cfg: { order?: string[]; hidden?: string[] } | undefined,
): NavEntry[] {
  if (!cfg) return entries;
  const hidden = new Set(cfg.hidden ?? []);
  const visible = entries.filter((e) => !hidden.has(e.id));
  if (!cfg.order || cfg.order.length === 0) return visible;
  const orderIndex = new Map(cfg.order.map((id, i) => [id, i]));
  return [...visible].sort((a, b) => {
    const ai = orderIndex.has(a.id)
      ? orderIndex.get(a.id)!
      : Number.MAX_SAFE_INTEGER;
    const bi = orderIndex.has(b.id)
      ? orderIndex.get(b.id)!
      : Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
}

/**
 * Entitlement filter (module/sector entitlement enforcement): drop top-level entries
 * whose module is not enabled for the tenant. Module keys === top-level nav ids;
 * the FIXED anchors (overview, settings) are always kept. `enabledModules === null`
 * means "all modules enabled" (the default), so this is a no-op for existing tenants.
 */
export function applyEntitlements(
  entries: NavEntry[],
  enabledModules: string[] | null,
): NavEntry[] {
  if (enabledModules === null) return entries;
  const allowed = new Set(enabledModules);
  return entries.filter(
    (e) =>
      (FIXED_NAV_IDS as readonly string[]).includes(e.id) ||
      // Plugin-contributed entries pass through: they are governed by the
      // fail-closed plugin axis (applyPluginEnablement), not the module
      // allowlist — an org with a restricted allowlist must not need it
      // edited to see a plugin it explicitly enabled.
      e.pluginSlug !== undefined ||
      allowed.has(e.id),
  );
}

/**
 * Plugin-enablement filter — the FAIL-CLOSED counterpart of applyEntitlements.
 * Drops every plugin-tagged entry whose plugin is not explicitly enabled for
 * the org. Entries without a pluginSlug (the core IA) pass through untouched.
 */
export function applyPluginEnablement(
  entries: NavEntry[],
  enabledPluginSlugs: ReadonlySet<string>,
): NavEntry[] {
  return entries.filter(
    (e) => e.pluginSlug === undefined || enabledPluginSlugs.has(e.pluginSlug),
  );
}
