"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useProjectMembers } from "./use-project-members";
import { useProjectTeams } from "@/hooks/use-project-teams";
import { allocatableMembers } from "@/lib/intervals/allocatable-members";
import { teamsByUser } from "@/lib/teams/item-teams";
import {
  ALL_TEAMS,
  resolveCeremonyTeam,
  scopeMembersToTeam,
} from "@/lib/teams/ceremony-team-scope";
import { notifyError } from "@/lib/errors/notify";
import { fetchErrorOf } from "@/lib/query/json-fetcher";
import {
  type CapacityUnit,
  unitAbbrev,
  unitNoun,
} from "@/lib/intervals/sprint-planning";

const LOAD_ERROR_ID = "capacity-load-error";

interface CapacityEntry {
  userId: string;
  capacity: number;
  user: { id: string; displayName: string };
}

interface CapacityDialogProps {
  orgId: string;
  projectId: string;
  intervalId: string;
  intervalName: string;
  canEdit: boolean;
  /** Who is looking — used to default the team filter to the one they lead. */
  viewerUserId?: string;
  onClose: () => void;
}

/**
 * Per-member capacity planning for an interval. Reads/writes the existing
 * /intervals/[id]/capacity route (GET returns IntervalCapacity rows; PUT upserts an
 * `entries` array and removes anyone omitted). Candidates are the PROJECT's
 * members with bots excluded — the route keys on User ids, so rows expose
 * `userId` explicitly rather than reusing `id` (which is the ProjectMember id).
 *
 * The numbers are in the project's capacity unit (story points for software
 * projects, hours otherwise), read from /planning — the same source Start
 * Sprint and the ceremony Capacity panel use, so all of them read a saved
 * value the same way. Until both loads succeed nothing can be typed or saved:
 * a number with no known unit would be misread later.
 */
