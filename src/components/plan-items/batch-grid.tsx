"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, AlertTriangle, ArrowLeftToLine, ArrowRightToLine, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect, type SearchableOption } from "@/components/ui/searchable-select";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import { cn } from "@/lib/utils";
import { datesFromInterval } from "@/lib/intervals/fill-dates";
import type { CapacityUnit } from "@/lib/intervals/sprint-planning";
import type { BatchFinding } from "@/lib/openapi/schemas/work-item-batch";
import { BATCH_MAX_BODY_BYTES, BATCH_MAX_ROWS } from "@/lib/openapi/schemas/work-item-batch";
import { useOrgQueryKey } from "@/lib/query/keys";
import {
  blankRow,
  fillMissingTeam,
  indentRow,
  limitTags,
  insertRowAfter,
  subtreeEnd,
  outdentRow,
  removeRow,
  rowChecks,
  rowDepths,
  rowsFromPaste,
  treeOrder,
  type RefillOffer,
  type RowCheck,
  type Row,
} from "@/lib/work-items/batch/editor";
import type { BatchParent, BatchRefs } from "./api";

const NONE = "__none__";
const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

export interface BatchGridProps {
  rows: Row[];
  refs: BatchRefs;
  piIntervalId: string | null;
  unit: CapacityUnit;
  /** The server's findings, by row. */
  findings: Map<string, BatchFinding[]>;
  onChange: (rows: Row[]) => void;
  /** Focus this row's title once the grid is on screen (opened from the Timeline). */
  focusRow?: RowRef | null;
  onFocused?: () => void;
  /** Every row check shows, not only those of fields edited here (a save came back). */
  revealChecks?: boolean;
  /** True while the plan's items are being created: nothing can be edited. */
  frozen?: boolean;
  /** A row with dates got another sprint: offer to replace its dates with the sprint's. */
  onRefillOffer?: (offer: RefillOffer) => void;
  /** Search existing items to plan a row under. Without it, no search is offered. */
  parentSearch?: ParentSearch;
  /** For ticket keys ("KEY-12"). */
  projectKey?: string;
}

export interface ParentSearch {
  /** Keys the search's cache, with the text. */
  batchId: string;
  find: (q: string, signal?: AbortSignal) => Promise<BatchParent[]>;
}

/** A row by its index in the plan, with the tempId it had then. */
export interface RowRef {
  index: number;
  tempId: string;
}

/** The sprints a row may use: the PI and its sprints when a PI is chosen, else every interval. */
export function sprintChoices(refs: BatchRefs, piIntervalId: string | null) {
  if (!piIntervalId) return refs.intervals;
  return refs.intervals.filter((i) => i.id === piIntervalId || i.parentId === piIntervalId);
}

/**
 * Step 2: one row per item. Rows nest under the row above with Indent;
 * pasting several lines from a spreadsheet into a title adds one row per line.
 */
/** Which edited field shows which row check. */
const CHECKED_BY: Partial<Record<keyof Row, RowCheck["field"][]>> = {
  title: ["title"],
  workItemTypeId: ["workItemTypeId"],
  typeName: ["workItemTypeId"],
  startDate: ["startDate"],
  dueDate: ["startDate"],
  storyPoints: ["storyPoints"],
  estimateHours: ["estimateHours"],
};

