"use client";

import { useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Play, Lock, Presentation, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Z_TAKEOVER } from "@/lib/ui/layers";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError } from "@/components/ui/load-error";
import { EmptyState } from "@/components/ui/empty-state";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { cn } from "@/lib/utils";
import { formatDateMediumStable as fmtDay } from "@/lib/format/stable-date";
import {
  ceremonySelectableIntervals,
  defaultCeremonyInterval,
} from "@/lib/intervals/ceremony-intervals";
import { ceremonyKeyParts, useCeremony } from "./use-ceremony";
import { useLoadState } from "@/hooks/use-load-state";
import { useRefreshFailedNotice } from "@/hooks/use-refresh-failed-notice";
import { CeremonySummary } from "./ceremony-summary";
import { ShippedList, CarriedList } from "./item-lists";
import { RetroColumns } from "./retro-columns";
import { ActionItems } from "./action-items";
import { CapacityPanel } from "./capacity-panel";
import { LocalTimestamp } from "@/components/ui/local-timestamp";
import { CutName } from "@/components/ui/long-name";
import { useProjectTeams } from "@/hooks/use-project-teams";
import { ALL_TEAMS, resolveCeremonyTeam } from "@/lib/teams/ceremony-team-scope";
import { useEffectiveTeam } from "@/components/projects/team-layout-context";
import {
  usePermissions,
  Permission,
} from "@/components/providers/permissions-provider";

interface CeremonyBoardProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
  kind: "PLANNING" | "REVIEW";
  /** The team this board belongs to. When set, the ceremony IS that team's and
   *  the picker is not offered — retargeting someone else's board is not a view
   *  option. */
  boardTeamId?: string | null;
  /** Who is looking, so an unscoped board can open on the team they lead. */
  viewerUserId?: string;
}

interface IntervalOption {
  id: string;
  name: string;
  number: number;
  status: "PLANNED" | "ACTIVE" | "COMPLETED";
  /** Needed to keep Program Increments out of a SPRINT ceremony's picker. */
  intervalKind: string;
}

/**
 * The shape `/orgs/:id/members` ACTUALLY returns — the display name is nested on
 * `user`, not flat.
 *
 * This was declared flat, so `m.displayName` was `undefined` everywhere: the
 * action-item Owner picker rendered a list of blank options, and the Owner
 * column printed "—" through `?? "—"` even for actions that had one. TypeScript
 * could not catch it because the interface described what the component wanted
 * rather than what the endpoint sends.
 */
interface OrgMemberRow {
  userId: string;
  user?: { displayName?: string | null; email?: string | null } | null;
}

export interface CeremonyMember {
  userId: string;
  displayName: string;
}

type TabKey = "summary" | "shipped" | "carried" | "retro" | "actions" | "next";

/**
 * A sprint ceremony as one page with tabs, not several routes.
 *
 * A facilitator switches between sections constantly during a live ceremony,
 * and navigating away loses scroll position and refetches the whole board every
 * time — which is exactly the wrong behaviour with a team watching.
 */
