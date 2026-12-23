"use client";

/**
 * The Issues query bar where the org has CQL on: one query, two ways in.
 *
 *   Filters  dropdown chips and the free-text box ("Search issues", which
 *            writes `text ~ "…"`); each change applies at once, like the
 *            filter bar it replaces
 *   CQL      the CQL editor (CodeMirror, loaded only when opened); "Run
 *            query" or Enter applies. Under 640px it is a plain textarea with
 *            the server's diagnostics instead (design §8.6).
 *
 * They were called Basic and Advanced, which named the mechanism and not the
 * job — reported as "i'm not sure what the difference between basic and
 * advanced is" (FR ad579c82). Two things follow from that report:
 *
 *   - the names now say what each one DOES, and
 *   - "Add filter" is in both. It used to exist only in chips, so a query with
 *     a group, an OR or a history operator — exactly the queries that force
 *     this bar into the text editor — had no filter dropdown at all. Beside
 *     the editor it appends `AND <clause>` to the text (append-clause.ts)
 *     rather than reprinting the tree, which is what makes it safe on a query
 *     chips cannot represent.
 *
 * Only the LABELS changed. `?mode=basic` / `?mode=advanced` still mean what
 * they did, because links people have already shared carry them, and the code
 * keeps `BasicMode` / `AdvancedMode` to match.
 *
 * Both edit the same text, which lives in the URL (`?cql=`). Chips are offered
 * only when the query fits in them (basic.ts); otherwise the button is
 * disabled and says why and where, instead of silently rewriting the query.
 * The mode is a view preference: `&mode=` when present, else what this viewer
 * last chose.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { CircleHelp, Filter, Play, Search, Sparkles, WandSparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { CQL_VERSION, type CqlNode, type CqlQuery } from "@/lib/query/ast";
import { fromChips, toChips, type Chip } from "@/lib/query/basic";
import { lineCol, type CqlDiagnostic, type Span } from "@/lib/query/errors";
import { normalize } from "@/lib/query/normalize";
import { parseCql } from "@/lib/query/parser";
import { printCql, printNode } from "@/lib/query/print";
import { CQL_EXAMPLES } from "@/lib/query/describe";
import { FetchError, jsonFetch } from "@/lib/query/json-fetcher";
import { looksLikeQuery } from "@/lib/query/looks-like-query";
import { appendChip, fieldsIn } from "@/lib/query/append-clause";
import { toast } from "sonner";
import { QueryChips } from "./query-chips";
import { useCqlValidate, type CqlClientSchema, type QueryMode } from "./use-cql";

const CqlEditor = dynamic(() => import("./cql-editor"), {
  ssr: false,
  loading: () => <div className="h-9 flex-1 animate-pulse rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)]" />,
});

const MODE_KEY = "cosmos:issues:query-mode";

function storedMode(): QueryMode | null {
  try {
    const v = window.localStorage.getItem(MODE_KEY);
    return v === "basic" || v === "advanced" ? v : null;
  } catch {
    return null;
  }
}

function rememberMode(m: QueryMode) {
  try {
    window.localStorage.setItem(MODE_KEY, m);
  } catch {
    /* private window: the URL still carries it */
  }
}

const NARROW = "(max-width: 639px)";

/** "Run as a query": a button in the row, or a suggestion under the box in a board's bar. */
const RUN_AS_QUERY =
  "rounded-md border border-[var(--primary)] px-2.5 py-1.5 text-xs text-[var(--primary)] hover:bg-[var(--primary)] hover:text-[var(--primary-foreground,white)]";

/**
 * Clear, as an icon inside the search or query box at its right edge, in a
 * board's bar. It clears what the Clear button does: the whole query, search
 * text and filters alike, hence its name.
 */
