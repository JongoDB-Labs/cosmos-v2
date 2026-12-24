"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCrumbTail } from "@/lib/navigation/crumb-tail-store";

export type Crumb = { label: string; href: string };

/**
 * `labels` maps exact hrefs to tab names; the Team layout header publishes it
 * (USMCPO-98). On a project page it names, the trail is org › Projects › key ›
 * that name. Everything else is built from the URL as before.
 */
export function buildCrumbs(
  pathname: string,
  orgs: { slug: string; name: string }[],
  labels?: Record<string, string>,
): Crumb[] {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return [];

  const tabName = labels?.[pathname];
  if (tabName && segments[1] === "projects" && segments.length >= 4) {
    const head = buildCrumbs("/" + segments.slice(0, 3).join("/"), orgs);
    return [...head, { label: tabName, href: pathname }];
  }

  const orgSlug = segments[0];
  const org = orgs.find((o) => o.slug === orgSlug);
  const crumbs: Crumb[] = [{ label: org?.name ?? orgSlug, href: `/${orgSlug}` }];

  for (let i = 1; i < segments.length; i++) {
    const label = titleCase(segments[i]);
    if (!label) continue;
    const href = "/" + segments.slice(0, i + 1).join("/");
    crumbs.push({ label, href });
  }
  return crumbs;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Slugs whose canonical casing isn't recoverable by naive title-casing
// (acronyms, mixed-case, punctuation). Keeps the breadcrumb in sync with the
// page title (e.g. "CRM", not "Crm").
//
// A board's URL segment is its slug, derived from its NAME by `slugify` —
// lowercased with every non-alphanumeric run collapsed to "-". Title-casing
// that back cannot recover an acronym or a bracket, so every built-in board
// whose name contains one needs an entry here. `breadcrumbs.test.tsx` derives
// the expected set from the built-in template list, so adding a board named
// with an acronym fails there until it is added below.
//
// User-renamed boards are out of reach by construction: their names are
// arbitrary, so the breadcrumb title-cases them and that is the best available.
const LABEL_OVERRIDES: Record<string, string> = {
  crm: "CRM",
  okrs: "OKRs",
  kpis: "KPIs",
  "mcp-servers": "MCP Servers",
  "pm-dashboard": "PM Dashboard",
  // Built-in boards, core set.
  "okr-view": "OKR View",
  "sprint-review-retro": "Sprint Review / Retro",
  "raid-log": "RAID Log",
  "rfi-tracker": "RFI Tracker",
  "timeline-gantt": "Timeline / Gantt",
  "program-board-safe": "Program Board (SAFe)",
  // Built-in boards, sector packs.
  "attendee-crm": "Attendee CRM",
  "bom-table": "BOM Table",
  "sla-dashboard": "SLA Dashboard",
  "quality-ncr-tracker": "Quality NCR Tracker",
  "on-call-rotation": "On-Call Rotation",
  "run-of-show-timeline": "Run-of-Show Timeline",
  "work-order-kanban": "Work-Order Kanban",
  "risk-contingency": "Risk + Contingency",
};

function titleCase(segment: string): string {
  if (UUID_RE.test(segment)) return "";
  const override = LABEL_OVERRIDES[segment.toLowerCase()];
  if (override) return override;
  return segment
    .split("-")
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(" ");
}

export function Breadcrumbs({
  orgs,
}: {
  orgs: { slug: string; name: string }[];
}) {
  const pathname = usePathname();
  const labels = useCrumbTail((s) => s.tail?.labels);
  const crumbs = buildCrumbs(pathname, orgs, labels);
  if (crumbs.length === 0) return null;

  return (
    <nav
      aria-label="Breadcrumb"
      className="flex min-w-0 items-center gap-1 text-sm"
    >
      {crumbs.map((c, i) => {
        const isLast = i === crumbs.length - 1;
        return (
          <span
            key={c.href}
            // On phones the full trail wraps and collides with the topbar
            // icons, so collapse to just the current page (the bottom nav +
            // hamburger provide navigation there); show the full trail at sm+.
            className={cn(
              "flex items-center gap-1",
              isLast ? "min-w-0" : "hidden sm:flex",
            )}
          >
            {i > 0 && (
              <ChevronRight
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]",
                  isLast && "hidden sm:block",
                )}
              />
            )}
            {isLast ? (
              <span className="truncate font-medium">{c.label}</span>
            ) : (
              <Link
                href={c.href}
                className="whitespace-nowrap text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                {c.label}
              </Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}