export function CapacityDialog({
  orgId,
  projectId,
  intervalId,
  intervalName,
  canEdit,
  viewerUserId = "",
  onClose,
}: CapacityDialogProps) {
  const basePath = `/api/v1/orgs/${orgId}/projects/${projectId}/intervals/${intervalId}`;
  // Project members, humans only — not the org-wide @-mention roster, which
  // offered everyone in the org plus bots like the Foreman agent.
  const { data: projectMembers } = useProjectMembers(orgId, projectId);
  const allMembers = useMemo(
    () => allocatableMembers(projectMembers ?? []),
    [projectMembers],
  );

  // A ceremony belongs to a TEAM. Listing every member of the project made a
  // lead sizing their own sprint mentally subtract the other squads — the
  // equivalent of every scrum team sitting in each other's planning.
  const { data: teams } = useProjectTeams(orgId, projectId);
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  const roster = useMemo(() => teamsByUser(teams ?? []), [teams]);
  const viewerTeams = useMemo(
    () =>
      (teams ?? [])
        .filter((t) => t.members.some((m) => m.userId === viewerUserId))
        .map((t) => ({
          id: t.id,
          name: t.name,
          isLead: t.members.some((m) => m.userId === viewerUserId && m.isLead),
        })),
    [teams, viewerUserId],
  );
  const { teamId } = resolveCeremonyTeam({
    boardTeamId: null,
    selectedTeamId: teamChoice,
    viewerTeams,
  });
  const members = useMemo(
    () => scopeMembersToTeam(allMembers, teamId, roster),
    [allMembers, teamId, roster],
  );

  // userId -> capacity in the project's unit, as a string for the controlled input.
  const [values, setValues] = useState<Record<string, string>>({});
  // The project's unit; null until /planning has loaded (or if it failed).
  const [unit, setUnit] = useState<CapacityUnit | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadCapacity = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const [capRes, planRes] = await Promise.all([
        fetch(`${basePath}/capacity`),
        fetch(`${basePath}/planning`),
      ]);
      if (!capRes.ok) throw await fetchErrorOf(capRes);
      if (!planRes.ok) throw await fetchErrorOf(planRes);
      const rows: CapacityEntry[] = await capRes.json();
      const plan: { unit?: unknown } = await planRes.json();
      if (plan.unit !== "points" && plan.unit !== "hours") {
        throw new Error("Unknown capacity unit");
      }
      const map: Record<string, string> = {};
      for (const r of rows) map[r.userId] = String(r.capacity);
      setValues(map);
      setUnit(plan.unit);
    } catch (err) {
      setLoadFailed(true);
      notifyError(err, "Couldn't load capacity.");
    } finally {
      setLoading(false);
    }
  }, [basePath]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    loadCapacity();
  }, [loadCapacity]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function save() {
    setSaving(true);
    try {
      const entries = Object.entries(values)
        .map(([userId, h]) => ({ userId, capacity: Number(h) }))
        .filter((e) => Number.isFinite(e.capacity) && e.capacity > 0);
      const res = await fetch(`${basePath}/capacity`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries }),
      });
      if (!res.ok) throw await fetchErrorOf(res);
      onClose();
    } catch (err) {
      notifyError(err, "Couldn't save capacity.");
    } finally {
      setSaving(false);
    }
  }

  // Totals the VISIBLE members, so a team's number is that team's number.
  //
  // `values` itself deliberately stays whole: `save()` sends every entry in it
  // and the route REMOVES anyone omitted, so narrowing the state to the current
  // team would silently delete every other team's capacity the moment a lead
  // pressed Save. Filter what is rendered and summed, never what is stored.
  const total = members.reduce((sum, m) => {
    const n = Number(values[m.userId]);
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);

  // Both loads succeeded and the unit is known. Only then can anyone type or save.
  const ready = !loading && !loadFailed && unit !== null;
  const abbrev = unit ? unitAbbrev(unit) : null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Capacity — {intervalName}</DialogTitle>
          <DialogDescription>
            {ready && unit
              ? `Planned ${unitNoun(unit)} per member for this interval.`
              : "Planned capacity per member for this interval."}
          </DialogDescription>
        </DialogHeader>

        {/* Scope to one squad. A ceremony belongs to a team; planning against
            the whole project asks a lead to size work for people they do not
            run. Only offered when the project HAS teams. */}
        {(teams ?? []).length > 0 ? (
          // A long team name must not widen the dialog (USMCPO-96): the row
          // can shrink in the dialog's grid, the select stops at the row, and
          // its tooltip holds the picked team.
          <div className="flex min-w-0 items-center gap-2 border-b border-[var(--border)] pb-3">
            <label htmlFor="capacity-team" className="text-sm text-muted-foreground">
              Team
            </label>
            <select
              id="capacity-team"
              value={teamId ?? ALL_TEAMS}
              onChange={(e) => setTeamChoice(e.target.value)}
              title={!teamId ? "All teams" : ((teams ?? []).find((t) => t.id === teamId)?.name ?? "Unknown team")}
              className="h-9 min-w-0 max-w-full rounded-[calc(var(--radius)-2px)] border border-[var(--border)] bg-[var(--surface)] px-2 text-sm"
            >
              <option value={ALL_TEAMS}>All teams</option>
              {teamId && !(teams ?? []).some((t) => t.id === teamId) && (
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
          </div>
        ) : null}

        {loadFailed ? (
          // The only way to retry is to reopen the dialog. Editors see a
          // "Cancel" button and viewers a "Close" one, so name the action, not
          // the button. Save points here via aria-describedby.
          <p
            id={LOAD_ERROR_ID}
            role="alert"
            className="py-4 text-sm text-[var(--status-critical-text)]"
          >
            Couldn&apos;t load capacity.
            {canEdit ? " Saving is off until it loads." : ""} Close this
            dialog and open it again to retry.
          </p>
        ) : !ready || !projectMembers ? (
          <div className="space-y-2 py-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : members.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">
            {teamId
              ? "Nobody is on this team yet."
              : "No members to plan capacity for."}
          </p>
        ) : (
          <div className="max-h-80 space-y-2 overflow-y-auto py-1">
            {members.map((m) => (
              <div key={m.userId} className="flex items-center justify-between gap-3">
                <span className="truncate text-sm">{m.displayName}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    aria-label={`Capacity (${abbrev}) for ${m.displayName}`}
                    className="w-24"
                    disabled={!canEdit}
                    value={values[m.userId] ?? ""}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [m.userId]: e.target.value }))
                    }
                  />
                  <span className="text-xs text-muted-foreground">{abbrev}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        <DialogFooter className="items-center justify-between sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {ready ? (
              <>
                Total:{" "}
                <span className="font-medium text-foreground">
                  {total} {abbrev}
                </span>
              </>
            ) : null}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose}>
              {canEdit ? "Cancel" : "Close"}
            </Button>
            {canEdit && (
              <Button
                onClick={save}
                disabled={saving || !ready}
                aria-describedby={loadFailed ? LOAD_ERROR_ID : undefined}
              >
                {saving ? "Saving…" : "Save capacity"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