function InBoxClear({ onClear, className }: { onClear: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClear}
      aria-label="Clear search and filters"
      title="Clear search and filters"
      className={cn(
        "absolute right-1 inline-flex size-6 items-center justify-center rounded-md text-[var(--text-muted)] outline-none hover:bg-muted hover:text-[var(--text)] focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

function useNarrow(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(NARROW);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
}

/**
 * Where `target` (a node of the NORMALIZED query, which toChips works on) was
 * written: the first node of the parsed tree that prints the same.
 */
function spanOf(root: CqlNode | null, target: CqlNode, spans: WeakMap<object, Span>): Span | undefined {
  const want = printNode(target);
  const stack: CqlNode[] = root ? [root] : [];
  while (stack.length) {
    const n = stack.shift()!;
    if (printNode(n) === want) return spans.get(n);
    if (n.op === "and" || n.op === "or") stack.push(...n.args);
    else if (n.op === "not") stack.push(n.arg);
  }
  return undefined;
}

const isTextBox = (c: Chip) => c.kind === "text" && c.field.kind === "sys" && c.field.id === "text" && !c.negate;

export interface QueryBuilderProps {
  orgId: string;
  schema: CqlClientSchema;
  /** The applied query text (from the URL). */
  cql: string;
  onCqlChange: (cql: string) => void;
  /** `&mode=` from the URL, if any. */
  mode: QueryMode | null;
  onModeChange: (mode: QueryMode) => void;
  /** The server's findings on the applied text (unknown values and the like). */
  serverDiagnostics?: CqlDiagnostic[];
  /**
   * The viewer's saved filters, matched by name against what they type in the
   * search box: "search/save filters in the search bar" (FR ad579c82). Left
   * out where there are none to run — boards, for one.
   */
  savedFilters?: SavedFilterOption[];
  onRunFilter?: (f: SavedFilterOption) => void;
  /**
   * How much frame to draw around itself.
   *
   * "card" (the default) is the Issues page, where this IS the page's control
   * and a bordered, padded surface is right.
   *
   * "inline" is a board's chrome band, which already supplies `px-4 py-2` and
   * a bottom border -- so the card's own `p-3` plus border was framing inside
   * framing, and measured 26 of the 147 vertical pixels the sprint board's
   * chrome occupied (ffe324aa: "pushes the kanban board itself down way too
   * much to where you have no visibility"). Nothing is removed in this
   * variant; the same controls sit directly on the band.
   */
  variant?: "card" | "inline";
  /**
   * Controls that share the builder's last row instead of claiming a row of
   * their own: a board's scope line, its swimlanes and its actions.
   *
   * In Filters mode that is the one row, after the chips. In CQL mode it is
   * the "Add filter" row, which otherwise holds a single control across the
   * full width; NOT the editor's row, which the editor and its four buttons
   * already fill, so anything added there would come out of the editor.
   *
   * They are placed as items of that row, not as a box inside it, so they wrap
   * one at a time when the row is full, and a right-aligned group among them
   * (`BoardToolbarActions`, `ml-auto`) still ends the row.
   *
   * With it, Clear is an icon inside the search or query box, and "Run as a
   * query" a suggestion hung from the bottom edge of the bar that renders the
   * builder: that bar must be positioned (`relative`).
   */
  trailing?: ReactNode;
}

/** Enough of a saved filter to offer it and run it. */
export interface SavedFilterOption {
  id: string;
  name: string;
}

export function QueryBuilder({
  orgId,
  schema,
  cql,
  onCqlChange,
  mode,
  onModeChange,
  serverDiagnostics = [],
  savedFilters,
  onRunFilter,
  variant = "card",
  trailing,
}: QueryBuilderProps) {
  const parsed = useMemo(() => parseCql(cql), [cql]);
  const chips = useMemo(
    () => (parsed.diagnostics.some((d) => d.severity === "error") ? ({ ok: false, reason: "has a syntax error" } as const) : toChips(parsed.query)),
    [parsed],
  );
  const basicBlocked = chips.ok
    ? null
    : (() => {
        const span = !chips.ok && "at" in chips && chips.at ? spanOf(parsed.query.where, chips.at, parsed.spans) : undefined;
        const where = span ? ` (col ${lineCol(cql, span.from).column})` : "";
        return `This query ${chips.reason}${where}, which chips can't show. Edit it under CQL.`;
      })();

  const [preferred, setPreferred] = useState<QueryMode | null>(null);
  useEffect(() => {
    // After mount only: localStorage doesn't exist on the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreferred(storedMode());
  }, []);
  const wanted = mode ?? preferred ?? "basic";
  const effective: QueryMode = wanted === "basic" && chips.ok ? "basic" : "advanced";

  const choose = (m: QueryMode) => {
    rememberMode(m);
    setPreferred(m);
    onModeChange(m);
  };

  // A board's bar (`trailing`) is one full row, so Clear can't take a place in
  // it. Appearing on the first filter, it pushed the row's last control onto a
  // line of its own (the board moved down 32px, sprint board at 1280); held in
  // place while there was nothing to clear, it cost a line of its own at other
  // widths (Kanban at 768-810px: 81 -> 113px). There it is an icon inside the
  // search or query box instead (`InBoxClear`), and takes no room at all.
  // Elsewhere (the Work Items page) it stays a button beside the mode.
  const flat = trailing !== undefined;
  const filtered = cql.trim() !== "";
  const clearAll = () => onCqlChange("");

  return (
    <div
      className={
        variant === "card"
          ? "space-y-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3"
          : "space-y-2"
      }
    >
      {/* With `trailing`, each mode lays its controls straight into this row
          (`display: contents`), so a wrapped line starts at the band's left
          edge. Inside the mode's own box, every wrapped line lost the column
          under this toggle, and a board with a long toolbar (Timeline) took
          more lines than it did on main (measured: 145 -> 171px at 1024). */}
      <div
        className={cn(
          "flex flex-wrap gap-x-2",
          !flat ? "items-start gap-y-2" : effective === "basic" && chips.ok ? "items-center gap-y-1" : "items-start gap-y-2",
        )}
      >
        <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-[var(--border)] text-xs" role="group" aria-label="How to filter">
          <button
            type="button"
            aria-pressed={effective === "basic"}
            disabled={!chips.ok}
            title={basicBlocked ?? "Pick filters from dropdowns and search the text"}
            onClick={() => choose("basic")}
            className={cn(
              "px-2.5 py-1.5 disabled:cursor-not-allowed disabled:opacity-50",
              effective === "basic" ? "bg-[var(--primary)] text-[var(--primary-foreground,white)]" : "text-[var(--text-muted)] hover:text-[var(--text)]",
            )}
          >
            Filters
          </button>
          <button
            type="button"
            aria-pressed={effective === "advanced"}
            title="Write the filter as text, for grouping, OR and history. You can still add filters from the dropdown."
            onClick={() => choose("advanced")}
            className={cn(
              "px-2.5 py-1.5",
              effective === "advanced" ? "bg-[var(--primary)] text-[var(--primary-foreground,white)]" : "text-[var(--text-muted)] hover:text-[var(--text)]",
            )}
          >
            CQL
          </button>
        </div>
        {effective === "basic" && chips.ok ? (
          <BasicMode
            orgId={orgId}
            schema={schema}
            query={parsed.query}
            chips={chips.chips}
            matchAny={chips.matchAny}
            onQuery={(q) => onCqlChange(printCql(q))}
            onRunAsQuery={(text) => {
              onCqlChange(text);
              choose("advanced");
            }}
            savedFilters={savedFilters}
            onRunFilter={onRunFilter}
            filtered={filtered}
            onClear={flat ? clearAll : undefined}
            trailing={trailing}
          />
        ) : (
          <AdvancedMode
            orgId={orgId}
            schema={schema}
            cql={cql}
            onRun={onCqlChange}
            serverDiagnostics={serverDiagnostics}
            onClear={flat ? clearAll : undefined}
            trailing={trailing}
          />
        )}
        {!flat && filtered && (
          <Button variant="ghost" size="sm" onClick={clearAll} className="gap-1">
            <X className="h-3.5 w-3.5" /> Clear
          </Button>
        )}
      </div>
      {effective === "advanced" && !chips.ok && basicBlocked && cql.trim() !== "" && (
        <p className="text-xs text-[var(--text-muted)]">{basicBlocked}</p>
      )}
      <Diagnostics items={serverDiagnostics} text={cql} />
    </div>
  );
}

function BasicMode({
  orgId,
  schema,
  query,
  chips,
  matchAny,
  onQuery,
  onRunAsQuery,
  savedFilters,
  onRunFilter,
  filtered,
  onClear,
  trailing,
}: {
  orgId: string;
  schema: CqlClientSchema;
  query: CqlQuery;
  chips: Chip[];
  matchAny: boolean;
  onQuery: (q: CqlQuery) => void;
  /** Take what they typed and run it as a QUERY rather than as a phrase. */
  onRunAsQuery: (text: string) => void;
  savedFilters?: SavedFilterOption[];
  onRunFilter?: (f: SavedFilterOption) => void;
  /** The query has something in it to clear. */
  filtered: boolean;
  /** Clear, inside the search box; a board's bar only. */
  onClear?: () => void;
  trailing?: ReactNode;
}) {
  // The free-text box IS the `text ~` chip, so it isn't shown twice.
  const textChip = chips.find(isTextBox);
  const rest = chips.filter((c) => !isTextBox(c));
  const text = textChip && textChip.kind === "text" ? textChip.query : "";
  const [draft, setDraft] = useState(text);
  const [shown, setShown] = useState(text);
  if (text !== shown) {
    setShown(text);
    setDraft(text);
  }

  // "search/save filters in the search bar": a saved filter whose NAME matches
  // what they are typing. The box itself searches issue text, so a filter's
  // name typed here otherwise finds nothing and says nothing about why.
  const needle = draft.trim().toLowerCase();
  const filterHits =
    onRunFilter && needle.length >= 2
      ? (savedFilters ?? []).filter((f) => f.name.toLowerCase().includes(needle)).slice(0, 3)
      : [];

  const emit = (next: Chip[], any: boolean, t: string) => {
    const all: Chip[] = t.trim() ? [...next, { kind: "text", field: { kind: "sys", id: "text" }, query: t.trim() }] : next;
    onQuery(fromChips(all, any, query.orderBy));
  };
  const commitText = () => draft.trim() !== text && emit(rest, matchAny, draft);

  const flat = trailing !== undefined;
  const input = useRef<HTMLInputElement>(null);
  const showClear = !!onClear && (filtered || draft !== "");
  // In a board's bar "Run as a query" is a suggestion under the box, shown
  // while the box has focus: as an item of the row, it took a line of its own
  // as the phrase was typed, and the board jumped (Kanban at 1280: 49 -> 81px).
  // Escape puts it away until the text changes.
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const asQuery = looksLikeQuery(draft);
  const suggest = asQuery && focused && dismissed !== draft;
  const runAsQuery = () => onRunAsQuery(draft.trim());

  return (
    // With a board's controls in the row (`trailing`), a wrapped line sits 4px
    // under the one above, the spacing the board's band used between the
    // builder and the row these controls came from. 8px there made a board
    // taller at 1024px than before they moved.
    // Below 640px (off a board) the row takes its own line: sharing it with
    // the toggle and Clear left a Team chip ~145px at 390 (USMCPO-96).
    <div className={trailing !== undefined ? "contents" : "flex min-w-0 flex-1 flex-wrap items-center gap-2 max-sm:basis-full"}>
      {/* As narrow as 200px, as on main. Wider (19rem, for the whole
          placeholder) it took Add filter off the first line wherever the row is
          480-530px, and a board with a full toolbar took a line more than main
          (Kanban at 768: 81 -> 113px). Where it is narrow the placeholder ends
          in an ellipsis, not cut through a letter. */}
      <div
        className="min-w-[200px] flex-1"
        onFocus={() => setFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
        }}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <Input
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitText();
              if (e.key === "Escape" && suggest) setDismissed(draft);
            }}
            onBlur={commitText}
            placeholder="Search title, description or comments…"
            // Room on the right for Clear, so typed text never runs under it.
            className={cn("pl-8 text-ellipsis", showClear && "pr-8")}
            aria-label="Search work items"
          />
          {showClear && (
            <InBoxClear
              onClear={() => {
                setDraft("");
                onClear!();
                input.current?.focus();
              }}
              className="top-1/2 -translate-y-1/2"
            />
          )}
        </div>
        {flat && (
          // Out of the row's flow, so it moves nothing; announced when it
          // appears. It hangs from the BAR's bottom edge (the board's bar is
          // `relative`; nothing between is positioned), at the box's left edge
          // (no `left`: its static position). Hung from the box itself, it
          // covered the controls on the row's next line at most widths
          // (Swimlanes, Select, Group by, Timeline's lenses: measured).
          // Above the board, a table's sticky header (z-10) and the bar's
          // Filtering pill (z-20).
          <div aria-live="polite" className="absolute top-full z-30 mt-1">
            {suggest && (
              <button
                type="button"
                // Keep the box's focus: in Safari a pressed button isn't
                // focused, the box's blur would hide this before the click.
                onMouseDown={(e) => e.preventDefault()}
                onClick={runAsQuery}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setDismissed(draft);
                    input.current?.focus();
                  }
                }}
                className={cn(RUN_AS_QUERY, "whitespace-nowrap bg-[var(--surface)] shadow-md")}
              >
                Run as a query
              </button>
            )}
          </div>
        )}
      </div>
      <QueryChips orgId={orgId} schema={schema} chips={rest} matchAny={matchAny} onChange={(c, any) => emit(c, any, text)} />
      {filterHits.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={() => onRunFilter!(f)}
          title={`Run the saved filter “${f.name}”`}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--text)]"
        >
          <Filter className="h-3.5 w-3.5" aria-hidden />
          <span className="max-w-[12rem] truncate">{f.name}</span>
        </button>
      ))}
      {/* This box searches for what you type as a PHRASE. A query typed here
          matches nothing and says nothing about why, because nothing was
          parsed — which is exactly how "type == feature showed nothing"
          happened. Offer the other reading rather than silently finding none.
          (In a board's bar, the suggestion under the box above.) */}
      {!flat && asQuery && (
        <button type="button" onClick={runAsQuery} className={cn(RUN_AS_QUERY, "shrink-0")}>
          Run as a query
        </button>
      )}
      {trailing}
    </div>
  );
}

