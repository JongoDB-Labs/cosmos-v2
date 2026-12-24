// The Portfolio page's view switch and link builder. The file name is from when
// the page was Program Management (not renamed, to keep the diff small).
import Link from "next/link";
import { cn } from "@/lib/utils";

export type PortfolioView = "projects" | "people" | "overview" | "calendar";

/** The view a link with no `?view=` opens (Noa, 21 Dec: Projects). The one
 *  place the default is written, so the parser and the link builder agree. */
export const DEFAULT_VIEW: PortfolioView = "projects";

const VIEWS: readonly PortfolioView[] = ["projects", "people", "overview", "calendar"];

/** `?view=` to a view. Anything unknown is the default view, so an old or
 *  mistyped link still opens the page. */
export function parsePortfolioView(raw: unknown): PortfolioView {
  return typeof raw === "string" && (VIEWS as readonly string[]).includes(raw)
    ? (raw as PortfolioView)
    : DEFAULT_VIEW;
}

/**
 * The page's address for one view and scope. The one place it is built, so the
 * switch, the project picker and the redirects cannot disagree about it.
 *
 * `view` is left out only for the default view. `explicitView` writes it even
 * then: the outside dashboard's redirect must land on Overview whatever the
 * default is.
 */
export function portfolioHref(
  orgSlug: string,
  view: PortfolioView,
  projectKey: string | null,
  opts: { explicitView?: boolean } = {},
): string {
  const q = new URLSearchParams();
  if (projectKey) q.set("project", projectKey);
  if (view !== DEFAULT_VIEW || opts.explicitView) q.set("view", view);
  const s = q.toString();
  return `/${encodeURIComponent(orgSlug)}/portfolio${s ? `?${s}` : ""}`;
}

/**
 * Projects, People, Overview or Calendar. Links rather than buttons: each view
 * is its own address, so it can be bookmarked, opened in a new tab and sent to
 * someone, and the browser's Back goes where people expect.
 *
 * It keeps the project that is picked, so switching views does not throw away
 * the scope the reader just chose.
 */
export function PortfolioViews({
  orgSlug,
  view,
  projectKey,
}: {
  orgSlug: string;
  view: PortfolioView;
  projectKey: string | null;
}) {
  const items: { key: PortfolioView; label: string }[] = [
    { key: "projects", label: "Projects" },
    { key: "people", label: "People" },
    { key: "overview", label: "Overview" },
    { key: "calendar", label: "Calendar" },
  ];
  return (
    <nav aria-label="Portfolio views" className="flex items-center gap-0.5 rounded-md border p-0.5">
      {items.map((i) => (
        <Link
          key={i.key}
          href={portfolioHref(orgSlug, i.key, projectKey)}
          aria-current={i.key === view ? "page" : undefined}
          className={cn(
            "rounded px-2.5 py-1 text-sm font-medium transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            i.key === view
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
