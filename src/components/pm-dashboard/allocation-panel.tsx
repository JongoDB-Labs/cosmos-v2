"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { notifyError } from "@/lib/errors/notify";
import { cn } from "@/lib/utils";
import {
  allocationStatus,
  projectedTotal,
  type AllocationTeam,
  type AllocationTotal,
} from "@/lib/pm/allocation";

/**
 * The staffing drawer's "Across projects" and "Teams in this project" section
 * (USMCPO-59). Over 100% is a warning only; nothing here blocks a save.
 *
 * "This project %" always comes from the same source as the drawer's own
 * Allocation input (`thisProjectPercent`: the unsaved draft, else the staffing
 * row), never from the allocation response, so a refetch of the allocation
 * data can't make the warning disagree with the input. The response supplies
 * only the other projects' figures.
 */
export function AllocationPanel({
  orgSlug,
  userId,
  total,
  loaded,
  thisProjectPercent,
  canEdit,
  saveTeam,
}: {
  orgSlug: string;
  userId: string;
  /** The person's allocation result; undefined while loading or on error. */
  total: AllocationTotal | undefined;
  /** Whether a result fetched for this visit has arrived (false on error). */
  loaded: boolean;
  thisProjectPercent: number | null;
  canEdit: boolean;
  /** PATCH one team's %; resolves once the refetch that follows has landed. */
  saveTeam: (teamId: string, percent: number | null) => Promise<void>;
}) {
  // Each team box's unsaved or in-flight value, so the split warning reads the
  // boxes as shown. Absent = the box shows the saved value.
  const [teamOverrides, setTeamOverrides] = useState<Record<string, number | null>>({});

  if (!loaded || !total) {
    return (
      <section aria-label="Allocation across projects" className="space-y-2 rounded-md border border-[var(--border)] p-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-7 w-full" />
      </section>
    );
  }

  const responseThis = total.projects.find((p) => p.isThisProject)?.percent ?? null;
  // Every other project's figure from the response, plus this project as the
  // input shows it.
  const projected = projectedTotal(total, responseThis, thisProjectPercent);
  const anySet = total.anySet || thisProjectPercent != null;
  const over = allocationStatus(projected) === "over";
  const others = total.projects.filter((p) => !p.isThisProject);

  const teamSum = total.teams.reduce(
    (s, t) => s + ((t.teamId in teamOverrides ? teamOverrides[t.teamId] : t.percent) ?? 0),
    0,
  );
  const splitOver = thisProjectPercent != null && teamSum > thisProjectPercent;

  return (
    <section aria-label="Allocation across projects" className="space-y-3 rounded-md border border-[var(--border)] p-3">
      <div className="space-y-1">
        <h3 className="text-xs font-medium text-muted-foreground">Across projects</h3>
        <ul className="space-y-0.5 text-sm">
          <li className="flex justify-between gap-2">
            <span>This project</span>
            <span className="tabular-nums">{thisProjectPercent != null ? `${thisProjectPercent}%` : "not set"}</span>
          </li>
          {others.map((p) => (
            <li key={p.projectId} className="flex justify-between gap-2">
              <Link
                className="text-[var(--primary)] hover:underline"
                href={`/${orgSlug}/projects/${p.key}/pm-dashboard/staffing?member=${userId}`}
              >
                {p.name}
              </Link>
              <span className="tabular-nums">{p.percent != null ? `${p.percent}%` : "not set"}</span>
            </li>
          ))}
          {total.other > 0 && (
            <li className="flex justify-between gap-2">
              <span>Other</span>
              <span className="tabular-nums">{total.other}%</span>
            </li>
          )}
        </ul>
        <p
          data-testid="allocation-projected"
          className={cn("flex items-center gap-1 text-sm font-medium", over && "text-[var(--danger,#dc2626)]")}
        >
          {over && <AlertTriangle className="h-3.5 w-3.5" aria-label="Over 100%" />}
          {anySet ? `Would be ${projected}% across projects` : "Not set across projects"}
        </p>
      </div>

      <div className="space-y-1">
        <h3 className="text-xs font-medium text-muted-foreground">Teams in this project</h3>
        {total.teams.length === 0 ? (
          <p className="text-xs text-muted-foreground">Not on a team in this project.</p>
        ) : (
          <>
            <p className="text-[11px] text-muted-foreground">% of their total time</p>
            <ul className="space-y-1">
              {total.teams.map((t) => (
                <li key={t.teamId} className="flex items-center justify-between gap-2 text-sm">
                  <span>{t.name}</span>
                  {canEdit ? (
                    <TeamBox
                      team={t}
                      save={saveTeam}
                      onOverride={(v) =>
                        setTeamOverrides((o) => {
                          const next = { ...o };
                          if (v === undefined) delete next[t.teamId];
                          else next[t.teamId] = v;
                          return next;
                        })
                      }
                    />
                  ) : (
                    <span className="tabular-nums">{t.percent != null ? `${t.percent}%` : "not set"}</span>
                  )}
                </li>
              ))}
            </ul>
            {thisProjectPercent == null ? (
              <p className="text-xs text-muted-foreground">Set the project % to check the team split</p>
            ) : (
              splitOver && (
                <p role="status" className="flex items-center gap-1 text-xs text-[var(--status-blocked-text)]">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                  Team split {teamSum}% is more than the project&apos;s {thisProjectPercent}%
                </p>
              )
            )}
          </>
        )}
      </div>
    </section>
  );
}

