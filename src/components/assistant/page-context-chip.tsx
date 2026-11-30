"use client";

/**
 * "Using: Falcon Program · Kanban · #12 (last opened) · 2 filters" above the
 * assistant's composer: what the agent will be told about the page, with a × per
 * part and a switch for the whole thing.
 *
 * It shows exactly what the next send carries (`contextForSend`), so a part
 * that would not be sent (filters on a page with no board) is not shown. A part
 * the server could not use last time is struck through, with one tooltip for
 * "doesn't exist" and "not allowed" alike.
 */
import { X } from "lucide-react";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { useBrand } from "@/components/providers/brand-provider";
import {
  contextForSend,
  currentParts,
  filterSignature,
  usePageContextStore,
  type AcceptedContext,
  type ContextBody,
} from "@/lib/assistant/page-context-store";


type PartKey = "project" | "board" | "workItem" | "filters";

/** Did the server drop this exact value on the last send? */
function struck(
  key: PartKey,
  current: string,
  last: { sent: ContextBody; accepted: AcceptedContext | null } | null,
): boolean {
  if (!last?.accepted) return false;
  const a = last.accepted;
  const s = last.sent;
  if (key === "project") return s.projectId === current && a.projectId === false;
  if (key === "board") return s.boardId === current && a.boardId === false;
  if (key === "workItem") return s.workItemId === current && a.workItemId === false;
  return !!s.filters && filterSignature(s.filters) === current && (a.filters === "none" || a.filters === "some" || a.filters === false);
}

export function PageContextChip() {
  // The product's own name for its agent; same words for "missing" and "not allowed".
  const { agentName } = useBrand();
  const CANT_USE = `${agentName} can't use this here`;
  const pathname = usePathname() ?? "";
  const state = usePageContextStore();
  const { off, setOff, mute, last } = state;

  if (off) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="page-context-chip">
        <span>Page context off</span>
        <button
          type="button"
          onClick={() => setOff(false)}
          className="rounded px-1 underline-offset-2 hover:underline"
          aria-label="Turn page context on"
        >
          Turn on
        </button>
      </div>
    );
  }

  const body = contextForSend(state, pathname);
  const parts = currentParts(state, pathname);
  const shown: { key: PartKey; text: string; id: string }[] = [];
  if (body?.projectId && parts.project) shown.push({ key: "project", text: parts.project.label, id: parts.project.id });
  if (body?.boardId && parts.board) shown.push({ key: "board", text: parts.board.label, id: parts.board.id });
  if (body?.workItemId && parts.workItem)
    shown.push({ key: "workItem", text: `${parts.workItem.label} (last opened)`, id: parts.workItem.id });
  if (body?.filters && parts.filters) {
    const n = parts.filters.count;
    shown.push({ key: "filters", text: `${n} filter${n === 1 ? "" : "s"}`, id: filterSignature(body.filters) });
  }
  if (shown.length === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="page-context-chip"
      aria-label={`Page context ${agentName} will use`}
    >
      <span>Using:</span>
      {shown.map((p) => {
        const dropped = struck(p.key, p.id, last);
        return (
          <span
            key={p.key}
            data-part={p.key}
            title={dropped ? CANT_USE : undefined}
            className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-1.5 py-0.5"
          >
            <span className={cn("max-w-40 truncate", dropped && "line-through")}>{p.text}</span>
            {dropped && <span className="sr-only">({CANT_USE})</span>}
            <button
              type="button"
              onClick={() => mute(p.key)}
              className="rounded p-0.5 hover:bg-muted-foreground/20"
              aria-label={`Don't use ${p.text}`}
            >
              <X className="size-3" />
            </button>
          </span>
        );
      })}
      <button
        type="button"
        onClick={() => setOff(true)}
        className="rounded px-1 underline-offset-2 hover:underline"
        aria-label="Turn page context off"
      >
        Turn off
      </button>
    </div>
  );
}