export function BatchGrid({
  rows,
  refs,
  piIntervalId,
  unit,
  findings,
  onChange,
  focusRow,
  onFocused,
  revealChecks = false,
  frozen = false,
  onRefillOffer,
  parentSearch,
  projectKey,
}: BatchGridProps) {
  const tableRef = useRef<HTMLTableElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // Fields edited here, as "tempId:field": their row checks show at once.
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  // Existing items picked here, so the row can name them before a save returns them.
  const [picked, setPicked] = useState<ReadonlyMap<string, BatchParent>>(() => new Map());
  // Where focus goes once the rows on screen change: a row's title, or Add item.
  const focusNext = useRef<{ tempId: string } | "add" | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    if (target === "add") {
      addRef.current?.focus();
      return;
    }
    const tr = [...(tableRef.current?.querySelectorAll<HTMLTableRowElement>("tbody > tr[data-row]") ?? [])].find(
      (t) => t.dataset.row === target.tempId,
    );
    tr?.querySelector<HTMLInputElement>('input[aria-label^="Title, "]')?.focus();
  }, [rows]);
  useEffect(() => {
    if (!focusRow) return;
    // By index while that row still has the same tempId (a draft may repeat
    // a tempId); else the first row with that tempId.
    const trs = [...(tableRef.current?.querySelectorAll<HTMLTableRowElement>("tbody > tr[data-row]") ?? [])];
    const tr = trs[focusRow.index]?.dataset.row === focusRow.tempId ? trs[focusRow.index] : trs.find((t) => t.dataset.row === focusRow.tempId);
    const input = tr?.querySelector<HTMLInputElement>('input[aria-label^="Title, "]');
    if (input) {
      input.focus();
      input.scrollIntoView?.({ block: "center" });
    }
    onFocused?.();
  }, [focusRow, onFocused]);
  const depths = useMemo(() => rowDepths(rows), [rows]);
  const typeOptions: SearchableOption[] = useMemo(
    () => {
      // Two types with one name are told apart by their key.
      const count = new Map<string, number>();
      for (const t of refs.types) count.set(t.name.toLowerCase(), (count.get(t.name.toLowerCase()) ?? 0) + 1);
      return refs.types.map((t) => ({
        value: t.id,
        label: (count.get(t.name.toLowerCase()) ?? 0) > 1 ? `${t.name} (${t.key})` : t.name,
      }));
    },
    [refs.types],
  );
  const teamOptions: SearchableOption[] = useMemo(
    () => [{ value: NONE, label: "No team" }, ...refs.teams.map((t) => ({ value: t.id, label: t.name }))],
    [refs.teams],
  );
  const sprints = useMemo(() => sprintChoices(refs, piIntervalId), [refs, piIntervalId]);
  const sprintOptions: SearchableOption[] = useMemo(
    () => [{ value: NONE, label: "No sprint" }, ...sprints.map((s) => ({ value: s.id, label: s.name }))],
    [sprints],
  );
  const existingParents = useMemo(() => new Map([...picked, ...refs.parents.map((p) => [p.id, p] as const)]), [refs.parents, picked]);
  const typeName = useMemo(() => new Map(refs.types.map((t) => [t.id, t.name])), [refs.types]);

  const update = (index: number, patch: Partial<Row>) => {
    const next = [...rows];
    next[index] = { ...rows[index], ...patch };
    const fields = Object.keys(patch).flatMap((k) => CHECKED_BY[k as keyof Row] ?? []);
    if (fields.length) setTouched((t) => new Set([...t, ...fields.map((f) => `${rows[index].tempId}:${f}`)]));
    onChange(next);
  };

  /** A new list of rows that adds one: focus goes to the new row's title. */
  const added = (next: Row[]) => {
    const had = new Set(rows.map((r) => r.tempId));
    const fresh = next.find((r) => !had.has(r.tempId));
    if (fresh) focusNext.current = { tempId: fresh.tempId };
    onChange(next);
  };

  /** Remove a row: focus goes to the next row's title, else the previous one, else Add item. */
  const remove = (index: number) => {
    const after = rows[index + 1] ?? rows[index - 1];
    focusNext.current = after ? { tempId: after.tempId } : "add";
    onChange(removeRow(rows, rows[index].tempId));
  };

  const pickSprint = (index: number, id: string | null) => {
    const row = rows[index];
    const sprint = id ? refs.intervals.find((i) => i.id === id) : undefined;
    // Fill empty dates from the sprint; a date already set is kept.
    const fill = datesFromInterval({ startDate: row.startDate ?? "", dueDate: row.dueDate ?? "" }, sprint);
    update(index, { intervalId: id, ...fill });
    // A row that had dates got another sprint: offer its dates instead.
    // Clearing a sprint never changes dates.
    if (id && sprint && id !== (row.intervalId ?? null) && (row.startDate || row.dueDate)) {
      onRefillOffer?.({
        tempId: row.tempId,
        intervalId: id,
        startDate: fill.startDate ?? row.startDate ?? null,
        dueDate: fill.dueDate ?? row.dueDate ?? null,
      });
    }
  };

  const pickParent = (index: number, p: BatchParent | null) => {
    if (p) setPicked((m) => new Map(m).set(p.id, p));
    // The row (with its own rows) leaves its old parent: redraw the tree, so
    // Indent and Outdent work on what the grid shows.
    const next = [...rows];
    next[index] = { ...rows[index], parent: p ? { itemId: p.id } : null };
    onChange(treeOrder(next));
  };

  const checksOf = (row: Row) => {
    const server = new Set((findings.get(row.tempId) ?? []).map((f) => f.field));
    // The server's word wins: a field it already names shows only its finding.
    const out = new Map<string, RowCheck>();
    for (const c of rowChecks(row)) {
      if (server.has(c.field) || (c.field === "workItemTypeId" && server.has("typeName"))) continue;
      if (revealChecks || touched.has(`${row.tempId}:${c.field}`)) out.set(c.field, c);
    }
    return out;
  };

  const paste = (index: number, e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = rowsFromPaste(e.clipboardData.getData("text/plain"), refs, rows[index].parent ?? null);
    if (!pasted) return;
    e.preventDefault();
    if (pasted.length === 0) {
      toast.error("Nothing to add: the pasted rows had no titles.");
      return;
    }
    // Into a blank row (no title, nothing else set, no children): replace it.
    // Otherwise add after the row and its children. Rows already in the plan are never dropped.
    const target = rows[index];
    const blank =
      Object.entries(target).every(
        ([k, v]) => k === "tempId" || k === "parent" || v == null || v === "" || (Array.isArray(v) && v.length === 0),
      ) &&
      !(target.title ?? "").trim() &&
      subtreeEnd(rows, index) === index + 1;
    const room = BATCH_MAX_ROWS - rows.length + (blank ? 1 : 0);
    const fits = pasted.slice(0, room);
    const next = [...rows];
    next.splice(blank ? index : subtreeEnd(rows, index), blank ? 1 : 0, ...fits);
    // A save sends the whole plan; refuse a paste that would make it too big to save.
    const bytes = new TextEncoder().encode(JSON.stringify({ revision: 0, piIntervalId: null, rows: next })).length;
    if (bytes > BATCH_MAX_BODY_BYTES * 0.95) {
      toast.error("That paste is too large to save with this plan. Paste fewer rows or shorter descriptions.");
      return;
    }
    if (fits.length < pasted.length) {
      toast.error(`A plan holds at most ${BATCH_MAX_ROWS} items. Only the first ${fits.length} pasted rows were added.`);
    }
    onChange(next);
  };

  const full = rows.length >= BATCH_MAX_ROWS;
  const errorsAbout = (tempId: string) => findings.get(tempId) ?? [];

  return (
    <fieldset disabled={frozen} className="m-0 min-w-0 space-y-2 border-0 p-0">
      <p className="text-sm text-muted-foreground">
        Tip: paste rows from a spreadsheet into a title. With a header row (Title, Type, Team, Assignees, Tags, Sprint,
        Start, Due, Points, Hours, Priority) each column fills its field.
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table ref={tableRef} className="w-full min-w-[2030px] table-fixed text-sm" aria-label="Planned items">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-8 px-2 py-2" scope="col"><span className="sr-only">Checks</span></th>
              <th className="w-[300px] px-2 py-2" scope="col">Title</th>
              <th className="w-56 px-2 py-2" scope="col">Parent</th>
              <th className="w-36 px-2 py-2" scope="col">Type</th>
              <th className="w-36 px-2 py-2" scope="col">Team</th>
              <th className="w-48 px-2 py-2" scope="col">Assignees</th>
              <th className="w-40 px-2 py-2" scope="col">Tags</th>
              <th className="w-36 px-2 py-2" scope="col">Sprint</th>
              <th className="w-40 px-2 py-2" scope="col">Start</th>
              <th className="w-40 px-2 py-2" scope="col">Due</th>
              <th className="w-24 px-2 py-2" scope="col">{unit === "points" ? "Points" : "Hours"}</th>
              <th className="w-32 px-2 py-2" scope="col">Priority</th>
              <th className="w-32 px-2 py-2" scope="col"><span className="sr-only">Row actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const depth = depths.get(row.tempId) ?? 0;
              const about = errorsAbout(row.tempId);
              const label = (row.title ?? "").trim() || `row ${index + 1}`;
              const teamMembers = row.teamId ? new Set(refs.people.filter((p) => p.teamIds.includes(row.teamId!)).map((p) => p.userId)) : null;
              const people = [...refs.people].sort((a, b) =>
                teamMembers ? Number(teamMembers.has(b.userId)) - Number(teamMembers.has(a.userId)) : 0,
              );
              const existing = row.parent && "itemId" in row.parent ? existingParents.get(row.parent.itemId) : undefined;
              const treeParent = row.parent && "tempId" in row.parent ? rows.find((r) => r.tempId === (row.parent as { tempId: string }).tempId) : undefined;
              const checks = checksOf(row);
              const checkId = (field: string) => `check-${row.tempId}-${field}`;
              const describedBy = (field: RowCheck["field"]) => (checks.has(field) ? checkId(field) : undefined);
              const checkLine = (field: RowCheck["field"]) =>
                checks.has(field) ? (
                  <p id={checkId(field)} className="mt-1 text-xs text-[var(--status-critical-text)]">
                    {checks.get(field)!.message}
                  </p>
                ) : null;
              return (
                <tr key={row.tempId} className="border-t align-top" data-row={row.tempId}>
                  <td className="px-2 py-2">
                    <RowChecks findings={about} />
                  </td>
                  <td className="px-2 py-1.5">
                    <div style={{ paddingLeft: `${depth * 1.25}rem` }}>
                      <Input
                        aria-label={`Title, ${label}`}
                        value={row.title ?? ""}
                        placeholder="Title"
                        maxLength={500}
                        aria-describedby={describedBy("title")}
                        onChange={(e) => update(index, { title: e.target.value })}
                        onPaste={(e) => paste(index, e)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !full) {
                            e.preventDefault();
                            added(insertRowAfter(rows, index));
                          }
                        }}
                      />
                      {checkLine("title")}
                    </div>
                  </td>
                  <td className="px-2 py-1.5">
                    <ParentCell
                      label={label}
                      treeParent={treeParent ? (treeParent.title ?? "").trim() || "a row above" : null}
                      existing={row.parent && "itemId" in row.parent ? (existing ?? null) : undefined}
                      ticketKey={(n) => (projectKey ? `${projectKey}-${n}` : `#${n}`)}
                      typeName={typeName}
                      search={parentSearch}
                      onPick={(p) => pickParent(index, p)}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <SearchableSelect
                      size="sm"
                      aria-label={`Type, ${label}`}
                      aria-describedby={describedBy("workItemTypeId")}
                      value={row.workItemTypeId ?? null}
                      placeholder={row.typeName ? `“${row.typeName}”?` : "Type"}
                      onValueChange={(v) => update(index, { workItemTypeId: v ?? undefined, typeName: undefined })}
                      options={typeOptions}
                      className="w-full"
                    />
                    {checkLine("workItemTypeId")}
                  </td>
                  <td className="px-2 py-1.5">
                    <SearchableSelect
                      size="sm"
                      aria-label={`Team, ${label}`}
                      value={row.teamId ?? NONE}
                      onValueChange={(v) => update(index, { teamId: !v || v === NONE ? null : v })}
                      options={teamOptions}
                      className="w-full"
                      disabled={!refs.projectAccess}
                      longLabels
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <SearchableMultiSelect
                      size="sm"
                      aria-label={`Assignees, ${label}`}
                      value={row.assigneeIds ?? []}
                      onValueChange={(v) => update(index, { assigneeIds: v.slice(0, 10) })}
                      options={people.map((p) => ({
                        value: p.userId,
                        label: p.displayName,
                        description: teamMembers?.has(p.userId) ? "In this team" : undefined,
                      }))}
                      placeholder="Unassigned"
                      className="w-full"
                      disabled={!refs.projectAccess}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <TagsCell label={label} tags={row.tags ?? []} onCommit={(tags) => update(index, { tags })} />
                  </td>
                  <td className="px-2 py-1.5">
                    <SearchableSelect
                      size="sm"
                      aria-label={`Sprint, ${label}`}
                      value={row.intervalId ?? NONE}
                      onValueChange={(v) => pickSprint(index, !v || v === NONE ? null : v)}
                      options={sprintOptions}
                      className="w-full"
                      disabled={!refs.sprintAccess}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      type="date"
                      aria-label={`Start, ${label}`}
                      aria-describedby={describedBy("startDate")}
                      value={row.startDate ?? ""}
                      onChange={(e) => update(index, { startDate: e.target.value || null })}
                    />
                    {checkLine("startDate")}
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      type="date"
                      aria-label={`Due, ${label}`}
                      value={row.dueDate ?? ""}
                      onChange={(e) => update(index, { dueDate: e.target.value || null })}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <NumberCell
                      label={`${unit === "points" ? "Points" : "Hours"}, ${label}`}
                      describedBy={describedBy(unit === "points" ? "storyPoints" : "estimateHours")}
                      value={unit === "points" ? row.storyPoints : row.estimateHours}
                      onCommit={(n) => update(index, unit === "points" ? { storyPoints: n } : { estimateHours: n })}
                    />
                    {checkLine(unit === "points" ? "storyPoints" : "estimateHours")}
                  </td>
                  <td className="px-2 py-1.5">
                    <SearchableSelect
                      size="sm"
                      aria-label={`Priority, ${label}`}
                      value={row.priority ?? "MEDIUM"}
                      onValueChange={(v) => update(index, { priority: (v ?? "MEDIUM") as Row["priority"] })}
                      options={PRIORITIES.map((p) => ({ value: p, label: p.charAt(0) + p.slice(1).toLowerCase() }))}
                      className="w-full"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-0.5">
                      <Button size="icon-xs" variant="ghost" aria-label={`Outdent ${label}`} title="Outdent" onClick={() => onChange(outdentRow(rows, index))}>
                        <ArrowLeftToLine />
                      </Button>
                      <Button size="icon-xs" variant="ghost" aria-label={`Indent ${label}`} title="Indent under the row above" onClick={() => onChange(indentRow(rows, index))}>
                        <ArrowRightToLine />
                      </Button>
                      <Button size="icon-xs" variant="ghost" aria-label={`Add a row below ${label}`} title="Add a row below" disabled={full} onClick={() => added(insertRowAfter(rows, index))}>
                        <Plus />
                      </Button>
                      <Button size="icon-xs" variant="ghost" aria-label={`Remove ${label}`} title="Remove" onClick={() => remove(index)}>
                        <Trash2 />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button ref={addRef} variant="outline" size="sm" className="gap-1" disabled={full} onClick={() => added([...rows, blankRow()])}>
          <Plus className="h-4 w-4" /> Add item
        </Button>
        <span className="text-xs text-muted-foreground">
          {rows.length} of {BATCH_MAX_ROWS} items
        </span>
        <DefaultTeam rows={rows} refs={refs} onChange={onChange} />
      </div>
    </fieldset>
  );
}

