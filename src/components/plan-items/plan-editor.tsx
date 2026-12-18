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
import { FetchError, serverReason } from "@/lib/query/json-fetcher";
import { notifyError } from "@/lib/errors/notify";
import { cn } from "@/lib/utils";
import type { CapacityUnit } from "@/lib/intervals/sprint-planning";
import { entityUrl } from "@/lib/mentions/urls";
import { findingsByRow, refillDates, rowDepths, treeOrder, type RefillOffer, type Row } from "@/lib/work-items/batch/editor";
import { commitPlan, discardPlan, getPlan, savePlan, searchParents, type BatchDetail } from "./api";
import { PlanSetup } from "./plan-setup";
import { BatchGrid, type RowRef } from "./batch-grid";
import { ReviewTabs, type ReviewTab } from "./review-tabs";
import { CapacityTab } from "./capacity-tab";

/** A 409 that says the project moved (problem code `project_moved`), not that the plan changed. */
function isProjectMoved(err: unknown): boolean {
  if (!(err instanceof FetchError) || !err.body || typeof err.body !== "object") return false;
  const type = (err.body as { type?: unknown }).type;
  return typeof type === "string" && type.endsWith("#project_moved");
}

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

/** What a reload found: the plan, no answer (failed), or no plan (discarded or gone). */
type Reloaded = "ok" | "failed" | "gone";

/** While Create runs, and until the reload after a refusal settles, the page is frozen. */
type CreatePhase = "idle" | "creating" | "reconciling";

/** Shown under a refusal of Create by a permission. */
export const CREATE_FORBIDDEN_HINT = "You can't create these items as planned. Check the assignees, or ask an admin.";