const NONE = Symbol("none");

/** Parse a box's text: "" → null, a whole 0–100 → that number, else NaN. */
function parseBox(text: string): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : Number.NaN;
}

/**
 * One team's % box. Saves on blur, one request at a time: each blur captures
 * the box's value at that moment; a blur while a save is in flight queues that
 * captured value (a newer one replaces an older queued one), sent once the
 * in-flight save settles. Typing without a blur never sends anything.
 *
 * Shows the latest saved value unless the box has unsent typing or a save in
 * flight, so a refetch updates an open drawer without losing an edit.
 */
function TeamBox({
  team,
  save,
  onOverride,
}: {
  team: AllocationTeam;
  save: (teamId: string, percent: number | null) => Promise<void>;
  /** The value the box shows when it differs from the saved one; undefined to clear. */
  onOverride: (v: number | null | undefined) => void;
}) {
  const [text, setText] = useState<string | null>(null); // null = show the saved value
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const queuedRef = useRef<number | null | typeof NONE>(NONE);
  // What the box will hold once everything sent so far has landed.
  const latestSentRef = useRef<number | null | typeof NONE>(NONE);

  const shown = text ?? (team.percent != null ? String(team.percent) : "");

  async function send(v: number | null) {
    pendingRef.current = true;
    setPending(true);
    latestSentRef.current = v;
    try {
      await save(team.teamId, v);
    } catch (err) {
      notifyError(err, "Couldn't save the team %.");
      if (queuedRef.current === NONE) {
        // Revert to the saved value.
        latestSentRef.current = NONE;
        setText(null);
        onOverride(undefined);
      }
    }
    const q = queuedRef.current;
    if (q !== NONE) {
      queuedRef.current = NONE;
      await send(q);
      return;
    }
    pendingRef.current = false;
    setPending(false);
    latestSentRef.current = NONE;
    // Saved and refetched: show the saved value again, unless the person has
    // typed since the last blur.
    setText((t) => (t !== null && parseBox(t) !== v ? t : null));
    onOverride(undefined);
  }

  function onBlur() {
    if (text === null) return;
    const v = parseBox(text);
    if (Number.isNaN(v)) {
      notifyError(new Error("Enter a whole number from 0 to 100."), "Enter a whole number from 0 to 100.");
      setText(null);
      onOverride(undefined);
      return;
    }
    if (pendingRef.current) {
      queuedRef.current = v;
      return;
    }
    if (v === team.percent) {
      setText(null);
      onOverride(undefined);
      return;
    }
    void send(v);
  }

  return (
    <Input
      type="number"
      inputMode="numeric"
      min={0}
      max={100}
      step={1}
      aria-label={`${team.name} %`}
      aria-busy={pending || undefined}
      value={shown}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseBox(e.target.value);
        onOverride(Number.isNaN(v) ? undefined : v);
      }}
      onBlur={onBlur}
      className="h-7 w-20 text-xs"
      placeholder="-"
    />
  );
}
