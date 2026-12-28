"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { allocationStatus } from "@/lib/pm/allocation";
import type { PortfolioPerson, PortfolioTeam } from "@/lib/pm/portfolio-types";

/**
 * The Portfolio page's People view (USMCPO-60): one bar per person, split by
 * project, on one scale for every row, red above 100%. Projects the viewer may
 * not name are one grey "Other" segment.
 *
 * Team, "over 100% only" and name search are local state. The project filter
 * is the page's own picker (`?project=`); the page keys this component by it,
 * so a team of one project can't stay picked after switching to another.
 */

/** 8 fixed colours by the project's place in the name-sorted list; past 8 they repeat, striped. */
const COLOURS = [
  "#2563eb",
  "#16a34a",
  "#9333ea",
  "#ea580c",
  "#0891b2",
  "#ca8a04",
  "#db2777",
  "#4f46e5",
] as const;
const OTHER_COLOUR = "#9ca3af";

export interface PeopleViewProject {
  projectId: string;
  key: string;
  name: string;
}

function swatch(index: number): React.CSSProperties {
  const colour = COLOURS[index % COLOURS.length];
  if (index < COLOURS.length) return { background: colour };
  return {
    background: `repeating-linear-gradient(45deg, ${colour}, ${colour} 4px, rgba(255,255,255,0.45) 4px, rgba(255,255,255,0.45) 7px)`,
  };
}

function pctText(p: number | null): string {
  return p == null ? "not set" : `${p}%`;
}

