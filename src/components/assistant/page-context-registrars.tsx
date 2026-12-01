"use client";

/**
 * Tell the assistant what the user has open. Each of these writes one slot of
 * `usePageContextStore` while mounted and clears it (only if still its own
 * value) on unmount. They render nothing. The label is for the assistant's
 * chip only and is never sent; the server receives the id and checks it.
 */
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { usePageContextStore, type FilterIds } from "@/lib/assistant/page-context-store";

/** The open project. Rendered by the project layout with the id it resolved. */
export function ProjectPageContext({ id, name }: { id: string; name: string }) {
  useEffect(() => {
    const { set, clear } = usePageContextStore.getState();
    const token = set("project", { id, label: name });
    return () => clear("project", token);
  }, [id, name]);
  return null;
}

/** The open board: the resolved row id, never the URL slug. */
export function BoardPageContext({ id, name }: { id: string; name: string }) {
  useEffect(() => {
    const { set, clear } = usePageContextStore.getState();
    const token = set("board", { id, label: name });
    return () => clear("board", token);
  }, [id, name]);
  return null;
}

/**
 * The work item a card sheet shows. Set when it opens; NOT cleared when it
 * closes — the sheet is modal and covers the drawer, so "this" can only ever
 * mean the one opened last. Navigating away clears it (`clearIfNavigated`).
 */
export function useWorkItemPageContext(open: boolean, item: { id: string; label: string } | null) {
  const pathname = usePathname();
  const id = item?.id;
  const label = item?.label;
  useEffect(() => {
    if (!open || !id || !label) return;
    usePageContextStore.getState().set("workItem", { id, label, pathname });
  }, [open, id, label, pathname]);
}

/**
 * A board's filters, as structured ids. `ids` must hold ids and status keys
 * only — never the search text or a query string. Cleared on unmount.
 */
export function useFiltersPageContext(ids: FilterIds | null) {
  const pathname = usePathname();
  const key = ids ? JSON.stringify(ids) : "";
  useEffect(() => {
    if (!key) return;
    const parsed = JSON.parse(key) as FilterIds;
    const count =
      (parsed.assigneeIds?.length ?? 0) +
      (parsed.statusKeys?.length ?? 0) +
      (parsed.typeIds?.length ?? 0) +
      (parsed.labelIds?.length ?? 0);
    if (count === 0 && !parsed.others) return;
    const { set, clear } = usePageContextStore.getState();
    const token = set("filters", { ids: parsed, count, pathname });
    return () => clear("filters", token);
  }, [key, pathname]);
}
