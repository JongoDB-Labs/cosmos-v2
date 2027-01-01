"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { jsonFetch } from "@/lib/query/json-fetcher";
import type { Answer, ApprovalView } from "@/lib/mcp/approvals.server";
import { personRows } from "@/lib/mcp/person-name";
import { approvalWords } from "./approval-words";

const SETTLED: Record<Exclude<ApprovalView["status"], "PENDING">, { title: string; detail: string }> = {
  RUNNING: { title: "This is being done now", detail: "Check it in Cosmos in a moment." },
  DONE: { title: "Done", detail: "You approved this and it was carried out." },
  FAILED: { title: "This wasn't done", detail: "You approved it, but nothing was changed. Nothing more will happen." },
  DENIED: { title: "You turned this down", detail: "Nothing was changed." },
  EXPIRED: { title: "This request has expired", detail: "Nothing was changed. Ask the app again if you still want it." },
};

export function ApprovalCard({ view }: { view: ApprovalView }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [result, setResult] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const armed = useArmed(view.seen);
  const words = approvalWords(view.tool, view.args, view.targetCount, view.names, view.facts);

  async function send(decision: "approve" | "deny") {
    setBusy(decision);
    setError(null);
    try {
      const r = await jsonFetch<Answer>(`/api/approvals/${view.id}`, { method: "POST", body: JSON.stringify({ decision, seen: view.seen }) });
      if (r.outcome === "changed") {
        setError("This changed while you were looking at it. Check it again below before you answer.");
        router.refresh();
      } else setResult(r);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
    }
    setBusy(null);
  }

  const settled = result ? settledBy(result) : view.status === "PENDING" ? null : view.status === "DONE" ? doneWith(view.result) : SETTLED[view.status];
  if (settled) {
    return (
      <div role="status">
        <h1 className="text-lg font-semibold">{settled.title}</h1>
        <p className="mt-2 text-sm text-[var(--text-muted)]">{settled.detail} You can close this page and go back to {view.clientName}.</p>
      </div>
    );
  }

  const shown = view.targets.length;
  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-[var(--text-muted)] break-words">
          <span className="font-medium text-[var(--text)]">{view.clientName}</span> is asking, in {view.orgName}:
        </p>
        <p className="text-xs text-[var(--text-muted)]">That is the name this app gave itself. Cosmos hasn&apos;t checked it.</p>
        <h1 className="mt-3 text-lg font-semibold">{words.title}</h1>
        {words.detail && <p className="mt-1 text-sm">{words.detail}</p>}
      </div>

      <ul className="max-h-72 divide-y divide-[var(--border)] overflow-y-auto rounded-md border border-[var(--border)] text-sm" aria-label="What it would change">
        {view.targets.map((t) => (
          <li key={t.id} className="px-3 py-2 break-words">
            {t.label ?? <span className="text-[var(--text-muted)]">Something that&apos;s gone, or that you can&apos;t open</span>}
            {t.person && personRows(t.person).map((r) => (
              <span key={r.value} className={`block text-xs ${r.label === "Careful" ? "font-medium" : "text-[var(--text-muted)]"}`}>{r.label}: {r.value}</span>
            ))}
            {t.project === "none" && <span className="block text-xs text-[var(--text-muted)]">Not in a project</span>}
            {t.project && t.project !== "none" && <span className="block text-xs text-[var(--text-muted)]">Project: {t.project.name}</span>}
            {(t.key ?? (t.project && t.project !== "none" && t.project.key)) && (
              <span className="block text-xs text-[var(--text-muted)]">Project key: {t.key ?? (t.project as { key: string }).key}</span>
            )}
          </li>
        ))}
        {view.targetCount > shown && shown > 1 && (
          <li className="px-3 py-2 text-[var(--text-muted)]">and {view.targetCount - shown} more</li>
        )}
      </ul>

      {view.facts.excerpt && (
        <blockquote className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-[var(--border)] pl-3 text-sm text-[var(--text-muted)]" aria-label="What it says">
          {view.facts.excerpt}
        </blockquote>
      )}

      {words.changes.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm" aria-label="What changes">
          {words.changes.map((c) => <li key={c} className="break-words">{c}</li>)}
        </ul>
      )}

      {view.problem && <p role="alert" className="text-sm text-danger">{view.problem}</p>}
      <p className="text-xs text-[var(--text-muted)]">
        Nothing has changed yet. Approve only if you asked for this: text inside a ticket or document can trick an AI app into asking.
      </p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={busy !== null} onClick={() => send("deny")}>Don&apos;t allow</Button>
        {!view.problem && (
          <Button variant={words.destructive ? "destructive" : "default"} disabled={busy !== null || !armed} onClick={() => send("approve")}>
            {busy === "approve" ? "Working…" : "Approve"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** What it came to. "Done" alone would hide that some of several were left as they were. */
function doneWith(counts: { changed: number; skipped: number } | null): { title: string; detail: string } {
  if (!counts) return SETTLED.DONE;
  const { changed, skipped } = counts;
  return {
    title: skipped ? "Partly done" : "Done",
    detail: `You approved this. ${changed} ${changed === 1 ? "item was" : "items were"} changed${skipped ? ` and ${skipped} left as ${skipped === 1 ? "it was" : "they were"}` : ""}.`,
  };
}

/**
 * False for the first half second `showing` is in front of someone, and again
 * whenever it changes or they come back to it: a click or Enter meant for what
 * was there before must not land on Approve.
 */
function useArmed(showing: string, ms = 500): boolean {
  // What it is armed for, not whether: a change is unarmed from its first drawing.
  const [armedFor, setArmedFor] = useState<string | null>(null);
  useEffect(() => {
    let timer = setTimeout(() => setArmedFor(showing), ms);
    const again = () => {
      clearTimeout(timer);
      setArmedFor(null);
      timer = setTimeout(() => setArmedFor(showing), ms);
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [showing, ms]);
  return armedFor === showing;
}

function settledBy(r: Answer): { title: string; detail: string } {
  switch (r.outcome) {
    case "done": return doneWith(r.changed === undefined ? null : { changed: r.changed, skipped: r.skipped ?? 0 });
    case "denied": return SETTLED.DENIED;
    case "expired": return SETTLED.EXPIRED;
    case "failed": return { title: "This wasn't done", detail: r.reason };
    default: return { title: "This was already answered", detail: "Nothing more was changed." };
  }
}