/**
 * Set a team on every row that has none, as one edit. Not stored: rows added
 * later start with no team. Enabled only when some row has no team.
 */
export function DefaultTeam({
  rows,
  refs,
  onChange,
  disabled = false,
}: {
  rows: readonly Row[];
  refs: BatchRefs;
  onChange: (rows: Row[]) => void;
  disabled?: boolean;
}) {
  const missing = rows.filter((r) => !r.teamId).length;
  return (
    <div className="flex items-center gap-2">
      <SearchableSelect
        size="sm"
        aria-label="Set team for rows with no team"
        placeholder="Set team for rows with no team"
        value={null}
        disabled={disabled || missing === 0 || refs.teams.length === 0 || !refs.projectAccess}
        onValueChange={(v) => {
          const next = v ? fillMissingTeam(rows, v) : null;
          if (next) onChange(next);
        }}
        options={refs.teams.map((t) => ({ value: t.id, label: t.name }))}
        className="w-64"
        longLabels
      />
      {missing > 0 ? (
        <span className="text-xs text-muted-foreground">
          {missing} {missing === 1 ? "row has" : "rows have"} no team
        </span>
      ) : null}
    </div>
  );
}

/**
 * A row's parent: the row it is indented under, or an existing item found by
 * ticket number or title. A pick is saved as that item; it can be cleared or
 * replaced.
 */
