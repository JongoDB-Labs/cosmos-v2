"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { UnsavedChangesGuard } from "@/components/ui/unsaved-changes-guard";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { FetchError } from "@/lib/query/json-fetcher";
import { notifyError } from "@/lib/errors/notify";
import { cn } from "@/lib/utils";
import type { CapacityUnit } from "@/lib/intervals/sprint-planning";
import { findingsByRow, treeOrder, type Row } from "@/lib/work-items/batch/editor";
import { discardPlan, getPlan, savePlan, type BatchDetail } from "./api";
import { PlanSetup } from "./plan-setup";
import { BatchGrid, type RowRef } from "./batch-grid";
import { ReviewTabs, type ReviewTab } from "./review-tabs";
import { CapacityTab } from "./capacity-tab";

export interface PlanEditorProps {
  orgId: string;
  orgSlug: string;
  projectId: string;
  projectKey: string;
  projectName: string;
  batchId: string;
  unit: CapacityUnit;
}

/** How long typing must pause before the plan is saved. */
export const AUTOSAVE_MS = 2000;

const STEPS = [
  { key: "setup", label: "Setup" },
  { key: "items", label: "Items" },
  { key: "review", label: "Review" },
] as const;
type Step = (typeof STEPS)[number]["key"];

type SaveState = "saved" | "dirty" | "saving" | "error";

/**
 * The draft plan editor. The server owns the plan: every save sends the
 * revision the page holds and gets back the saved rows, the server's findings
 * and the refs. A save from another tab in between makes the server answer 409,
 * and the page reloads the plan rather than overwrite it.
 *
 * Nothing here creates a work item. Review previews the plan (a timeline and
 * its effect on each sprint's capacity); creating the items comes later.
 */