export function CeremonyBoard({
  orgId,
  projectId,
  projectKey,
  boardId,
  kind,
  boardTeamId = null,
  viewerUserId = "",
}: CeremonyBoardProps) {
  const basePathProject = `/api/v1/orgs/${orgId}/projects/${projectId}`;
  const orgSlug = (useParams().orgSlug as string) ?? "";
  const [intervalId, setIntervalId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("summary");
  const [presenting, setPresenting] = useState(false);

  // Opening and closing a ceremony is the FACILITATOR's job — the routes gate it
  // on SPRINT_COMPLETE (requireFacilitator). The button was rendered for
  // everyone, so a team member clicked Close in front of the room and got a 403
  // toast. Contributing notes and actions stays open to every member, which is
  // the point of a retro; only the lifecycle is gated. Same permission and hook
  // the Complete Sprint control uses in the intervals workspace.
  const { can } = usePermissions();
  const canFacilitate = can(Permission.SPRINT_COMPLETE);

  // Which squad this ceremony is for. A board with a team IS that team's
  // ceremony; otherwise the viewer chooses, opening on the team they lead.
  const { data: teams } = useProjectTeams(orgId, projectId);
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  const viewerTeams = useMemo(
    () =>
      (teams ?? [])
        .filter((t) => t.members.some((m) => m.userId === viewerUserId))
        .map((t) => ({
          id: t.id,
          name: t.name,
          isLead: t.members.some((m) => m.userId === viewerUserId && m.isLead),
        })),
    [teams, viewerUserId]
  );
  // Team layout (USMCPO-58 1b-ii): on these boards the header's team picker
  // decides, so the board's own team select is not shown. Inactive → today.
  const eff = useEffectiveTeam();
  const ceremonyTeam = resolveCeremonyTeam({
    boardTeamId,
    selectedTeamId: teamChoice,
    viewerTeams,
  });
  const teamId = eff.active ? eff.teamId : ceremonyTeam.teamId;
  const teamLocked = eff.active ? eff.locked : ceremonyTeam.locked;
  const teamName = (teams ?? []).find((t) => t.id === teamId)?.name ?? null;

  const intervalsKey = useOrgQueryKey("intervals", projectId);
  const intervalsQ = useQuery({
    queryKey: intervalsKey,
    queryFn: () =>
      jsonFetch<IntervalOption[]>(`${basePathProject}/intervals`),
  });

  const membersKey = useOrgQueryKey("members");
  const membersQ = useQuery({
    queryKey: membersKey,
    queryFn: () => jsonFetch<OrgMemberRow[]>(`/api/v1/orgs/${orgId}/members`),
  });
  // Flatten once, here, so a blank name shows the email rather than an empty
  // option a facilitator cannot pick from.
  const members: CeremonyMember[] = useMemo(
    () =>
      (membersQ.data ?? []).map((m) => ({
        userId: m.userId,
        displayName: m.user?.displayName || m.user?.email || "Unknown member",
      })),
    [membersQ.data]
  );

  // A ceremony reports on an ITERATION, so Program Increments are filtered out
  // of both the picker and the default — see ceremony-intervals for why the old
  // "first ACTIVE" rule landed on the PI nearly every time.
  const intervals = useMemo(
    () => ceremonySelectableIntervals(intervalsQ.data ?? []),
    [intervalsQ.data]
  );
  const selectedId = useMemo(
    () => intervalId ?? defaultCeremonyInterval(intervals)?.id ?? null,
    [intervalId, intervals]
  );

  const ceremonyQ = useCeremony({
    orgId,
    projectId,
    intervalId: selectedId,
    boardId,
    teamId,
  });
  // Fatal vs stale: a failed background refresh keeps the loaded ceremony
  // (lib/query/load-state.ts). The key follows the sprint and team
  // pickers, so one sprint's failure never carries over to another.
  const ceremonyKey = useOrgQueryKey(...ceremonyKeyParts(boardId, selectedId, teamId));
  const load = useLoadState([
    { queryKey: intervalsKey, query: intervalsQ },
    { queryKey: ceremonyKey, query: ceremonyQ, notFoundIsAccess: true },
  ]);
  useRefreshFailedNotice(load.refreshFailed, load.noticeKey);
  // useOrgMutation expects the same PARTS you'd give useOrgQueryKey — it adds
  // the org prefix itself. Passing an already-prefixed key double-prefixes it,
  // which matches no query, so nothing invalidates and the board only recovers
  // on the realtime round-trip.
  // Deliberately WITHOUT the team. The query key now ends with a team segment,
  // and invalidation matches by PREFIX — so these parts invalidate every team's
  // variant of this ceremony at once, which is what we want: notes and action
  // items are not team-scoped, so a note added while filtered to one squad must
  // still refresh the unfiltered view. Adding teamId here would leave the other
  // variants stale.
  const ceremonyParts = useMemo(
    () => ["ceremony", boardId, selectedId ?? "none"],
    [boardId, selectedId]
  );
  const basePath = `${basePathProject}/intervals/${selectedId}`;

  const openCeremony = useOrgMutation<unknown, Error, void>({
    mutationFn: () =>
      jsonFetch(`${basePath}/ceremony/open`, {
        method: "POST",
        body: JSON.stringify({ boardId, kind }),
      }),
    invalidate: [ceremonyParts],
  });

  const closeCeremony = useOrgMutation<unknown, Error, string>({
    mutationFn: (ceremonyId) =>
      jsonFetch(`${basePath}/ceremony/close`, {
        method: "POST",
        body: JSON.stringify({ ceremonyId }),
      }),
    invalidate: [ceremonyParts],
  });

  if (intervalsQ.isLoading || ceremonyQ.isLoading || (load.fatal && load.fetching)) {
    return (
      <div className="space-y-4 p-4">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      </div>
    );
  }

  // These used to render flush into the top-left corner. `EmptyState` and
  // `LoadError` expect the caller to place them — every other board centres them
  // in the remaining height.
  //
  // A failed load comes BEFORE the empty state: a sprint list that failed to
  // load is not a project with no sprints.
  if (load.fatal) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <LoadError
          description={
            intervalsQ.error && load.fatalError === intervalsQ.error
              ? "Could not load this board's sprints."
              : "Could not load this ceremony."
          }
          onRetry={load.retry}
        />
      </div>
    );
  }

  if (intervals.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <EmptyState
          title="No sprints yet"
          description="A ceremony board reports on a sprint. Create one to run planning or a review."
        />
      </div>
    );
  }

  const data = ceremonyQ.data;
  if (!data) return null;

  const ceremony = data.ceremony;
  const closed = ceremony?.status === "CLOSED";
  const classification = data.board.config?.classification;

  const tabs: { key: TabKey; label: string }[] =
    kind === "REVIEW"
      ? [
          { key: "summary", label: "Summary" },
          { key: "shipped", label: "What shipped" },
          { key: "carried", label: "Carrying forward" },
          { key: "retro", label: "Retrospective" },
          { key: "actions", label: "Action items" },
          { key: "next", label: "Next sprint" },
        ]
      : [
          { key: "summary", label: "Summary" },
          { key: "carried", label: "Capacity" },
          { key: "retro", label: "Notes" },
          { key: "actions", label: "Action items" },
        ];

  // Every other surface on this page — the project header, the board tab strip —
  // is inset by `px-4`, and the board area itself is handed to us with no padding
  // at all. This board used to render at x=0, so its title sat 16px left of the
  // tabs directly above it and its cards ran flush into the sidebar.
  const gutter = presenting ? "px-10" : "px-4";
  // ONE reading width, for the chrome as well as the content. Capping only the
  // content left the sprint selector and Start button stretched to the full
  // viewport while the cards below them stopped ~700px short on a wide monitor.
  const measure = presenting ? "" : "max-w-[1600px]";

  return (
    // Present mode is for a ROOM, not a desk: full-bleed AND legibly bigger.
    // The full-bleed part lives on this un-zoomed outer wrapper so its insets
    // are real pixels: it stops at an open side drawer (--cosmos-drawer-w) and
    // keeps the corner assistant button's strip free at the bottom. It is
    // always rendered (only its classes change), so Present/Exit never
    // remounts the board.
    <div
      className={cn(
        presenting
          ? cn(
              "fixed inset-y-0 left-0 right-[var(--cosmos-drawer-w,0px)] bg-[var(--bg,var(--surface))] pb-[var(--cosmos-launcher-clear-mobile,0px)] md:pb-[var(--cosmos-launcher-clear,0px)]",
              Z_TAKEOVER,
            )
          : "h-full",
      )}
    >
    <div
      className="flex h-full flex-col"
      // Scaled with `zoom`, deliberately.
      //
      // This used to put `text-[1.35rem]` on the container, on the theory that it
      // would scale every rem-based size inside it. It does not, and measuring
      // said so: ONLY the <h2> grew, because its override happened to use `em`.
      // Tailwind's `text-3xl` / `text-sm` / `text-xs` are all `rem`, and `rem`
      // resolves against <html> — never against an ancestor — so a container
      // font-size reaches only text that INHERITS, and every panel here sets its
      // own size. The headline figures a team is meant to read from across a
      // room stayed at 30px, which is the one thing this mode exists to prevent.
      //
      // `zoom` scales the rendered result, rem included, without threading a
      // presentation variant through every shared panel. It does NOT change
      // computed font-size, so verify it with getBoundingClientRect rather than
      // getComputedStyle. Where zoom is unsupported the mode degrades to
      // full-bleed at normal size — which is exactly what it did before.
      style={presenting ? { zoom: 1.5 } : undefined}
    >
      {/* A classification banner is a legal marking, not decoration: if the
          board carries one it must be visible in presentation too. */}
      {classification ? (
        <p
          className={cn(
            "shrink-0 border-b border-[var(--border)] py-2 text-center text-xs font-semibold uppercase tracking-[0.2em] text-[var(--text-muted)]",
            gutter
          )}
        >
          {classification}
        </p>
      ) : null}

      {/* Title, controls and section tabs are one block of chrome — together they
          answer "which ceremony am I looking at". A rule under them separates the
          controls from the report, the way every other board here does it, and
          keeps them in place while the report scrolls under a facilitator. */}
      <div
        className={cn(
          "shrink-0 space-y-3 border-b border-[var(--border)] py-3",
          gutter
        )}
      >
        <div className={cn("space-y-3", measure)}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold">
            {data.board.name} — {data.sprint.name}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            {ceremony
              ? closed
                ? <>Closed <LocalTimestamp value={ceremony.closedAt} fallback="" /></>
                : "In progress"
              : // Sat as a footnote below the panels, which on a short tab left it
                // stranded in whitespace. It explains the state, so it belongs with
                // the state.
                "Not started — start the ceremony to capture notes and actions. The figures are live either way."}
          </p>
        </div>

        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {/* Whose ceremony this is. A board that belongs to a team states it
              and offers no picker; an unscoped board lets the viewer choose.
              The chip is capped like the select (USMCPO-107); its tooltip
              holds the name. */}
          {teamLocked ? (
            <span className="inline-flex min-w-0 max-w-48 items-center rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--text-muted)]">
              <CutName name={teamName ?? "Team"} />
            </span>
          ) : !eff.active && (teams ?? []).length > 0 ? (
            <>
              <label htmlFor="ceremony-team" className="sr-only">
                Team
              </label>
              {/* Capped at 192px (USMCPO-96): a long team name must not push
                  the header past the board edge. Its tooltip holds the name. */}
              <select
                id="ceremony-team"
                value={teamId ?? ALL_TEAMS}
                onChange={(e) => setTeamChoice(e.target.value)}
                title={!teamId ? "All teams" : (teamName ?? "Unknown team")}
                className="h-9 min-w-0 max-w-48 rounded-[calc(var(--radius)-2px)] border border-[var(--border)] bg-[var(--surface)] px-2 text-sm"
              >
                <option value={ALL_TEAMS}>All teams</option>
                {teamId && !teamName && (
                  <option value={teamId} disabled>
                    Unknown team
                  </option>
                )}
                {(teams ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </>
          ) : null}

          <label htmlFor="ceremony-sprint" className="sr-only">
            Sprint
          </label>
          <select
            id="ceremony-sprint"
            value={selectedId ?? ""}
            onChange={(e) => setIntervalId(e.target.value)}
            className="h-9 rounded-[calc(var(--radius)-2px)] border border-[var(--border)] bg-[var(--surface)] px-2 text-sm"
          >
            {intervals.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>

          {/* Facilitator-only. Everyone else still reads the state from the
              subtitle ("Not started" / "In progress" / "Closed") and can still
              contribute notes and actions — a control nobody can use is worse
              than absent, because it fails in front of the room. */}
          {!canFacilitate ? null : !ceremony || closed ? (
            <Button
              size="sm"
              onClick={() => openCeremony.mutate()}
              disabled={openCeremony.isPending}
            >
              <Play className="mr-1 h-3.5 w-3.5" />
              {closed ? "Reopen" : "Start ceremony"}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => closeCeremony.mutate(ceremony.id)}
              disabled={closeCeremony.isPending}
            >
              <Lock className="mr-1 h-3.5 w-3.5" />
              Close
            </Button>
          )}

          <Button
            size="sm"
            variant="outline"
            aria-label={presenting ? "Exit presentation" : "Present"}
            onClick={() => setPresenting((p) => !p)}
          >
            {presenting ? (
              <X className="h-3.5 w-3.5" />
            ) : (
              <Presentation className="h-3.5 w-3.5" />
            )}
          </Button>
        </div>
      </header>

      {/* `w-fit` so the segmented control hugs its six short tabs. Stretched to
          the full width it read as an empty toolbar with buttons crammed at one
          end, rather than as a set of choices. */}
      <div
        role="tablist"
        aria-label="Ceremony section"
        className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-0.5"
      >
        {tabs.map((t) => {
          const active = t.key === tab;
          return (
            <button
              key={t.key}
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.key)}
              className={cn(
                "rounded-[calc(var(--radius)-2px)] px-3 py-1.5 text-sm font-medium transition-colors",
                active
                  ? "bg-[var(--primary)] text-[var(--primary-foreground,#fff)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]"
              )}
            >
              {t.label}
            </button>
          );
        })}
        </div>
        </div>
      </div>

      {/* The report scrolls, the chrome above it does not. `py-6` rather than the
          `gap-4` this used to inherit: the tab strip and the first row of cards
          were 16px apart, which read as one block instead of a control and the
          thing it controls. */}
      {/* Present mode already pads its fixed wrapper for the Claude button. */}
      <div className={cn("flex-1 overflow-y-auto py-6", gutter, !presenting && "board-end-room")}>
        <div className={cn("w-full", measure)}>
        {tab === "summary" ? <CeremonySummary data={data} /> : null}

        {tab === "shipped" ? (
          <ShippedList
            items={data.shipped}
            projectKey={projectKey}
            totalPoints={data.metrics.completedPoints}
          />
        ) : null}

        {tab === "carried" && kind === "REVIEW" ? (
          <CarriedList carried={data.carried} projectKey={projectKey} />
        ) : null}

        {tab === "carried" && kind === "PLANNING" ? (
          <CapacityPanel
            orgId={orgId}
            projectId={projectId}
            intervalId={selectedId!}
            teamId={teamId}
          />
        ) : null}

        {tab === "retro" ? (
          <RetroColumns
            basePath={basePath}
            ceremonyId={ceremony?.id ?? null}
            columns={data.columns}
            notes={ceremony?.notes ?? []}
            closed={closed}
            invalidateParts={ceremonyParts}
          />
        ) : null}

        {tab === "actions" ? (
          <ActionItems
            basePath={basePath}
            projectKey={projectKey}
            orgSlug={orgSlug}
            ceremonyId={ceremony?.id ?? null}
            actions={ceremony?.actionItems ?? []}
            members={members}
            closed={closed}
            invalidateParts={ceremonyParts}
          />
        ) : null}

        {tab === "next" ? (
          // Two columns, like the outbrief slide this replaces: the increment's
          // facts on the left, what actually rolls into it on the right. As one
          // stacked column the window card stretched the full viewport to hold
          // three short lines, and the list sat under it unframed.
          <div className="grid gap-4 lg:grid-cols-[minmax(260px,340px)_1fr]">
            <dl className="h-fit space-y-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
              <div>
                <dt className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Next sprint
                </dt>
                <dd className="mt-1 text-xl font-semibold">{data.nextSprint.name}</dd>
                <dd className="mt-0.5 text-sm text-[var(--text-muted)]">
                  {fmtDay(data.nextSprint.startDate)} – {fmtDay(data.nextSprint.endDate)}
                </dd>
                {/* Say which of the two this is. Read to a room, a suggested
                    sprint and a planned one are indistinguishable otherwise —
                    and the team commits to dates nobody has agreed. */}
                <dd className="mt-2">
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                      data.nextSprint.planned
                        ? "border-[var(--border)] text-[var(--text-muted)]"
                        : "border-[var(--status-blocked,#b45309)] text-[var(--status-blocked-text,var(--status-blocked,#b45309))]"
                    )}
                  >
                    {data.nextSprint.planned
                      ? "Already planned"
                      : "Suggested — not created yet"}
                  </span>
                </dd>
              </div>
              {data.increment ? (
                <div className="border-t border-[var(--border)] pt-4">
                  <dt className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    Increment
                  </dt>
                  <dd className="mt-1 text-sm font-medium">{data.increment.name}</dd>
                </div>
              ) : null}
              <div className="border-t border-[var(--border)] pt-4">
                <dt className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Carry-in
                </dt>
                <dd className="mt-1 text-sm font-medium">
                  {data.carried.kind === "unrecorded"
                    ? "Not recorded"
                    : `${data.carried.items.length} from ${data.sprint.name}`}
                </dd>
              </div>
            </dl>

            <section className="rounded-[var(--radius)] border border-[var(--border)] p-5">
              <h3 className="mb-3 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                Starting backlog — carried from {data.sprint.name}
              </h3>
              <CarriedList carried={data.carried} projectKey={projectKey} />
            </section>
          </div>
        ) : null}
        </div>
      </div>
    </div>
    </div>
  );
}
