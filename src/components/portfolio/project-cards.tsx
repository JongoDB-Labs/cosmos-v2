import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { formatDateShortStable } from "@/lib/format/stable-date";
import type { PortfolioCard } from "@/lib/pm/portfolio-types";
import type { SprintHealth } from "@/lib/pm/portfolio-health";

/**
 * The Portfolio page's Projects view (USMCPO-60): one card per project in
 * scope, with its PI, current sprint, item counts and people load. Health
 * chips always carry text, so colour is never the only signal.
 */
const HEALTH: Record<SprintHealth, { label: string; variant: BadgeVariant }> = {
  on_track: { label: "On track", variant: "done" },
  behind: { label: "Behind", variant: "progress" },
  ended: { label: "Ended", variant: "blocked" },
  not_started: { label: "Not started", variant: "neutral" },
  empty: { label: "No items", variant: "neutral" },
};

export function ProjectCards({ orgSlug, cards }: { orgSlug: string; cards: PortfolioCard[] }) {
  if (cards.length === 0) {
    return <EmptyState title="No projects to show" description="There are no projects here you can see." />;
  }
  return (
    <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Projects">
      {cards.map((c) => (
        <li
          key={c.key}
          data-testid={`portfolio-card-${c.key}`}
          className="flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5"
        >
          <div className="flex items-center gap-2">
            <Link
              href={`/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(c.key)}`}
              className="min-w-0 flex-1 truncate font-medium hover:underline"
            >
              {c.name}
            </Link>
            <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">{c.key}</span>
          </div>

          <SprintBlock card={c} />

          <dl className="grid grid-cols-4 gap-2 text-center text-xs">
            <Count label="Open" value={c.counts.open} />
            <Count label="In progress" value={c.counts.inProgress} />
            <Count label="Done" value={c.counts.done} />
            <Count label="Overdue" value={c.counts.overdue} danger={c.counts.overdue > 0} />
          </dl>

          <p className="text-sm text-[var(--text-muted)]">
            {c.load.people} {c.load.people === 1 ? "person" : "people"} · {c.load.fte.toFixed(1)} FTE
            {c.load.notSet > 0 && <> · {c.load.notSet} not set</>}
            {c.load.over > 0 && (
              <span className="ml-1 inline-flex items-center gap-1 font-medium" style={{ color: "var(--danger, #dc2626)" }}>
                · <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                {c.load.over} over 100%
              </span>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

function SprintBlock({ card }: { card: PortfolioCard }) {
  if (!card.sprintAccess) {
    return <p className="text-sm text-[var(--text-muted)]">Sprint data not available to you</p>;
  }
  const { pi, sprint } = card;
  const health = sprint ? HEALTH[sprint.health] : null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>
        <span className="text-[var(--text-muted)]">PI: </span>
        {pi ? (
          <>
            {pi.name}{" "}
            <span className="text-[var(--text-muted)]">
              ({formatDateShortStable(pi.startDate)} – {formatDateShortStable(pi.endDate)})
            </span>
            {pi.moreActive > 0 && (
              <span className="text-[var(--text-muted)]">
                {" "}
                +{pi.moreActive} more active {pi.moreActive === 1 ? "PI" : "PIs"}
              </span>
            )}
          </>
        ) : (
          <span className="text-[var(--text-muted)]">No active PI</span>
        )}
      </p>
      {sprint ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{sprint.name}</span>
          {sprint.day != null && sprint.days != null && (
            <span className="text-[var(--text-muted)]">
              Day {sprint.day} of {sprint.days}
            </span>
          )}
          <span className="text-[var(--text-muted)]">
            {sprint.done} of {sprint.total} items
          </span>
          {sprint.points && (
            <span className="text-[var(--text-muted)]">
              {sprint.points.done} of {sprint.points.total} pts
            </span>
          )}
          {health && <Badge variant={health.variant}>{health.label}</Badge>}
        </div>
      ) : (
        <p className="text-[var(--text-muted)]">No active sprint</p>
      )}
    </div>
  );
}

function Count({ label, value, danger }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className="rounded border border-[var(--border)] px-1 py-1.5">
      <dt className="text-[var(--text-muted)]">{label}</dt>
      <dd className="text-base font-semibold tabular-nums" style={danger ? { color: "var(--danger, #dc2626)" } : undefined}>
        {value}
      </dd>
    </div>
  );
}