export function PlanEditor({ orgId, orgSlug, projectId, projectKey, projectName, batchId, unit }: PlanEditorProps) {
  const router = useRouter();
  const qc = useQueryClient();
  const queryKey = useOrgQueryKey("work-item-batch", batchId);
  const plan = useQuery({ queryKey, queryFn: () => getPlan(orgId, projectId, batchId), refetchOnWindowFocus: false });
  // The editor shows its own messages (conflict, save failed), so no default toast.
  const saveMutation = useOrgMutation({
    mutationFn: (body: Parameters<typeof savePlan>[3]) => savePlan(orgId, projectId, batchId, body),
    invalidate: [["work-item-batches", projectId]],
    onError: () => undefined,
  });
  // mutateAsync keeps its identity across renders, so callbacks built on it do too.
  const sendSave = saveMutation.mutateAsync;
  const discardMutation = useOrgMutation({
    mutationFn: (revision: number) => discardPlan(orgId, projectId, batchId, revision),
    invalidate: [["work-item-batches", projectId]],
    onError: () => undefined,
  });

  // The page's copy of the plan. `server` is the last answer from the server.
  const [server, setServer] = useState<BatchDetail | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [piIntervalId, setPiIntervalId] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("setup");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  // Kept across steps, so going back to Review opens the tab left open.
  const [reviewTab, setReviewTab] = useState<ReviewTab>("list");
  // A row to focus in Items once the grid is on screen (a Timeline bar's row).
  const [focusRow, setFocusRow] = useState<RowRef | null>(null);

  // Edits made since the plan was loaded or last saved. A save adopts the
  // server's copy of the rows only when nothing was typed while it ran.
  const edits = useRef(0);
  // Bumped when the edit count is reset outside a save (Discard, or a plan
  // loaded from the server): a save already running then must not subtract
  // its count, or edits made later would be lost or forgotten edits resent.
  const resets = useRef(0);
  // Every edit, ever: only goes up. A reload adopts its answer only if no edit
  // happened while it ran.
  const editSeq = useRef(0);
  const inFlight = useRef<Promise<boolean> | null>(null);
  // What a save sends: the page's copy as of the last render.
  const latest = useRef({ rows, piIntervalId, server });
  useLayoutEffect(() => {
    latest.current = { rows, piIntervalId, server };
  }, [rows, piIntervalId, server]);

  const adopt = useCallback((detail: BatchDetail) => {
    // Update the ref now, not at the next render: a save waiting behind this
    // one must send the new revision, or the server refuses it as a conflict.
    const ordered = treeOrder(detail.rows);
    latest.current = { rows: ordered, piIntervalId: detail.piIntervalId, server: detail };
    setServer(detail);
    setRows(ordered);
    setPiIntervalId(detail.piIntervalId);
    resets.current += 1;
    edits.current = 0;
    setSaveState("saved");
  }, []);

  // First load, and every reload after a conflict.
  useEffect(() => {
    if (plan.data && (!server || plan.data.revision !== server.revision || plan.data.status !== server.status)) {
      if (edits.current === 0 || !server) adopt(plan.data);
    }
    // Only a new answer from the server should replace the page's copy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.data]);

  /** Load the plan again after a conflict. False, keeping the page's copy, when that fails. */
  const refetchPlan = plan.refetch;
  const reload = useCallback(async (): Promise<boolean> => {
    const fresh = await refetchPlan();
    if (fresh.isError || !fresh.data) return false;
    adopt(fresh.data);
    return true;
  }, [adopt, refetchPlan]);

  /**
   * Load the plan again after another tab saved it, but only when this page
   * has nothing to lose: no unsaved edit and no save running, at the click and
   * again when the answer comes. False, adopting nothing, otherwise. Its own
   * request, so the first-load effect never sees the answer.
   */
  const reloadIfUnchanged = useCallback(async (): Promise<boolean> => {
    if (edits.current !== 0 || inFlight.current) return false;
    const seq = editSeq.current;
    const revision = latest.current.server?.revision;
    let fresh: BatchDetail;
    try {
      fresh = await getPlan(orgId, projectId, batchId);
    } catch (err) {
      notifyError(err, "Couldn't reload the plan.");
      return false;
    }
    if (editSeq.current !== seq || edits.current !== 0 || inFlight.current || latest.current.server?.revision !== revision) return false;
    adopt(fresh);
    qc.setQueryData(queryKey, fresh);
    return true;
  }, [adopt, batchId, orgId, projectId, qc, queryKey]);

  const save = useCallback(async (): Promise<boolean> => {
    // Wait until no save is running. Several callers can be waiting at once (the
    // autosave timer and a step change); the first to wake starts its save, and
    // the rest see it and wait again, so two saves never send one revision.
    while (inFlight.current) await inFlight.current;
    const { rows: sendRows, piIntervalId: sendPi, server: base } = latest.current;
    if (!base || base.status !== "DRAFT" || edits.current === 0) return true;
    const sentAt = edits.current;
    const resetsAtSend = resets.current;
    setSaveState("saving");
    const run = (async () => {
      try {
        const detail = await sendSave({
          revision: base.revision,
          piIntervalId: sendPi,
          rows: sendRows,
        });
        if (detail.revision !== base.revision + 1) {
          // Someone saved again between this save and its answer: what came
          // back is not only ours. Reload rather than build on it.
          throw new FetchError(409, null, "conflict");
        }
        latest.current = { ...latest.current, server: detail };
        setServer(detail);
        qc.setQueryData(queryKey, detail);
        if (resets.current !== resetsAtSend) {
          // The count was reset while saving; it now holds only edits made since.
          if (edits.current === 0) setSaveState("saved");
        } else if (edits.current === sentAt) {
          // Nothing typed while saving: show what the server stored (a type
          // named in words becomes the type itself, repeats are removed).
          setRows(treeOrder(detail.rows));
          setPiIntervalId(detail.piIntervalId);
          edits.current = 0;
          setSaveState("saved");
        } else {
          edits.current -= sentAt;
          setSaveState("dirty");
        }
        return true;
      } catch (err) {
        if (err instanceof FetchError && err.status === 409) {
          if (await reload()) {
            toast.error("This plan changed in another tab or window. It was reloaded; your last edits here were not saved.");
          } else {
            setSaveState("error");
            toast.error("This plan changed in another tab or window, and it couldn't be reloaded. Your edits are still here; reload the page to see the saved plan.");
          }
          return false;
        }
        setSaveState("error");
        notifyError(err, "Couldn't save the plan.");
        return false;
      }
    })();
    inFlight.current = run;
    try {
      return await run;
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }, [qc, queryKey, reload, sendSave]);

  // Leaving the page (a link, or the browser's Back button) before the
  // autosave pause ends still saves what was typed.
  const saveRef = useRef(save);
  useLayoutEffect(() => {
    saveRef.current = save;
  }, [save]);
  useEffect(
    () => () => {
      if (edits.current > 0) void saveRef.current();
    },
    [],
  );

  // Autosave: after a pause in typing.
  useEffect(() => {
    if (saveState !== "dirty") return;
    const t = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [rows, piIntervalId, saveState, save]);

  const edit = useCallback((next: { rows?: Row[]; piIntervalId?: string | null }) => {
    edits.current += 1;
    editSeq.current += 1;
    if (next.rows) setRows(next.rows);
    if (next.piIntervalId !== undefined) setPiIntervalId(next.piIntervalId);
    setSaveState("dirty");
  }, []);

  // "Discard" when leaving with unsaved edits: forget them, so nothing saves them on the way out.
  const dropEdits = useCallback(() => {
    resets.current += 1;
    edits.current = 0;
    setSaveState("saved");
  }, []);

  const goTo = (next: Step) => {
    if (saveState === "dirty") void save();
    setStep(next);
  };

  const discard = async () => {
    if (!server) return;
    while (inFlight.current) await inFlight.current;
    try {
      await discardMutation.mutateAsync(latest.current.server?.revision ?? server.revision);
      edits.current = 0;
      setSaveState("saved");
      // Forget the cached draft, so going Back loads the discarded plan, not an editable copy.
      qc.removeQueries({ queryKey, exact: true });
      toast.success("Plan discarded.");
      router.push(`/${orgSlug}/projects/${projectKey}/plan-items`);
    } catch (err) {
      if (err instanceof FetchError && err.status === 409) {
        toast.error(
          (await reload())
            ? "This plan changed since you opened it. It was reloaded; discard again if you still want to."
            : "This plan changed since you opened it. Reload the page to see it.",
        );
        return;
      }
      notifyError(err, "Couldn't discard the plan.");
    }
  };

  const byRow = useMemo(() => findingsByRow(server?.findings ?? []), [server?.findings]);
  const backHref = `/${orgSlug}/projects/${projectKey}/plan-items`;

  if (plan.isPending && !server) return <PageSkeleton />;
  if (!server) {
    const notFound = plan.error instanceof FetchError && (plan.error.status === 404 || plan.error.status === 403);
    return (
      <PageShell title="Plan items">
        {notFound ? (
          <EmptyState title="Plan not found" description="It may have been discarded, or it belongs to someone else." />
        ) : (
          <LoadError onRetry={() => plan.refetch()} />
        )}
      </PageShell>
    );
  }

  const errors = server.findings.filter((f) => f.level === "error").length;
  const warnings = server.findings.length - errors;

  if (server.status !== "DRAFT") {
    return (
      <PageShell title="Plan items">
        <EmptyState
          title={server.status === "DISCARDED" ? "This plan was discarded" : "This plan's items were created"}
          description="It can no longer be edited."
          action={<Link href={backHref} className="text-sm underline">Back to your plans</Link>}
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      title={`Plan items: ${projectName}`}
      description={`${rows.length} ${rows.length === 1 ? "item" : "items"} drafted. Nothing is created in ${projectKey} yet.`}
      maxWidth="full"
      wrapActions
      actions={
        <div className="flex items-center gap-3">
          <SaveStatus state={saveState} onRetry={() => void save()} />
          <ConfirmButton variant="destructive" size="sm" onConfirm={() => void discard()} confirmLabel="Discard this plan?">
            Discard plan
          </ConfirmButton>
        </div>
      }
    >
      <UnsavedChangesGuard dirty={saveState !== "saved"} onSave={save} onDiscard={dropEdits} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link href={backHref} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Your plans
        </Link>
        <nav aria-label="Plan steps">
          <ol className="flex items-center gap-1">
            {STEPS.map((s, i) => (
              <li key={s.key}>
                <Button
                  variant={step === s.key ? "default" : "ghost"}
                  size="sm"
                  aria-current={step === s.key ? "step" : undefined}
                  onClick={() => goTo(s.key)}
                >
                  {i + 1}. {s.label}
                </Button>
              </li>
            ))}
          </ol>
        </nav>
      </div>

      {step === "setup" ? (
        <PlanSetup
          refs={server.refs}
          piIntervalId={piIntervalId}
          onPiChange={(id) => edit({ piIntervalId: id })}
          onNext={() => goTo("items")}
        />
      ) : step === "items" ? (
        <div className="space-y-3">
          <BatchGrid
            rows={rows}
            refs={server.refs}
            piIntervalId={piIntervalId}
            unit={unit}
            findings={byRow}
            onChange={(next) => edit({ rows: next })}
            focusRow={focusRow}
            onFocused={() => setFocusRow(null)}
          />
          <div className="flex justify-end">
            <Button onClick={() => goTo("review")}>Review</Button>
          </div>
        </div>
      ) : (
        <ReviewTabs
          rows={rows}
          refs={server.refs}
          piIntervalId={piIntervalId}
          tab={reviewTab}
          onTabChange={setReviewTab}
          onOpenRow={(row) => {
            setFocusRow(row);
            goTo("items");
          }}
          capacity={
            <CapacityTab
              orgId={orgId}
              projectId={projectId}
              batchId={batchId}
              unit={unit}
              savedRevision={server.revision}
              saved={saveState === "saved"}
              onReload={reloadIfUnchanged}
            />
          }
          findings={server.findings}
          byRow={byRow}
          checking={saveState !== "saved"}
          errors={errors}
          warnings={warnings}
          onEditRows={() => goTo("items")}
        />
      )}
    </PageShell>
  );
}

function SaveStatus({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === "error") {
    return (
      <span className="flex items-center gap-2 text-sm text-[var(--status-critical-text)]" role="status">
        Not saved
        <Button size="xs" variant="outline" onClick={onRetry}>Retry</Button>
      </span>
    );
  }
  const text = state === "saving" ? "Saving…" : state === "dirty" ? "Unsaved changes" : "All changes saved";
  return (
    <span className={cn("text-sm text-muted-foreground")} role="status" aria-live="polite">
      {text}
    </span>
  );
}