/** "Story" -> "Stories", "Epic" -> "Epics". */
function plural(n: number, word: string) {
  if (n === 1) return word;
  return /[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`;
}

/**
 * The draft plan editor. The server owns the plan: every save sends the
 * revision the page holds and gets back the saved rows, the server's findings
 * and the refs. A save from another tab in between makes the server answer 409,
 * and the page reloads the plan rather than overwrite it.
 *
 * Review is the confirmation: it shows the server's last answer for the plan,
 * and Create sends that answer's revision and review hash. Nothing exists in
 * the project before that click; the server creates all the items or none.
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
  // Every row check shows once a save has come back.
  const [savedOnce, setSavedOnce] = useState(false);

  // Create. The warnings tick holds the review hash it was given for, so a new
  // answer (every save changes the revision, so the hash) clears it.
  const [tick, setTick] = useState<string | null>(null);
  const [phase, setPhase] = useState<CreatePhase>("idle");
  const frozen = phase !== "idle";
  const frozenRef = useRef(false);
  // Answers adopted so far: a 403 keeps Create off until the next one.
  const [answers, setAnswers] = useState(0);
  const [refusal, setRefusal] = useState<{ message: string; forbidden: boolean; atAnswer: number } | null>(null);
  // A reload after a refused Create failed: the page stays frozen until Retry works.
  const [reloadFailed, setReloadFailed] = useState(false);
  // The plan was discarded, or is gone, as a reload found it.
  const [gone, setGone] = useState(false);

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
    setAnswers((n) => n + 1);
    resets.current += 1;
    edits.current = 0;
    setSaveState("saved");
  }, []);

  // First load, and every reload after a conflict.
  useEffect(() => {
    if (plan.data && (!server || plan.data.revision !== server.revision || plan.data.status !== server.status)) {
      // Created is final: a late answer from before Create never undoes it.
      if (server?.status === "COMMITTED" && plan.data.status !== "COMMITTED") return;
      if (edits.current === 0 || !server) adopt(plan.data);
    }
    // Only a new answer from the server should replace the page's copy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.data]);

  /**
   * Load the plan again after a conflict. "failed" keeps the page's copy;
   * "gone" (a 404) means the plan was discarded or no longer exists, and the
   * page says so rather than offering to try again.
   */
  const refetchPlan = plan.refetch;
  const reloadPlan = useCallback(async (): Promise<Reloaded> => {
    const fresh = await refetchPlan();
    if (fresh.error instanceof FetchError && fresh.error.status === 404) {
      setGone(true);
      return "gone";
    }
    if (fresh.isError || !fresh.data) return "failed";
    adopt(fresh.data);
    if (fresh.data.status === "DISCARDED") {
      setGone(true);
      return "gone";
    }
    return "ok";
  }, [adopt, refetchPlan]);
  const reload = useCallback(async (): Promise<boolean> => (await reloadPlan()) !== "failed", [reloadPlan]);

  /**
   * Load the plan again after another tab saved it, but only when this page
   * has nothing to lose: no unsaved edit and no save running, at the click and
   * again when the answer comes. False, adopting nothing, otherwise. Its own
   * request, so the first-load effect never sees the answer.
   */
  const reloadIfUnchanged = useCallback(async (): Promise<boolean> => {
    if (frozenRef.current || edits.current !== 0 || inFlight.current) return false;
    const seq = editSeq.current;
    const revision = latest.current.server?.revision;
    let fresh: BatchDetail;
    try {
      fresh = await getPlan(orgId, projectId, batchId);
    } catch (err) {
      notifyError(err, "Couldn't reload the plan.");
      return false;
    }
    if (
      frozenRef.current ||
      editSeq.current !== seq ||
      edits.current !== 0 ||
      inFlight.current ||
      latest.current.server?.revision !== revision ||
      latest.current.server?.status !== "DRAFT"
    )
      return false;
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
        if (detail.status === "COMMITTED") {
          // The plan's items were created meanwhile (another tab): show them.
          adopt(detail);
          qc.setQueryData(queryKey, detail);
          return true;
        }
        if (detail.revision !== base.revision + 1) {
          // Someone saved again between this save and its answer: what came
          // back is not only ours. Reload rather than build on it.
          throw new FetchError(409, null, "conflict");
        }
        latest.current = { ...latest.current, server: detail };
        setServer(detail);
        setAnswers((n) => n + 1);
        setSavedOnce(true);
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
  }, [adopt, qc, queryKey, reload, sendSave]);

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
    // Nothing changes while Create runs (the grid is disabled too).
    if (frozenRef.current) return;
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
    if (frozenRef.current) return;
    if (saveState === "dirty") void save();
    setStep(next);
  };

  /**
   * Refill dates: replace the row's dates with its sprint's, only if the row
   * (found by tempId in the current rows) still has the offered sprint and
   * dates. A toast's button can't be disabled once shown, so a click while
   * Create runs does nothing here.
   */
  const refill = useCallback(
    (offer: RefillOffer) => {
      if (frozenRef.current) return;
      const { rows: now, server: srv } = latest.current;
      const sprint = srv?.refs.intervals.find((i) => i.id === offer.intervalId);
      const next = refillDates(now, offer, sprint);
      if (next) edit({ rows: next });
    },
    [edit],
  );
  const offerRefill = useCallback(
    (offer: RefillOffer) => {
      toast.info("This row kept its dates.", {
        description: "Use the new sprint's dates instead?",
        action: { label: "Refill dates", onClick: () => refill(offer) },
      });
    },
    [refill],
  );

  const parentSearch = useMemo(
    () => ({ batchId, find: (q: string, signal?: AbortSignal) => searchParents(orgId, projectId, batchId, q, signal) }),
    [batchId, orgId, projectId],
  );

  const create = async () => {
    const snap = latest.current.server;
    if (!snap || frozenRef.current) return;
    frozenRef.current = true;
    setPhase("creating");
    setRefusal(null);
    try {
      const out = await commitPlan(orgId, projectId, batchId, { revision: snap.revision, reviewHash: snap.reviewHash });
      void qc.invalidateQueries({ queryKey: listKey });
      // Another tab may have created a newer version of this plan: its rows,
      // not this page's copy, go with the result. Load the stored plan.
      const stored = out.alreadyCommitted ? await reloadPlan() : null;
      if (latest.current.server?.status !== "COMMITTED") {
        const done: BatchDetail = { ...snap, status: "COMMITTED", result: out.result, committedAt: snap.committedAt ?? new Date().toISOString() };
        adopt(done);
        qc.setQueryData(queryKey, done);
        if (stored === "failed") toast.error("These items were created earlier. Reload the page to see the full list.");
      }
      frozenRef.current = false;
      setPhase("idle");
    } catch (err) {
      const status = err instanceof FetchError ? err.status : null;
      if (status === 409 && isProjectMoved(err)) {
        // The project's tickets moved elsewhere: no reload will help. Say so.
        frozenRef.current = false;
        setPhase("idle");
        toast.error(serverReason((err as FetchError).body) ?? "This project moved to another project.");
        return;
      }
      if (status === 409 || status === 422) {
        // The plan changed, or has errors now: show the server's latest. Create
        // stays off until that reload has arrived.
        setTick(null);
        setPhase("reconciling");
        const got = await reloadPlan();
        if (got === "failed") {
          setReloadFailed(true);
          return;
        }
        frozenRef.current = false;
        setPhase("idle");
        if (got === "ok") toast.error("This plan changed. Review it again.");
        return;
      }
      if (status === 404) {
        setGone(true);
        frozenRef.current = false;
        setPhase("idle");
        return;
      }
      // 403: a policy refuses one of the assignees, or access changed. Other
      // failures (network, too many tries) leave the plan as it was; a retry
      // is safe, since the server answers a created plan with its result.
      setRefusal({
        message: err instanceof Error && err.message ? err.message : "Couldn't create the items.",
        forbidden: status === 403,
        atAnswer: answers,
      });
      frozenRef.current = false;
      setPhase("idle");
    }
  };

  const retryReload = async () => {
    const got = await reloadPlan();
    if (got === "failed") return;
    setReloadFailed(false);
    frozenRef.current = false;
    setPhase("idle");
  };

  const discard = async () => {
    if (!server || frozenRef.current) return;
    while (inFlight.current) await inFlight.current;
    try {
      const after = await discardMutation.mutateAsync(latest.current.server?.revision ?? server.revision);
      if (after.status === "COMMITTED") {
        // Its items were created meanwhile: show them, never "discarded".
        if ((await reloadPlan()) === "failed") toast.error("This plan's items were already created. Reload the page to see them.");
        return;
      }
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
  // What Review shows and Create sends: the server's last answer, in tree order.
  const reviewedRows = useMemo(() => treeOrder(server?.rows ?? []), [server?.rows]);
  const backHref = `/${orgSlug}/projects/${projectKey}/plan-items`;
  const listKey = useOrgQueryKey("work-item-batches", projectId);

  if (gone) {
    return (
      <PageShell title="Plan items">
        <EmptyState
          title="This plan was discarded"
          description="It no longer exists, or it was discarded in another tab or window."
          action={<Link href={backHref} className="text-sm underline">Back to your plans</Link>}
        />
      </PageShell>
    );
  }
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

  if (server.status === "COMMITTED") {
    return <PlanDone server={server} orgSlug={orgSlug} projectKey={projectKey} projectName={projectName} backHref={backHref} />;
  }
  if (server.status !== "DRAFT") {
    return (
      <PageShell title="Plan items">
        <EmptyState
          title="This plan was discarded"
          description="It can no longer be edited."
          action={<Link href={backHref} className="text-sm underline">Back to your plans</Link>}
        />
      </PageShell>
    );
  }

  const ticked = warnings === 0 || tick === server.reviewHash;
  const blocked = refusal?.forbidden === true && refusal.atAnswer === answers;
  const canCreate =
    reviewedRows.length > 0 && errors === 0 && saveState === "saved" && ticked && !frozen && !blocked && !reloadFailed;

  return (
    <PageShell
      title={`Plan items: ${projectName}`}
      description={`${rows.length} ${rows.length === 1 ? "item" : "items"} drafted. Nothing is created in ${projectKey} yet.`}
      maxWidth="full"
      wrapActions
      actions={
        <div className="flex items-center gap-3">
          <SaveStatus state={saveState} onRetry={() => void save()} />
          <ConfirmButton variant="destructive" size="sm" onConfirm={() => void discard()} confirmLabel="Discard this plan?" disabled={frozen}>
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
                  disabled={frozen}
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
          rows={rows}
          onRowsChange={(next) => edit({ rows: next })}
          frozen={frozen}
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
            revealChecks={savedOnce}
            frozen={frozen}
            onRefillOffer={offerRefill}
            parentSearch={parentSearch}
            projectKey={projectKey}
          />
          <div className="flex justify-end">
            <Button onClick={() => goTo("review")} disabled={frozen}>Review</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
        <ReviewTabs
          rows={rows}
          reviewedRows={reviewedRows}
          startingStatus={server.startingStatus}
          projectKey={projectKey}
          unit={unit}
          frozen={frozen}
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
              frozen={frozen}
            />
          }
          findings={server.findings}
          byRow={byRow}
          checking={saveState !== "saved"}
          errors={errors}
          warnings={warnings}
          onEditRows={() => goTo("items")}
        />
        <CreatePanel
          rows={reviewedRows}
          refs={server.refs}
          projectKey={projectKey}
          warnings={warnings}
          errors={errors}
          checking={saveState !== "saved"}
          ticked={tick === server.reviewHash}
          onTick={(on) => setTick(on ? server.reviewHash : null)}
          canCreate={canCreate}
          phase={phase}
          refusal={refusal}
          reloadFailed={reloadFailed}
          onCreate={() => void create()}
          onRetry={() => void retryReload()}
        />
        </div>
      )}
    </PageShell>
  );
}

/**
 * The confirmation: what Create will make, the warnings tick, and the button.
 * Everything here is from the server's last answer for the plan.
 */
function CreatePanel({
  rows,
  refs,
  projectKey,
  warnings,
  errors,
  checking,
  ticked,
  onTick,
  canCreate,
  phase,
  refusal,
  reloadFailed,
  onCreate,
  onRetry,
}: {
  rows: Row[];
  refs: BatchDetail["refs"];
  projectKey: string;
  warnings: number;
  errors: number;
  checking: boolean;
  ticked: boolean;
  onTick: (on: boolean) => void;
  canCreate: boolean;
  phase: CreatePhase;
  refusal: { message: string; forbidden: boolean } | null;
  reloadFailed: boolean;
  onCreate: () => void;
  onRetry: () => void;
}) {
  const typeName = new Map(refs.types.map((t) => [t.id, t.name]));
  const counts = new Map<string, number>();
  for (const r of rows) {
    const name = (r.workItemTypeId ? typeName.get(r.workItemTypeId) : r.typeName) ?? "Untyped";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const n = rows.length;
  const parts = [...counts].map(([name, k]) => `${k} ${plural(k, name)}`).join(", ");
  const label = `Create ${n} ${n === 1 ? "item" : "items"}`;
  return (
    <section aria-label="Create" className="space-y-3 rounded-md border p-4">
      <p className="text-sm font-medium">
        {label}
        {parts ? `: ${parts}` : ""} in {projectKey}.
      </p>
      <p className="text-sm text-muted-foreground">Nothing is created until you click {label}. All of them are created, or none.</p>
      {errors > 0 ? (
        <p className="text-sm text-[var(--status-critical-text)]">Fix the problems first.</p>
      ) : null}
      {warnings > 0 ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={ticked}
            disabled={phase !== "idle" || checking}
            onChange={(e) => onTick(e.target.checked)}
          />
          I&apos;ve checked the {warnings} {warnings === 1 ? "warning" : "warnings"}
        </label>
      ) : null}
      {refusal ? (
        <div role="alert" className="text-sm text-[var(--status-critical-text)]">
          <p>{refusal.message}</p>
          {refusal.forbidden ? <p>{CREATE_FORBIDDEN_HINT}</p> : null}
        </div>
      ) : null}
      {reloadFailed ? (
        <p role="alert" className="flex items-center gap-2 text-sm text-[var(--status-critical-text)]">
          This plan changed, and it couldn&apos;t be loaded again.
          <Button size="xs" variant="outline" onClick={onRetry}>Retry</Button>
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <Button onClick={onCreate} disabled={!canCreate}>
          {phase === "creating" ? "Creating…" : label}
        </Button>
        <span className="text-sm text-muted-foreground" role="status" aria-live="polite">
          {phase === "creating" ? "Creating…" : phase === "reconciling" ? "Loading the latest plan…" : ""}
        </span>
      </div>
    </section>
  );
}

/** The plan's items, created: ticket keys with links, from the stored result. */
function PlanDone({
  server,
  orgSlug,
  projectKey,
  projectName,
  backHref,
}: {
  server: BatchDetail;
  orgSlug: string;
  projectKey: string;
  projectName: string;
  backHref: string;
}) {
  const rows = treeOrder(server.rows);
  const depths = rowDepths(rows);
  const typeName = new Map(server.refs.types.map((t) => [t.id, t.name]));
  const result = server.result ?? {};
  const made = rows.filter((r) => result[r.tempId]);
  return (
    <PageShell title={`Plan items: ${projectName}`} description={`${made.length} ${made.length === 1 ? "item was" : "items were"} created in ${projectKey}.`}>
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">Done</h2>
        <ul className="divide-y rounded-md border" aria-label="Created items">
          {made.map((r) => {
            const item = result[r.tempId];
            const key = `${projectKey}-${item.ticketNumber}`;
            const type = r.workItemTypeId ? typeName.get(r.workItemTypeId) : undefined;
            return (
              <li key={r.tempId} className="flex items-baseline gap-3 px-3 py-2" style={{ paddingLeft: `${0.75 + (depths.get(r.tempId) ?? 0) * 1.5}rem` }}>
                <Link href={entityUrl("workItem", { orgSlug, id: item.id })!} className="font-medium underline">
                  {key}
                </Link>
                <span>{(r.title ?? "").trim()}</span>
                {type ? <span className="text-xs uppercase tracking-wide text-muted-foreground">{type}</span> : null}
              </li>
            );
          })}
        </ul>
        <Link href={backHref} className="text-sm underline">Back to your plans</Link>
      </div>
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
