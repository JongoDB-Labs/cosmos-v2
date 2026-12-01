"use client";

/**
 * Create or change a Cosmo routine: the check, its options, which projects,
 * and when (every day, weekdays, or one day a week, at a time, in a zone).
 * A routine runs at most once a day; the server checks that too.
 */
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import { useBrand } from "@/components/providers/brand-provider";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { checkSchedule, parseSchedule, presetCron } from "@/lib/query/schedule";
import { apiErrorText } from "@/components/work-items/cql/use-saved-filters";
import { CHECK_LABELS, type RoutineCheck } from "@/lib/routines/types";

export interface RoutineRow {
  id: string;
  name: string;
  check: RoutineCheck;
  params: { days?: number; onlyMine?: boolean };
  projectIds: string[];
  cron: string;
  timezone: string;
  nextRunAt: string;
  notifyWhenUnchanged: boolean;
  pausedAt: string | null;
  pausedReason: string | null;
  pausedBy: "OWNER" | "ADMIN" | "SYSTEM" | null;
  lastRun: { id: string; trigger: string; status: string; truncated: boolean; totalCount: number | null; error: string | null; createdAt: string } | null;
}

type Preset = "daily" | "weekdays" | "weekly";
const PRESETS: { value: Preset; label: string }[] = [
  { value: "weekdays", label: "Weekdays" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Once a week" },
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/** The preset, time and weekday a stored cron stands for (presets only). */
function fromCron(cron: string): { preset: Preset; time: string; weekday: number } {
  const s = parseSchedule(cron);
  const parts = cron.trim().split(/\s+/);
  if ("error" in s) return { preset: "weekdays", time: "08:00", weekday: 1 };
  const time = `${String([...s.hours][0] ?? 8).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
  if (parts[4] === "1-5") return { preset: "weekdays", time, weekday: 1 };
  if (parts[4] === "*") return { preset: "daily", time, weekday: 1 };
  return { preset: "weekly", time, weekday: [...s.weekdays][0] ?? 1 };
}

export function RoutineDialog({
  orgId,
  open,
  onOpenChange,
  projects,
  editing,
}: {
  orgId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: { id: string; key: string; name: string }[];
  editing: RoutineRow | null;
}) {
  // Remount per routine so the form starts from what's saved.
  return open ? <RoutineForm key={editing?.id ?? "new"} orgId={orgId} onOpenChange={onOpenChange} projects={projects} editing={editing} /> : <Dialog open={false} />;
}

function RoutineForm({
  orgId,
  onOpenChange,
  projects,
  editing,
}: {
  orgId: string;
  onOpenChange: (open: boolean) => void;
  projects: { id: string; key: string; name: string }[];
  editing: RoutineRow | null;
}) {
  const brand = useBrand();
  const initial = editing ? fromCron(editing.cron) : { preset: "weekdays" as Preset, time: "08:00", weekday: 1 };
  const [name, setName] = useState(editing?.name ?? "");
  const [check, setCheck] = useState<RoutineCheck>(editing?.check ?? "DUPLICATES");
  const [days, setDays] = useState(String(editing?.params.days ?? 14));
  const [onlyMine, setOnlyMine] = useState(editing?.params.onlyMine ?? false);
  const [projectIds, setProjectIds] = useState<string[]>(editing?.projectIds ?? []);
  const [preset, setPreset] = useState<Preset>(initial.preset);
  const [time, setTime] = useState(initial.time);
  const [weekday, setWeekday] = useState(initial.weekday);
  const [timezone, setTimezone] = useState(editing?.timezone ?? browserZone());
  const [notifyWhenUnchanged, setNotifyWhenUnchanged] = useState(editing?.notifyWhenUnchanged ?? false);
  const [error, setError] = useState<string | null>(null);

  const cron = presetCron(preset, time, weekday, 1, "");
  const sched = useMemo(() => checkSchedule(cron, timezone), [cron, timezone]);

  const save = useOrgMutation({
    mutationFn: (body: unknown) =>
      editing
        ? jsonFetch(`/api/v1/orgs/${orgId}/routines/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : jsonFetch(`/api/v1/orgs/${orgId}/routines`, { method: "POST", body: JSON.stringify(body) }),
    invalidate: [["routines"]],
  });

  async function submit() {
    if (!name.trim()) return setError("Give the routine a name.");
    if ("error" in sched) return setError(sched.error);
    const n = Number(days);
    if (check === "STALE" && (!Number.isInteger(n) || n < 1 || n > 365)) return setError("Days must be a whole number from 1 to 365.");
    setError(null);
    const params = check === "STALE" ? { days: n, onlyMine } : {};
    try {
      await save.mutateAsync(
        editing
          ? { name: name.trim(), params, projectIds, cron, timezone, notifyWhenUnchanged }
          : { name: name.trim(), check, params, projectIds, cron, timezone, notifyWhenUnchanged },
      );
      toast.success(editing ? "Routine saved" : "Routine created");
      onOpenChange(false);
    } catch (e) {
      setError(apiErrorText(e, "Couldn't save the routine."));
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit “${editing.name}”` : "New routine"}</DialogTitle>
          <DialogDescription>
            {brand.agentName} checks titles and status dates. It doesn&apos;t use AI for this and never changes your items. Admins can see a routine&apos;s name and schedule, not what it finds.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="routine-name">Name</Label>
            <Input id="routine-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Morning duplicate check" />
          </div>
          {!editing && (
            <div className="space-y-1">
              <Label>Check</Label>
              <SearchableSelect
                value={check}
                onValueChange={(v) => setCheck((v as RoutineCheck) ?? "DUPLICATES")}
                options={(Object.keys(CHECK_LABELS) as RoutineCheck[]).map((k) => ({ value: k, label: CHECK_LABELS[k] }))}
                aria-label="Check"
              />
            </div>
          )}
          {check === "DUPLICATES" ? (
            <p className="text-xs text-[var(--text-muted)]">New open items are compared with open items in the same project from the last year.</p>
          ) : (
            <div className="space-y-2">
              <div className="space-y-1">
                <Label htmlFor="routine-days">No status change for (days)</Label>
                <Input id="routine-days" type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
                Only items assigned to me
              </label>
            </div>
          )}
          <div className="space-y-1">
            <Label>Projects</Label>
            <SearchableMultiSelect
              value={projectIds}
              onValueChange={setProjectIds}
              options={projects.map((p) => ({ value: p.id, label: `${p.key} · ${p.name}` }))}
              placeholder="All my projects"
              aria-label="Projects"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label>When</Label>
              <SearchableSelect value={preset} onValueChange={(v) => setPreset((v as Preset) ?? "weekdays")} options={PRESETS} aria-label="When" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="routine-time">At</Label>
              <Input id="routine-time" type="time" step={60} value={time} onChange={(e) => setTime(e.target.value)} />
            </div>
          </div>
          {preset === "weekly" && (
            <SearchableSelect
              value={String(weekday)}
              onValueChange={(v) => setWeekday(Number(v ?? 1))}
              options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))}
              aria-label="Day of the week"
            />
          )}
          <div className="space-y-1">
            <Label htmlFor="routine-tz">Time zone</Label>
            <Input id="routine-tz" value={timezone} onChange={(e) => setTimezone(e.target.value.trim())} spellCheck={false} />
          </div>
          <p className="text-xs text-[var(--text-muted)]" aria-live="polite">
            {"error" in sched ? sched.error : `Next: ${sched.next.toLocaleString()} (${timezone})`}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={notifyWhenUnchanged} onChange={(e) => setNotifyWhenUnchanged(e.target.checked)} />
            Remind me even if nothing is new
          </label>
          {error && (
            <p role="alert" className="text-sm text-[var(--status-blocked-text)]">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Saving…" : editing ? "Save" : "Create routine"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
