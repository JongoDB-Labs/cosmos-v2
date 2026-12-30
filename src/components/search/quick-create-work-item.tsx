"use client";

import { useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { useCurrentUserId } from "@/lib/hooks/use-current-user";
import { FetchError, jsonFetch } from "@/lib/query/json-fetcher";
import { orgQueryKey } from "@/lib/query/keys";
import { notifyError } from "@/lib/errors/notify";
import { toast } from "sonner";
import { selectableTypes, useWorkItemTypes } from "@/hooks/use-work-item-types";
import { usePermissions } from "@/components/providers/permissions-provider";
import { Permission } from "@/lib/rbac/permissions";
import { entityUrl } from "@/lib/mentions/urls";
import type { OrgMember } from "@/types/models";
import {
  QuickLogError,
  UNPLANNED_LABEL,
  modEnter,
  readLastProject,
  rememberProject,
  saveQuickItem,
  saveQuickTime,
  splitTime,
  undoQuickItem,
  type QuickIntent,
} from "./quick-log";

export interface PaletteProject {
  id: string;
  key: string;
  name: string;
}

/** Waiting for projects, types or members can be cancelled; a save under way can't. */
export type QuickCreateBusy = "waiting" | "saving" | null;

export interface QuickCreateHandle {
  /** What Enter ("todo") and ⌘Enter ("done") in the title box do. */
  submit: (intent: QuickIntent) => void;
}

interface QuickCreateWorkItemProps {
  orgId: string;
  orgSlug: string;
  /** Title comes from the command input (reused as the work-item title). */
  title: string;
  /** The project of the page the palette was opened on. */
  prefilledProject: PaletteProject | null;
  /** All org projects, fetched lazily by the parent when this view opens. */
  projects: PaletteProject[];
  /** True until the parent can tell which project is the default. */
  projectsLoading: boolean;
  projectsFailed?: boolean;
  onRetryProjects?: () => void;
  onBusyChange?: (busy: QuickCreateBusy) => void;
  onClose: () => void;
  ref?: React.Ref<QuickCreateHandle>;
}

const fieldClass =
  "h-7 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus:ring-1 focus:ring-ring";

/** Long enough to read the ticket and still reach Undo. */
const TOAST_MS = 8_000;

/**
 * Pick the default type to preselect: the project's "task" type if present
 * (built-in keys end with `.task`), else the first type. Returns "" while the
 * list is still loading/empty.
 */
function defaultTypeId(types: { id: string; key: string }[]): string {
  if (types.length === 0) return "";
  const task = types.find((t) => t.key === "task" || t.key.endsWith(".task"));
  return (task ?? types[0]).id;
}

/**
 * In-palette capture form for "Create work item…". The title is driven by the
 * command input (passed in via `title`); this panel owns type / assignee / due
 * date / project, and the save. Enter files a to-do; ⌘Enter logs work already
 * done. Either way the person stays on the page they were on.
 */
export function QuickCreateWorkItem({
  orgId,
  orgSlug,
  title,
  prefilledProject,
  projects,
  projectsLoading,
  projectsFailed = false,
  onRetryProjects,
  onBusyChange,
  onClose,
  ref,
}: QuickCreateWorkItemProps) {
  const qc = useQueryClient();
  const { can } = usePermissions();

  // Each field keeps only what the person PICKED; the default is worked out on
  // every render. Copying a default into state is what used to save an item to
  // the first project in the list while showing the one you were in: the list
  // lands after this form opens, and the copy was taken too early.
  const [pickedProjectId, setPickedProjectId] = useState<string | null>(null);
  const [pickedTypeId, setPickedTypeId] = useState<string | null>(null);
  const [pickedAssigneeId, setPickedAssigneeId] = useState<string | null>(null); // "" is "Unassigned"
  const [dueDate, setDueDate] = useState("");

  const [lastProjectId] = useState(() => readLastProject(orgId));
  const project = projectsLoading
    ? null
    : (projects.find((p) => p.id === pickedProjectId) ??
      prefilledProject ??
      projects.find((p) => p.id === lastProjectId) ??
      projects[0] ??
      null);

  // The org's ACTUAL types (built-ins + custom). We submit the selected type's
  // id so a custom type (bare key like "feature") resolves on create.
  const { types: allTypes, isPending: typesPending } = useWorkItemTypes(orgId);
  // Creating only. The shadow types (Milestone, Goal, KPI, Objective, Key
  // Result, Risk) each duplicate a real table, so an item filed as one never
  // reaches the board that owns that concept.
  const workItemTypes = useMemo(() => selectableTypes(allTypes), [allTypes]);
  const workItemTypeId = workItemTypes.some((t) => t.id === pickedTypeId)
    ? pickedTypeId!
    : defaultTypeId(workItemTypes);

  // Null while loading. A failed read leaves the picker with only "me".
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [membersFailed, setMembersFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    jsonFetch<OrgMember[]>(`/api/v1/orgs/${orgId}/members`).then(
      (data) => !cancelled && setMembers(data),
      () => {
        if (cancelled) return;
        setMembers([]);
        setMembersFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  // Default the assignee to the person creating it, unless they aren't one of
  // the org's members (the server would refuse the item).
  const currentUserId = useCurrentUserId();
  const canBeAssigned = (userId: string) => membersFailed || !!members?.some((m) => m.userId === userId);
  const assigneeId = pickedAssigneeId ?? (currentUserId && canBeAssigned(currentUserId) ? currentUserId : "");

  // Time is about the past, so only a log takes it; a to-do keeps its title
  // whole. So does a log by someone who may not record time.
  const time = can(Permission.TIME_CREATE) ? splitTime(title) : null;

  // One press: what was asked for, held until everything it needs has loaded.
  const [attempt, setAttempt] = useState<{ intent: QuickIntent; title: string; hours: number | null; at: Date } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref, because a second press can arrive before the first one has rendered.
  const inFlight = useRef(false);
  const busy = attempt !== null;

  function submit(intent: QuickIntent) {
    const trimmed = title.trim();
    if (!trimmed || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    const logged = intent === "done" ? time : null;
    setAttempt({ intent, title: logged?.title ?? trimmed, hours: logged?.hours ?? null, at: new Date() });
    onBusyChange?.("waiting");
    if (projectsFailed) onRetryProjects?.();
  }
  useImperativeHandle(ref, () => ({ submit }));

  function finish(message: string | null) {
    inFlight.current = false;
    setAttempt(null);
    setSaving(false);
    setError(message);
    onBusyChange?.(null);
  }

  const ready = !projectsLoading && !typesPending && (pickedAssigneeId !== null || members !== null);
  const save = useEffectEvent(async ({ intent, title: savedTitle, hours, at }: NonNullable<typeof attempt>) => {
    if (!project) {
      finish(projectsFailed ? "Couldn't load your projects. Press the key again to retry." : "There's no project to save this to.");
      return;
    }
    setSaving(true);
    onBusyChange?.("saving");
    try {
      // The user id loads on its own; don't file it unassigned for being quick.
      const me = currentUserId ?? (pickedAssigneeId === null ? (await jsonFetch<{ id: string }>("/api/v1/me")).id : null);
      const assignTo = pickedAssigneeId ?? (me && canBeAssigned(me) ? me : "");
      const item = await saveQuickItem({
        orgId,
        project,
        intent,
        title: savedTitle,
        at,
        workItemTypeId: workItemTypeId || null,
        assigneeId: assignTo || null,
        assigneeIsDefault: pickedAssigneeId === null,
        dueDate,
      });
      // The item is saved from here on: time that fails is reported, never undone.
      let timeEntryId: string | null = null;
      let timeError: string | null = null;
      if (hours !== null) {
        try {
          timeEntryId = await saveQuickTime(orgId, item, hours, at);
        } catch (err) {
          timeError = err instanceof FetchError && err.message.trim() ? err.message : "check your connection.";
        }
      }
      rememberProject(orgId, project.id);
      refreshViews(project.id);
      finish(null);
      onClose();
      announce({
        item,
        projectKey: project.key,
        verb: intent === "done" ? "Logged" : "Created",
        // Asked for me, got nobody.
        lostAssignee: pickedAssigneeId === null && !item.assigneeId,
        hours,
        timeEntryId,
        timeError,
      });
    } catch (err) {
      finish(
        err instanceof QuickLogError || (err instanceof FetchError && err.message.trim())
          ? err.message
          : "Couldn't save this. Check your connection and try again.",
      );
    }
  });
  useEffect(() => {
    // The press happened earlier; this is the moment the data it needs is here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (attempt && ready) void save(attempt);
  }, [attempt, ready]);

  /** The page underneath stays put, so its lists have to pick the change up. */
  function refreshViews(projectId: string) {
    for (const parts of [["work-items", projectId], ["issues"], ["home"]]) {
      void qc.invalidateQueries({ queryKey: orgQueryKey(orgSlug, ...parts) });
    }
  }

  function announce({ item, projectKey, verb, lostAssignee, hours, timeEntryId, timeError }: {
    item: { id: string; projectId: string; ticketNumber: number; assigneeId: string | null };
    projectKey: string;
    verb: "Logged" | "Created";
    lostAssignee: boolean;
    hours: number | null;
    timeEntryId: string | null;
    timeError: string | null;
  }) {
    const ticket = `${projectKey}-${item.ticketNumber}`;
    const undo = async () => {
      try {
        await undoQuickItem(orgId, item, timeEntryId);
        refreshViews(item.projectId);
        toast.success(`Removed ${ticket}${timeEntryId ? " and its time" : ""}`);
      } catch (err) {
        if (err instanceof QuickLogError) toast.error(err.message);
        else notifyError(err, `Couldn't undo. ${ticket} is still there.`);
      }
    };
    const message = (
      <span>
        {verb}{" "}
        <Link href={entityUrl("workItem", { orgSlug, id: ticket })!} className="font-medium underline underline-offset-2">
          {ticket}
        </Link>
        {timeEntryId && ` with ${hours} h`}
        {lostAssignee && " unassigned: you can't be assigned this item."}
        {timeError && ` but not its ${hours} h of time: ${timeError}`}
      </span>
    );
    // Both permissions when there is time to remove: half an undo is no undo.
    const canUndo = can(Permission.ITEM_DELETE) && (!timeEntryId || can(Permission.TIME_DELETE));
    (lostAssignee || timeError ? toast.warning : toast.success)(message, {
      duration: TOAST_MS,
      // The countdown bar (globals.css) has to run as long as the toast does.
      style: { "--toast-duration": `${TOAST_MS}ms` } as React.CSSProperties,
      // Deleting is permanent and needs its own permission, which most members lack.
      ...(canUndo && { action: { label: "Undo", onClick: () => void undo() } }),
    });
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!e.repeat) submit("done");
    }
    // cmdk takes these keys for its list, which stopped Enter from pressing the
    // buttons here and the arrows from changing the pickers.
    if (["Enter", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) e.stopPropagation();
  }

  return (
    <div
      className="space-y-3 px-2 py-3"
      onKeyDown={handleKeyDown}
      role="group"
      aria-label="Create work item"
    >
      <p className="px-1 text-xs text-muted-foreground">
        New work item{" "}
        {title.trim() ? (
          <span className="font-medium text-foreground">
            “{title.trim()}”
          </span>
        ) : (
          <span className="italic">— type a title in the box above</span>
        )}
      </p>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label className="px-0.5 text-[11px]">Type</Label>
          <select
            aria-label="Type"
            value={workItemTypeId}
            onChange={(e) => setPickedTypeId(e.target.value)}
            className={fieldClass}
            disabled={busy || workItemTypes.length === 0}
          >
            {workItemTypes.length === 0 && <option value="">Loading…</option>}
            {workItemTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="px-0.5 text-[11px]">Project</Label>
          <select
            aria-label="Project"
            value={project?.id ?? ""}
            onChange={(e) => setPickedProjectId(e.target.value)}
            className={fieldClass}
            disabled={busy || !project}
          >
            {!project && (
              <option value="">
                {projectsLoading ? "Loading…" : projectsFailed ? "Couldn't load projects" : "No projects"}
              </option>
            )}
            {project &&
              projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.key} · {p.name}
                </option>
              ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="px-0.5 text-[11px]">Assignee</Label>
          <select
            aria-label="Assignee"
            value={assigneeId}
            onChange={(e) => setPickedAssigneeId(e.target.value)}
            className={fieldClass}
            disabled={busy}
          >
            <option value="">Unassigned</option>
            {membersFailed && currentUserId && <option value={currentUserId}>Me</option>}
            {members?.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.user?.displayName ?? m.user?.email ?? m.userId}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="px-0.5 text-[11px]">Due date</Label>
          <input
            type="date"
            aria-label="Due date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className={fieldClass}
            disabled={busy}
          />
        </div>
      </div>

      {time && (
        <p className="px-1 text-xs text-muted-foreground">
          {modEnter()} also logs <span className="font-medium text-foreground">{time.hours} h today, billable</span>, and
          takes the time out of the title
        </p>
      )}

      {error && (
        <p role="alert" className="px-1 text-xs text-[var(--status-critical-text)]">
          {error}
        </p>
      )}

      <p className="px-1 text-[11px] text-muted-foreground">
        ↵ creates a to-do · {modEnter()} logs it as done now, labelled “{UNPLANNED_LABEL}”
      </p>

      <div className="flex items-center justify-end gap-1.5">
        {busy && (
          <span role="status" className="mr-auto flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            {saving ? "Saving…" : "Loading, then saving…"}
          </span>
        )}
        <Button variant="ghost" size="xs" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="outline" size="xs" onClick={() => submit("done")} disabled={!title.trim() || busy}>
          Log as done
        </Button>
        <Button size="xs" onClick={() => submit("todo")} disabled={!title.trim() || busy}>
          Create
        </Button>
      </div>
    </div>
  );
}