function AdvancedMode({
  orgId,
  schema,
  cql,
  onRun,
  serverDiagnostics,
  onClear,
  trailing,
}: {
  orgId: string;
  schema: CqlClientSchema;
  cql: string;
  onRun: (cql: string) => void;
  serverDiagnostics: CqlDiagnostic[];
  /** Clear, inside the query box; a board's bar only. */
  onClear?: () => void;
  trailing?: ReactNode;
}) {
  const narrow = useNarrow();
  const [draft, setDraft] = useState(cql);
  const [shown, setShown] = useState(cql);
  const [help, setHelp] = useState(false);
  const [ask, setAsk] = useState(false);
  if (cql !== shown) {
    setShown(cql);
    setDraft(cql);
  }
  const run = (text = draft) => onRun(text.trim());

  // Stage 2 lint (§8.3): what only the server knows (unknown or ambiguous
  // values), 400 ms after typing stops. The applied text's findings arrive
  // with the page; anything else is asked for here.
  const [settled, setSettled] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setSettled(draft), 400);
    return () => clearTimeout(t);
  }, [draft]);
  const live = useCqlValidate(orgId, settled, settled !== cql && !parseCql(settled).diagnostics.length);
  const findings = draft === cql ? serverDiagnostics : settled === draft ? (live.data?.diagnostics ?? []) : [];

  const format = () => {
    const p = parseCql(draft);
    if (!p.diagnostics.some((d) => d.severity === "error")) setDraft(printCql(p.query));
  };

  // Fields the draft already constrains: offering them again would make a
  // query chips then refuse ("has two conditions on one field").
  const addable = useMemo(() => fieldsIn(draft), [draft]);

  const showClear = !!onClear && (cql.trim() !== "" || draft.trim() !== "");
  const clearIn = showClear && (
    <InBoxClear
      onClear={() => {
        setDraft("");
        onClear!();
      }}
      className="top-1"
    />
  );

  return (
    // With `trailing` this box dissolves into the builder's row: the editor's
    // row grows beside the How-to-filter toggle, and the Add filter row and
    // the panels below take whole lines, the band's full width.
    <div className={trailing !== undefined ? "contents" : "flex min-w-0 flex-1 flex-col gap-2"}>
      {/* Under 640px the buttons' line sits 4px under the box, not 8px: with
          the box on a line of its own, 8px left this row 4px taller than main
          at 624px (Timeline, Dashboard). */}
      <div className={cn("flex min-w-0 flex-wrap items-start gap-x-2", narrow ? "gap-y-1" : "gap-y-2", trailing !== undefined && "flex-1")}>
        {narrow ? (
          // A line of its own (`basis-full`), with Run query and the rest under
          // it. At `flex-1` its basis was 0, so the buttons took the line first
          // and a 390px phone was left a box about 45px wide, the placeholder
          // wrapping a few letters per line.
          <div className="relative min-w-0 grow basis-full">
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  run();
                }
              }}
              rows={2}
              aria-label="Query"
              placeholder="assignee = me AND priority IN (HIGH, CRITICAL)"
              className={cn("font-mono text-sm", showClear && "pr-8")}
              spellCheck={false}
            />
            {clearIn}
          </div>
        ) : (
          // Room on the right for Clear, so the query never runs under it.
          <div className={cn("relative min-w-0 flex-1", showClear && "[&_.cm-content]:pr-8!")}>
            <CqlEditor
              orgId={orgId}
              value={draft}
              onChange={setDraft}
              onRun={(t) => run(t)}
              onHelp={() => setHelp((h) => !h)}
              schema={schema}
              serverDiagnostics={findings}
            />
            {clearIn}
          </div>
        )}
        <Button size="sm" onClick={() => run()} className="gap-1.5">
          <Play className="h-3.5 w-3.5" aria-hidden /> Run query
        </Button>
        <Button variant="ghost" size="sm" onClick={format} title="Tidy the query's spacing and keywords" className="gap-1">
          <WandSparkles className="h-3.5 w-3.5" aria-hidden /> Format
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setAsk((a) => !a)} aria-expanded={ask} className="gap-1">
          <Sparkles className="h-3.5 w-3.5" aria-hidden /> Ask AI
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setHelp((h) => !h)}
          aria-expanded={help}
          aria-label="Syntax help"
          title="Syntax help (Ctrl or Cmd + /)"
        >
          <CircleHelp className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {/* "I should simply be able to add the filters from the dropdown on the
          right" — here too, not only in chips. This appends `AND <clause>` to
          the text and runs it, so it works on the grouped and history queries
          that forced the bar into this editor in the first place. */}
      <div className={trailing !== undefined ? "flex min-w-0 basis-full flex-wrap items-center gap-x-2 gap-y-1" : "contents"}>
        <QueryChips
          orgId={orgId}
          schema={schema}
          chips={[]}
          matchAny={false}
          hideMatch
          excludeFields={addable}
          onChange={(c) => {
            const chip = c[c.length - 1];
            if (!chip) return;
            const r = appendChip(draft, chip);
            if (r.ok) {
              setDraft(r.cql);
              onRun(r.cql);
            } else toast.error(`Couldn't add that filter: ${r.reason}.`);
          }}
        />
        {trailing}
      </div>
      {/* The textarea has no inline lint, so its findings are listed. */}
      <div className={trailing !== undefined ? "basis-full space-y-2 empty:hidden" : "contents"}>
        {narrow && draft !== cql && <Diagnostics items={findings} text={draft} />}
        {ask && <AskAi orgId={orgId} onQuery={setDraft} />}
        {help && <SyntaxHelp onPick={(q) => setDraft(q)} />}
      </div>
    </div>
  );
}