function ParentCell({
  label,
  treeParent,
  existing,
  ticketKey,
  typeName,
  search,
  onPick,
}: {
  label: string;
  /** The title of the row above it is indented under, or null. */
  treeParent: string | null;
  /** undefined: not under an existing item. null: under one not known here. */
  existing: BatchParent | null | undefined;
  ticketKey: (n: number) => string;
  typeName: Map<string, string>;
  search?: ParentSearch;
  onPick: (p: BatchParent | null) => void;
}) {
  return (
    <div className="space-y-1">
      {existing !== undefined ? (
        <p className="flex items-start gap-1 text-xs">
          <span className="min-w-0 flex-1">
            Under {existing ? `${ticketKey(existing.ticketNumber)} ${existing.title}` : "an existing item"}
          </span>
          <Button size="icon-xs" variant="ghost" aria-label={`Clear parent, ${label}`} title="Clear parent" onClick={() => onPick(null)}>
            <X />
          </Button>
        </p>
      ) : treeParent ? (
        <p className="text-xs text-muted-foreground">Under {treeParent}</p>
      ) : null}
      {search ? <ParentSearchBox label={label} search={search} ticketKey={ticketKey} typeName={typeName} onPick={onPick} /> : null}
    </div>
  );
}

/** How long typing must pause before a parent search is sent. */
const SEARCH_PAUSE_MS = 250;