export function PeopleView({
  orgSlug,
  projects,
  people,
  teams,
}: {
  orgSlug: string;
  /** Every project the viewer may name, by name: the legend and the colours. */
  projects: PeopleViewProject[];
  people: PortfolioPerson[];
  teams: PortfolioTeam[];
}) {
  const [team, setTeam] = useState("");
  const [overOnly, setOverOnly] = useState(false);
  const [search, setSearch] = useState("");

  const colourIndex = useMemo(() => new Map(projects.map((p, i) => [p.projectId, i])), [projects]);
  const isOver = (p: PortfolioPerson) => p.anySet && allocationStatus(p.total) === "over";
  const scale = Math.max(150, ...people.map((p) => p.total));
  // "Other" is in the legend only when someone has an Other share. Based on
  // everyone, not the shown rows, so the legend stays put while typing a search.
  const anyOther = people.some((p) => p.other > 0);

  const shown = people.filter((p) => {
    if (team && !p.teamIds.includes(team)) return false;
    if (overOnly && !isOver(p)) return false;
    if (search && !p.name.toLowerCase().includes(search.trim().toLowerCase())) return false;
    return true;
  });
  // Counts the shown rows (USMCPO-90), so the line agrees with the list under it.
  const overCount = shown.filter(isOver).length;

  const teamsByProject = useMemo(() => {
    const m = new Map<string, PortfolioTeam[]>();
    for (const t of teams) m.set(t.projectKey, [...(m.get(t.projectKey) ?? []), t]);
    return m;
  }, [teams]);

  const picked = team ? teams.find((t) => t.teamId === team) : undefined;
  const teamTitle = !team ? "All teams" : picked ? `${picked.name} (${picked.projectKey})` : "Unknown team";

  const staffingHref = (key: string, userId: string) =>
    `/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(key)}/pm-dashboard/staffing?member=${encodeURIComponent(userId)}`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {/* Capped at 192px (USMCPO-96): a long team name must not push the
            row. Its tooltip holds the picked option's text. */}
        <label className="flex min-w-0 items-center gap-2">
          <span className="text-[var(--text-muted)]">Team</span>
          <select
            value={team}
            onChange={(e) => setTeam(e.target.value)}
            title={teamTitle}
            className="h-9 min-w-0 max-w-48 rounded-md border border-input bg-transparent px-2 text-sm"
          >
            <option value="">All teams</option>
            {[...teamsByProject.entries()].map(([key, list]) => (
              <optgroup key={key} label={key}>
                {list.map((t) => (
                  <option key={t.teamId} value={t.teamId}>
                    {t.name} ({key})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={overOnly} onChange={(e) => setOverOnly(e.target.checked)} />
          Over 100% only
        </label>
        <label className="flex items-center gap-2">
          <span className="sr-only">Search by name</span>
          <input
            type="search"
            placeholder="Search by name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
          />
        </label>
      </div>

      <p
        role="status"
        className="flex items-center gap-1.5 text-sm font-medium"
        style={overCount > 0 ? { color: "var(--danger, #dc2626)" } : undefined}
      >
        {overCount > 0 && <AlertTriangle className="h-4 w-4" aria-hidden />}
        {overCount} {overCount === 1 ? "person" : "people"} over 100%
      </p>

      {(projects.length > 0 || anyOther) && (
        <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
          {projects.map((p, i) => (
            <li key={p.projectId} className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={swatch(i)} aria-hidden />
              {p.name}
            </li>
          ))}
          {anyOther && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: OTHER_COLOUR }} aria-hidden />
              Other
            </li>
          )}
        </ul>
      )}

      {shown.length === 0 ? (
        <EmptyState
          title="No people to show"
          description={
            projects.length === 0 && people.length === 0
              ? "There are no projects here you can see."
              : people.length === 0
                ? "No one is on these projects yet."
                : "No one here matches these filters."
          }
        />
      ) : (
        <ul className="flex flex-col gap-3" aria-label="People">
          {shown.map((p) => {
            const over = isOver(p);
            return (
              <li key={p.orgMemberId} data-testid={`portfolio-person-${p.userId}`} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="truncate font-medium">{p.name}</span>
                  <span
                    className="inline-flex items-center gap-1 tabular-nums"
                    style={over ? { color: "var(--danger, #dc2626)", fontWeight: 600 } : undefined}
                  >
                    {over && <AlertTriangle className="h-3.5 w-3.5" aria-label="Over 100%" role="img" />}
                    {p.anySet ? `${p.total}%` : "not set"}
                  </span>
                </div>
                <div
                  className="relative h-3 w-full overflow-hidden rounded bg-[var(--surface-2,rgba(127,127,127,0.12))]"
                  role="img"
                  aria-label={`${p.name}: ${p.anySet ? `${p.total}%` : "not set"} in total`}
                >
                  <div className="absolute inset-y-0 left-0 flex" style={{ width: `${(p.total / scale) * 100}%` }}>
                    {p.projects
                      .filter((x) => (x.percent ?? 0) > 0)
                      .map((x) => (
                        <div
                          key={x.projectId}
                          data-segment={x.key}
                          style={{ ...swatch(colourIndex.get(x.projectId) ?? 0), flexGrow: x.percent ?? 0, flexBasis: 0 }}
                        />
                      ))}
                    {p.other > 0 && (
                      <div data-segment="other" style={{ background: OTHER_COLOUR, flexGrow: p.other, flexBasis: 0 }} />
                    )}
                  </div>
                  {over && (
                    <div
                      data-testid="over-part"
                      className="absolute inset-y-0 rounded-r border-2"
                      style={{
                        left: `${(100 / scale) * 100}%`,
                        width: `${((p.total - 100) / scale) * 100}%`,
                        borderColor: "var(--danger, #dc2626)",
                      }}
                    />
                  )}
                  <div
                    className="absolute inset-y-0 w-px bg-[var(--text)]"
                    style={{ left: `${(100 / scale) * 100}%` }}
                    aria-hidden
                  />
                </div>
                <p className="text-xs text-[var(--text-muted)]">
                  {p.projects.map((x, i) => (
                    <span key={x.projectId}>
                      {i > 0 && " · "}
                      <Link href={staffingHref(x.key, p.userId)} className="hover:underline">
                        {x.name} {pctText(x.percent)}
                      </Link>
                    </span>
                  ))}
                  {p.other > 0 && (
                    <span>
                      {p.projects.length > 0 && " · "}Other {p.other}%
                    </span>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