/**
 * "Ask AI to build a filter" (§12.3): a sentence in, a query into the editor.
 * It never runs the query: the user reads it and presses Run query.
 */
function AskAi({ orgId, onQuery }: { orgId: string; onQuery: (cql: string) => void }) {
  const [prompt, setPrompt] = useState("");
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: string | null }>({ busy: false, note: null, error: null });
  const submit = async () => {
    const text = prompt.trim();
    if (!text || state.busy) return;
    setState({ busy: true, note: null, error: null });
    try {
      const r = await jsonFetch<{ cql: string; diagnostics: CqlDiagnostic[] }>(`/api/v1/orgs/${orgId}/cql/ai`, {
        method: "POST",
        body: JSON.stringify({ prompt: text, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });
      if (!r.cql) {
        setState({ busy: false, note: null, error: "The assistant couldn't turn that into a query. Try rewording it." });
        return;
      }
      onQuery(r.cql);
      const bad = r.diagnostics.some((d) => d.severity === "error");
      setState({ busy: false, error: null, note: bad ? "The query has problems, underlined in the editor. Fix them, then Run query." : "Check the query in the editor, then Run query." });
    } catch (e) {
      const body = e instanceof FetchError ? (e.body as { error?: { message?: string } } | null) : null;
      const message =
        e instanceof FetchError && e.status === 429 ? "Too many requests. Wait a moment and try again." : (body?.error?.message ?? "The assistant couldn't build a query just now.");
      setState({ busy: false, note: null, error: message });
    }
  };
  return (
    <form
      className="flex min-w-0 flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Input
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        maxLength={500}
        aria-label="Describe the filter"
        placeholder="e.g. my high priority bugs due this week"
        className="h-8 min-w-0 flex-1 text-sm"
      />
      <Button type="submit" size="sm" variant="outline" disabled={!prompt.trim() || state.busy} className="gap-1">
        <Sparkles className="h-3.5 w-3.5" aria-hidden /> {state.busy ? "Building…" : "Build query"}
      </Button>
      {(state.note || state.error) && (
        <p role="status" className={cn("w-full text-xs", state.error ? "text-destructive" : "text-[var(--text-muted)]")}>
          {state.error ?? state.note}
        </p>
      )}
    </form>
  );
}


function SyntaxHelp({ onPick }: { onPick: (q: string) => void }) {
  return (
    <div role="region" aria-label="Query syntax" className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 text-xs">
      <p className="mb-2 max-w-prose text-[var(--text-muted)]">
        <code>field operator value</code>, joined with <code>AND</code> / <code>OR</code> and grouped with parentheses.
        Operators: <code>= != &lt; &lt;= &gt; &gt;= IN NOT IN ~ !~ IS EMPTY</code>. Dates: <code>2026-01-31</code>,{" "}
        <code>-7d</code>, <code>-3wd</code> (working days), <code>startOfWeek()</code>. <code>me</code> is you. Ctrl+Space
        suggests what fits.
      </p>
      <p className="mb-2 max-w-prose text-[var(--text-muted)]">
        History: <code>WAS</code>, <code>WAS NOT</code>, <code>WAS IN</code> and <code>CHANGED</code>, with{" "}
        <code>FROM</code> / <code>TO</code> / <code>BY</code> / <code>AFTER</code> / <code>BEFORE</code> / <code>ON</code> /{" "}
        <code>DURING (a, b)</code>, for status, priority, assignee, sprint, team, type, due, start and completed. It
        covers changes recorded since history tracking began, and for assignee only the primary assignee.
      </p>
      <ul className="space-y-1">
        {CQL_EXAMPLES.map((e) => (
          <li key={e.q}>
            <button type="button" onClick={() => onPick(e.q)} className="text-left hover:underline">
              <code className="text-[var(--primary)]">{e.q}</code>
              <span className="ml-2 text-[var(--text-muted)]">{e.says}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Diagnostics({ items, text }: { items: CqlDiagnostic[]; text: string }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-0.5 text-xs" aria-label="Query problems">
      {items.slice(0, 5).map((d, i) => (
        <li key={i} className={d.severity === "error" ? "text-[var(--status-blocked-text)]" : "text-[var(--text-muted)]"}>
          {d.message}
          {d.hint ? ` ${d.hint}` : ""}
          <span className="ml-1 text-[var(--text-muted)]">(col {lineCol(text, d.from).column})</span>
        </li>
      ))}
    </ul>
  );
}

/** Text for an empty query with one clause added — used by the Watching / Archived toggles. */
export function withClause(cql: string, toggle: (q: CqlQuery) => CqlQuery): string {
  const q = cql.trim() ? parseCql(cql).query : { v: CQL_VERSION, where: null as CqlNode | null };
  return printCql(normalize(toggle(q)));
}