function ParentSearchBox({
  label,
  search,
  ticketKey,
  typeName,
  onPick,
}: {
  label: string;
  search: ParentSearch;
  ticketKey: (n: number) => string;
  typeName: Map<string, string>;
  onPick: (p: BatchParent) => void;
}) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), SEARCH_PAUSE_MS);
    return () => clearTimeout(t);
  }, [text]);
  const queryKey = useOrgQueryKey("work-item-batch-parents", search.batchId, q);
  const found = useQuery({
    queryKey,
    queryFn: ({ signal }) => search.find(q, signal),
    enabled: q.length > 0,
    staleTime: 30_000,
  });
  const open = text.trim().length > 0 && q === text.trim();
  return (
    <div className="relative">
      <Input
        aria-label={`Find existing parent, ${label}`}
        placeholder="Existing item: # or title"
        value={text}
        maxLength={100}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setText("");
        }}
        className="h-7 text-xs"
      />
      {open ? (
        <div className="absolute z-10 mt-1 w-72 rounded-md border bg-[var(--bg)] p-1 shadow-md">
          {found.isPending ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">Searching…</p>
          ) : found.isError ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">Couldn&apos;t search. Try again.</p>
          ) : found.data.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">No items found.</p>
          ) : (
            <ul aria-label={`Existing items, ${label}`} className="max-h-60 overflow-y-auto">
              {found.data.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="w-full rounded px-2 py-1 text-left text-xs hover:bg-muted"
                    onClick={() => {
                      setText("");
                      onPick(p);
                    }}
                  >
                    <span className="font-medium">{ticketKey(p.ticketNumber)}</span> {p.title}
                    {typeName.get(p.workItemTypeId) ? <span className="text-muted-foreground"> · {typeName.get(p.workItemTypeId)}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

function RowChecks({ findings }: { findings: BatchFinding[] }) {
  if (findings.length === 0) return null;
  const errors = findings.filter((f) => f.level === "error");
  const text = findings.map((f) => f.message).join("\n");
  return errors.length ? (
    <span title={text} aria-label={`${errors.length} ${errors.length === 1 ? "problem" : "problems"}: ${text}`} role="img">
      <AlertCircle className="h-4 w-4 text-[var(--status-critical-text)]" />
    </span>
  ) : (
    <span title={text} aria-label={`${findings.length} ${findings.length === 1 ? "warning" : "warnings"}: ${text}`} role="img">
      <AlertTriangle className="h-4 w-4 text-[var(--status-review-text)]" />
    </span>
  );
}

/** Tags typed as "a, b, c": kept as text while typing, split when the field is left. */
function TagsCell({ label, tags, onCommit }: { label: string; tags: string[]; onCommit: (tags: string[]) => void }) {
  const joined = tags.join(", ");
  // The text being typed; null when the field is not being edited.
  const [text, setText] = useState<string | null>(null);
  return (
    <Input
      aria-label={`Tags, ${label}`}
      value={text ?? joined}
      placeholder="tag, tag"
      onFocus={() => setText(joined)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        // Same limits as a save: each tag clipped, repeats and extras dropped.
        const next = limitTags((text ?? joined).split(","));
        setText(null);
        if (next.join(", ") !== joined) onCommit(next);
      }}
      className={cn("h-8")}
    />
  );
}

/** A number, or empty for none. Kept as typed; the checks say when it is out of range. */
function NumberCell({
  label,
  describedBy,
  value,
  onCommit,
}: {
  label: string;
  describedBy?: string;
  value: number | null | undefined;
  onCommit: (n: number | null) => void;
}) {
  return (
    <Input
      type="number"
      inputMode="decimal"
      min={0}
      aria-label={label}
      aria-describedby={describedBy}
      value={value ?? ""}
      onChange={(e) => {
        const raw = e.target.value;
        const n = raw === "" ? null : Number(raw);
        onCommit(n === null || Number.isFinite(n) ? n : null);
      }}
    />
  );
}
