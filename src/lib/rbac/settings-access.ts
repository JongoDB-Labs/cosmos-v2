import type { LucideIcon } from "lucide-react";
import {
  Blocks,
  Bot,
  Building2,
  Cpu,
  Gavel,
  KeyRound,
  LayoutGrid,
  ListFilter,
  PanelsTopLeft,
  Plug,
  Upload,
  Puzzle,
  ScrollText,
  Server,
  Shield,
  ShieldCheck,
  ShieldEllipsis,
  SlidersHorizontal,
  Sparkles,
  Tag,
  User,
  UserCog,
  Wand2,
  Webhook,
} from "lucide-react";
import { Permission, hasPermission } from "./permissions";
import type { AuthContext } from "./check";

export type SettingsAccess = {
  /** Permission(s) to VIEW the page (and see it in the nav). null = personal/always. Array = any-of. */
  view: bigint | bigint[] | null;
  /** Permission to MANAGE/edit, when stricter than view. */
  manage?: bigint;
};

/** Source of truth: route href -> access. Keep in sync with SETTINGS_NAV_GROUPS. */
export const SETTINGS_ACCESS: Record<string, SettingsAccess> = {
  "/settings": { view: null },
  "/settings/profile": { view: null },
  "/settings/preferences": { view: null },
  "/settings/account-security": { view: null },
  "/settings/organization": { view: [Permission.ORG_UPDATE, Permission.THEME_MANAGE, Permission.ORG_DELETE] },
  "/settings/roles": { view: Permission.ORG_MANAGE_MEMBERS },
  "/settings/ai": { view: Permission.ORG_MANAGE_SETTINGS },
  "/settings/feedback-automation": { view: Permission.ORG_UPDATE },
  "/settings/agent-policy": { view: Permission.AGENT_POLICY_MANAGE },
  "/settings/agent-governance": { view: Permission.SECURITY_MANAGE },
  "/settings/mcp-servers": { view: Permission.MCP_MANAGE },
  // Everyone sees and ends the apps they connected; SECURITY_MANAGE also sees
  // everyone's and decides whether apps may connect at all.
  "/settings/connected-apps": { view: null, manage: Permission.SECURITY_MANAGE },
  "/settings/plugins": { view: Permission.PLUGIN_MANAGE },
  "/settings/runtime-config": { view: Permission.INTEGRATION_MANAGE },
  "/settings/integrations": { view: Permission.INTEGRATION_MANAGE },
  "/settings/webhooks": { view: Permission.WEBHOOK_MANAGE },
  // Anyone who may make their own keys sees the page; API_KEY_MANAGE also sees
  // and revokes everyone's (lib/auth/api-key-policy.ts).
  "/settings/api-keys": { view: [Permission.API_KEY_CREATE, Permission.API_KEY_MANAGE], manage: Permission.API_KEY_MANAGE },
  "/settings/templates": { view: Permission.TEMPLATE_READ, manage: Permission.TEMPLATE_MANAGE },
  "/settings/custom-fields": { view: Permission.CUSTOM_FIELD_MANAGE },
  "/settings/classifications": { view: Permission.CLASSIFICATION_READ, manage: Permission.CLASSIFICATION_MANAGE },
  "/settings/compliance": { view: Permission.COMPLIANCE_READ, manage: Permission.COMPLIANCE_MANAGE },
  "/settings/navigation": { view: Permission.ORG_UPDATE },
  "/settings/import": { view: Permission.ORG_IMPORT },
  "/settings/security": { view: Permission.SECURITY_MANAGE },
  "/settings/audit-logs": { view: Permission.AUDIT_LOG_READ },
};

export function canViewSettings(ctx: Pick<AuthContext, "permissions">, href: string): boolean {
  const access = SETTINGS_ACCESS[href];
  // Unknown route = not registered in the matrix = fail closed (deny), so a
  // typo'd or unregistered settings href surfaces as NoAccess rather than a
  // silent access gap.
  if (!access) return false;
  if (access.view === null) return true; // personal / always-visible route
  const req = Array.isArray(access.view) ? access.view : [access.view];
  return req.some((p) => hasPermission(ctx.permissions, p));
}

export type SettingsNavItem = { icon: LucideIcon; label: string; href: string };
export type SettingsNavGroup = { label: string; items: SettingsNavItem[] };

// Nav data + icons are co-located with the access matrix intentionally: keeping
// them in the same file enforces the invariant that every nav href has an access
// entry, so the two can't drift apart.
/** The grouped, audience-first nav. Phase 2 renders this filtered by canViewSettings. */
export const SETTINGS_NAV_GROUPS: SettingsNavGroup[] = [
  { label: "Account", items: [
    { icon: User, label: "Profile", href: "/settings/profile" },
    { icon: SlidersHorizontal, label: "Preferences", href: "/settings/preferences" },
    { icon: KeyRound, label: "Account security", href: "/settings/account-security" },
    { icon: Plug, label: "Connected Apps", href: "/settings/connected-apps" },
  ]},
  { label: "Organization", items: [
    { icon: Building2, label: "Organization", href: "/settings/organization" },
    { icon: UserCog, label: "Roles & Access", href: "/settings/roles" },
    { icon: PanelsTopLeft, label: "Navigation", href: "/settings/navigation" },
    { icon: Upload, label: "Import", href: "/settings/import" },
  ]},
  { label: "AI & Integrations", items: [
    { icon: Sparkles, label: "AI / Model", href: "/settings/ai" },
    { icon: Bot, label: "Agent Policy", href: "/settings/agent-policy" },
    { icon: Gavel, label: "Agent Governance", href: "/settings/agent-governance" },
    { icon: Server, label: "MCP Servers", href: "/settings/mcp-servers" },
    { icon: Cpu, label: "Runtime Config", href: "/settings/runtime-config" },
    { icon: Blocks, label: "Plugins", href: "/settings/plugins" },
    { icon: Wand2, label: "Feedback Automation", href: "/settings/feedback-automation" },
    { icon: Puzzle, label: "Integrations", href: "/settings/integrations" },
    { icon: Webhook, label: "Webhooks", href: "/settings/webhooks" },
    { icon: ShieldEllipsis, label: "API Keys", href: "/settings/api-keys" },
  ]},
  { label: "Workspace & Data", items: [
    { icon: LayoutGrid, label: "Templates", href: "/settings/templates" },
    { icon: ListFilter, label: "Custom Fields", href: "/settings/custom-fields" },
    { icon: Tag, label: "Classifications", href: "/settings/classifications" },
  ]},
  { label: "Security & Compliance", items: [
    { icon: Shield, label: "Security", href: "/settings/security" },
    { icon: ShieldCheck, label: "Compliance", href: "/settings/compliance" },
    { icon: ScrollText, label: "Audit Logs", href: "/settings/audit-logs" },
  ]},
];
