"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  activeFilterKeys,
  resetToBaseline,
  type FilterKey,
} from "@/lib/work-items/filter-baseline";
import { DUE_PRESETS, type DuePreset } from "@/lib/work-items/metadata-filters";
import { ESTIMATE_BANDS, type EstimateBand } from "@/lib/work-items/estimate-filter";
import {
  BLOCKED_OPTIONS,
  NO_ESTIMATE,
  type BlockedFilter,
} from "@/lib/work-items/relation-filters";
import { Search, X, UserCheck, ChevronDown } from "lucide-react";
import { useCurrentUserId } from "@/lib/hooks/use-current-user";
import { useWorkItemTypes } from "@/hooks/use-work-item-types";
import { useQuery } from "@tanstack/react-query";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey } from "@/lib/query/keys";
import { filterIdsFromClassic } from "@/lib/assistant/filter-ids";
import { useFiltersPageContext } from "@/components/assistant/page-context-registrars";
import type { OrgMember, Interval, CustomField } from "@/types/models";
import { CutName, LONG_NAME_LIST, LONG_NAME_TEXT, labelFrom } from "@/components/ui/long-name";

/**
 * Axis a Kanban board can be grouped into horizontal swimlanes by. `"none"`
 * is the default (a single flat row of columns, identical to legacy behavior).
 * This lives on BoardFilters so it round-trips through the shareable URL with
 * the rest of the filter state, but the control is only surfaced when a
 * consumer opts in via `showSwimlane` — the table view never sees it.
 */
export type SwimlaneKey =
  | "none"
  | "assignee"
  | "priority"
  | "type"
  | "interval"
  | "team"
  | "parent";

export const SWIMLANE_OPTIONS: { value: SwimlaneKey; label: string }[] = [
  { value: "none", label: "None" },
  { value: "assignee", label: "Assignee" },
  { value: "priority", label: "Priority" },
  { value: "type", label: "Type" },
  { value: "interval", label: "Interval" },
  { value: "team", label: "Team" },
  { value: "parent", label: "Parent" },
];

export interface BoardFilters {
  search: string;
  types: string[];
  priorities: string[];
  assigneeId: string | null;
  intervalId: string | null;
  /**
   * Selected labels. An item matches if it carries ANY of them — unlike Type or
   * Priority, an item has many labels, so this is an intersection rather than a
   * membership test. See lib/work-items/label-filter.
   */
  labels: string[];
  /** Board column keys (status). Single-valued per item, so a plain multi-select. */
  columnKeys: string[];
  /** BUSINESS / ENABLER. */
  workCategories: string[];
  /** Who raised it — User.id. */
  createdById: string | null;
  /** Rolling due-date lens; a preset rather than a picker (see metadata-filters). */
  due: DuePreset;
  /** Only work linked to this milestone. */
  milestoneId: string | null;
  /** Blocked / not blocked / any — resolved from work-item links. */
  blocked: BlockedFilter;
  /** Story-point values, plus NO_ESTIMATE for unestimated work. */
  storyPoints: string[];
  /** Time-tracking estimate, as a size band rather than a comparator. */
  estimate: EstimateBand;
  /**
   * Show only work belonging to this team, or null for all teams. An item
   * with its own team matches only that team; one without matches every team
   * its assignee is on. See lib/teams/item-teams.
   */
  teamId: string | null;
  swimlaneBy: SwimlaneKey;
  /**
   * Active custom-field constraints, keyed by CustomField.key. The value is the
   * selected option (SELECT/MULTI_SELECT), the search text (TEXT), or "true"
   * (CHECKBOX). An absent/empty key is inert. Only the filterable kinds
   * (SELECT / MULTI_SELECT / CHECKBOX / TEXT) are surfaced.
   */
  customFields: Record<string, string>;
}

export const emptyFilters: BoardFilters = {
  search: "",
  types: [],
  priorities: [],
  assigneeId: null,
  intervalId: null,
  labels: [],
  columnKeys: [],
  workCategories: [],
  createdById: null,
  due: "any",
  milestoneId: null,
  blocked: "any",
  storyPoints: [],
  estimate: "any",
  teamId: null,
  swimlaneBy: "none",
  customFields: {},
};

/** Custom-field kinds the board filter bar surfaces a control for. */
const FILTERABLE_CUSTOM_KINDS = new Set(["SELECT", "MULTI_SELECT", "CHECKBOX", "TEXT"]);

/**
 * The filters that live behind "More filters" — the ones the disclosure has to
 * force itself open for. Kept in step with the second row below.
 */
/** Interval.intervalKind for a Program Increment (mirrors lib/intervals/interval-tree). */
const PI_KIND = "PROGRAM_INCREMENT";

const OVERFLOW_KEYS: FilterKey[] = [
  "columnKeys",
  "workCategories",
  "createdById",
  "due",
  "milestoneId",
  "blocked",
  "storyPoints",
  "estimate",
  "teamId",
  "intervalId",
  "customFields",
];

interface FilterBarProps {
  /**
   * The board's own actions, rendered in this band's right-hand group.
   *
   * Boards used to render these in a SECOND `<BoardToolbar>` band immediately
   * below this one -- whose classes are character-for-character identical to
   * this root's, so it was the same band drawn twice. In normal mode a Kanban
   * board's copy held exactly two controls: "Select" hard against the left
   * edge and "New work item" at the right, with nothing between. Four bands stacked
   * above the first card, which is what ffe324aa reports as "stacked on top of
   * each other, which just pushes the kanban board itself down way too much to
   * where you have no visibility."
   *
   * Same reading order the toolbar contract already defined: view toggles
   * first, primary action last. Wrap the primary action in
   * `<BoardToolbarActions>` -- that is what puts it on the band's right edge;
   * this slot does not do it for you, because in select mode the content
   * belongs on the left. `BoardToolbar` remains for boards with NO filter
   * surface (Kanban's pre-data path, CFD, OKR).
   */
  actions?: ReactNode;
  /**
   * A scope notice for this band, e.g. {@link BoardScopeNotice}'s chip.
   *
   * Also used to own a band of its own (`border-b px-4 py-1`), conditionally,
   * so a board saved from Issues stacked a fourth. It belongs with the filters
   * because it says the same KIND of thing: what is narrowing this board.
   */
  notice?: ReactNode;
  filters: BoardFilters;
  onFilterChange: (filters: BoardFilters) => void;
  members: OrgMember[];
  intervals: Interval[];
  /**
   * Teams in this project. Optional: omitted ⇒ no Team control, so consumers
   * that have no team concept (and the table view) are unaffected.
   */
  teams?: { id: string; name: string }[];
  /**
   * Hide the Team control even when `teams` is not empty. Team layout sets this
   * on boards where the header's team picker already narrows the items
   * (USMCPO-58 1b-ii), so there is one team control, not two. Passing
   * `teams={[]}` instead is not allowed (board-chrome-ownership arch test).
   */
  hideTeamControl?: boolean;
  /**
   * Show this swimlane, locked, with the stand-up note beside it. Display
   * only: `filters.swimlaneBy` and the URL keep the user's own choice
   * (stand-up, USMCPO-58 1d).
   */
  swimlaneLock?: SwimlaneKey;
  /**
   * Labels actually present on THIS board's items. Derived from what is on
   * screen rather than the org catalog, so the menu never offers a label that
   * cannot match anything — same precedent as presentTypeKeys.
   */
  presentLabelNames?: string[];
  /** Board columns, for the Status filter. Omitted ⇒ no Status control. */
  boardColumns?: { key: string; name: string }[];
  /** Project milestones, for the Milestone filter. Omitted ⇒ no control. */
  milestoneOptions?: { id: string; title: string }[];
  /** Story-point values present on this board. Omitted ⇒ no control. */
  presentPointValues?: string[];
  /** Whether ANY item carries an estimate; the control hides otherwise. */
  showEstimate?: boolean;
  /**
   * Org id, used to load the org's ACTUAL work-item types so the Type filter
   * lists custom types (e.g. "Feature") alongside the built-ins instead of a
   * hardcoded five. Falls back to the built-ins while the types load.
   */
  orgId: string;
  /**
   * When true, render the board-only "Swimlanes" group-by control. Defaults to
   * false so non-board consumers (e.g. the table view) are unaffected — keeping
   * this component backward-compatible.
   */
  showSwimlane?: boolean;
  /**
   * Custom-field definitions for the current project. When supplied, a filter
   * control is rendered for each filterable field (SELECT / MULTI_SELECT /
   * CHECKBOX / TEXT). Omitted ⇒ no custom-field controls (backward compatible).
   */
  customFields?: CustomField[];
  /**
   * The bare type keys actually present in THIS board's items (e.g.
   * ["STORY","TASK","BUG"]). When provided, the Type filter lists only these —
   * what the board can actually display — instead of the org's whole catalog. An
   * active selection is always kept visible so it stays removable. Omitted ⇒ full
   * catalog (backward compatible). Mirrors table-view's existing behavior.
   */
  presentTypeKeys?: string[];
  /**
   * Custom-field keys actually POPULATED on this board's items. When provided,
   * only custom-field filters whose field is used on the board are shown (plus
   * any with an active filter). Omitted ⇒ show all filterable fields.
   */
  presentCustomFieldKeys?: string[];
  /**
   * The board's UNFILTERED state — what "no filter" means on THIS board.
   * "Clear" returns to it, and a filter equal to it doesn't count as active.
   *
   * Omitted ⇒ `emptyFilters`, which is right for a board that opens showing
   * everything. A Sprint board opens scoped to its sprint and passes that scope
   * here, so clearing a tag restores the sprint's full board instead of
   * silently widening to every item in the project. See lib/work-items/
   * filter-baseline.
   */
  baseFilters?: BoardFilters;
}

/**
 * Loading/empty fallback for the Type filter — the legacy hardcoded built-ins.
 * At runtime the options come from the org's real types (see `useWorkItemTypes`)
 * so custom types show up too; this only fills the gap before they load.
 */
const WORK_ITEM_TYPES = ["EPIC", "STORY", "TASK", "BUG", "SUBTASK"] as const;
const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

/**
 * The Type filter (and the type color maps) key off the bare type — EPIC,
 * STORY, … — but a WorkItemType.key is sector-PREFIXED and lowercase
 * ("software.epic", "aec.rfi"). Normalize to the bare uppercase suffix so the
 * filter actually matches (this prefix mismatch is why filtering by a type
 * showed nothing on the board) and color lookups resolve.
 */
export function bareTypeKey(key: string | null | undefined): string {
  return (key ?? "").split(".").pop()?.toUpperCase() ?? "";
}

const VALID_SWIMLANES = new Set<string>(SWIMLANE_OPTIONS.map((o) => o.value));
const VALID_DUE = new Set<string>(DUE_PRESETS.map((o) => o.value));
const VALID_BLOCKED = new Set<string>(BLOCKED_OPTIONS.map((o) => o.value));
const VALID_EST = new Set<string>(ESTIMATE_BANDS.map((o) => o.value));

/**
 * Serialize active filters into a URLSearchParams query string. Only non-empty
 * values are written so a pristine board produces an empty (clean) URL. Mirror
 * of `parseFilters` below — keep the two in lock-step.
 */
export function serializeFilters(filters: BoardFilters): string {
  const params = new URLSearchParams();
  if (filters.search) params.set("q", filters.search);
  if (filters.types.length > 0) params.set("type", filters.types.join(","));
  if (filters.priorities.length > 0)
    params.set("priority", filters.priorities.join(","));
  if (filters.assigneeId) params.set("assignee", filters.assigneeId);
  if (filters.labels.length > 0) params.set("label", filters.labels.join(","));
  if (filters.columnKeys.length > 0) params.set("status", filters.columnKeys.join(","));
  if (filters.workCategories.length > 0) params.set("cat", filters.workCategories.join(","));
  if (filters.createdById) params.set("reporter", filters.createdById);
  if (filters.due !== "any") params.set("due", filters.due);
  if (filters.milestoneId) params.set("milestone", filters.milestoneId);
  if (filters.blocked !== "any") params.set("blocked", filters.blocked);
  if (filters.storyPoints.length > 0) params.set("points", filters.storyPoints.join(","));
  if (filters.estimate !== "any") params.set("est", filters.estimate);
  if (filters.teamId) params.set("team", filters.teamId);
  if (filters.intervalId) params.set("interval", filters.intervalId);
  if (filters.swimlaneBy && filters.swimlaneBy !== "none")
    params.set("lane", filters.swimlaneBy);
  // Custom-field constraints round-trip as repeated `cf=key~value` params (the
  // kind is re-derived from the field defs at apply time, so it isn't encoded).
  for (const [key, value] of Object.entries(filters.customFields ?? {})) {
    if (value) params.append("cf", `${key}~${value}`);
  }
  return params.toString();
}

/**
 * Reconstruct BoardFilters from a URLSearchParams (read on mount so a shared /
 * reloaded board restores its filtered + grouped view). Unknown values fall
 * back to the empty defaults.
 */
/** The URL params serializeFilters owns. Everything else (`?cql=`, `&mode=`, `?item=`) belongs to someone else. */
export const FILTER_PARAM_KEYS = [
  "q", "type", "priority", "assignee", "label", "status", "cat", "reporter", "due",
  "milestone", "blocked", "points", "est", "team", "interval", "lane", "cf",
] as const;

/** The current query string with the filter params replaced by `filters`', and the rest left alone. */
export function withFilterParams(current: URLSearchParams, filters: BoardFilters): string {
  const next = new URLSearchParams(current.toString());
  for (const k of FILTER_PARAM_KEYS) next.delete(k);
  for (const [k, v] of new URLSearchParams(serializeFilters(filters))) next.append(k, v);
  return next.toString();
}

export function parseFilters(
  params: URLSearchParams | ReadonlyURLSearchParams,
): BoardFilters {
  const lane = params.get("lane") ?? "";
  const types = params.get("type");
  const priorities = params.get("priority");
  // Custom-field constraints: repeated `cf=key~value` (see serializeFilters).
  const customFields: Record<string, string> = {};
  const cfValues =
    typeof params.getAll === "function" ? params.getAll("cf") : [];
  for (const raw of cfValues) {
    const idx = raw.indexOf("~");
    if (idx < 1) continue;
    const key = raw.slice(0, idx).trim();
    const value = raw.slice(idx + 1);
    if (key && value) customFields[key] = value;
  }
  return {
    search: params.get("q") ?? "",
    types: types ? types.split(",").filter(Boolean) : [],
    priorities: priorities ? priorities.split(",").filter(Boolean) : [],
    assigneeId: params.get("assignee") || null,
    labels: (params.get("label") || "").split(",").filter(Boolean),
    columnKeys: (params.get("status") || "").split(",").filter(Boolean),
    workCategories: (params.get("cat") || "").split(",").filter(Boolean),
    createdById: params.get("reporter") || null,
    due: VALID_DUE.has(params.get("due") || "") ? (params.get("due") as DuePreset) : "any",
    milestoneId: params.get("milestone") || null,
    blocked: VALID_BLOCKED.has(params.get("blocked") || "")
      ? (params.get("blocked") as BlockedFilter)
      : "any",
    storyPoints: (params.get("points") || "").split(",").filter(Boolean),
    estimate: VALID_EST.has(params.get("est") || "")
      ? (params.get("est") as EstimateBand)
      : "any",
    teamId: params.get("team") || null,
    intervalId: params.get("interval") || null,
    swimlaneBy: VALID_SWIMLANES.has(lane) ? (lane as SwimlaneKey) : "none",
    customFields,
  };
}

// Minimal structural type so `parseFilters` accepts both the native
// URLSearchParams and Next's read-only `useSearchParams()` return value
// without importing from next/navigation here.
type ReadonlyURLSearchParams = {
  get(name: string): string | null;
  getAll?(name: string): string[];
};

/**
 * Compact multi-select filter — a dropdown with a count badge instead of a row
 * of inline chips (the chip row got unwieldy once custom types like Feature were
 * added). The menu stays open across toggles (base-ui CheckboxItem).
 */
function MultiSelectMenu({
  label,
  options,
  selected,
  onChange,
  colorMap,
  labelMap,
}: {
  label: string;
  options: readonly string[];
  selected: string[];
  onChange: (values: string[]) => void;
  colorMap?: Record<string, string>;
  /** Display text for an option whose raw value is not readable (e.g. NONE). */
  labelMap?: Record<string, string>;
}) {
  const count = selected.length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors",
          count > 0
            ? "border-primary/50 text-foreground"
            : "border-input text-muted-foreground hover:bg-muted",
        )}
      >
        {label}
        {count > 0 && (
          <span className="rounded bg-primary/20 px-1 text-[10px] tabular-nums text-primary">
            {count}
          </span>
        )}
        <ChevronDown className="h-3 w-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        {options.map((opt) => (
          <DropdownMenuCheckboxItem
            key={opt}
            checked={selected.includes(opt)}
            onCheckedChange={(c) =>
              onChange(c ? [...selected, opt] : selected.filter((s) => s !== opt))
            }
          >
            <span className={cn("rounded px-1.5 py-0.5 text-xs", colorMap?.[opt])}>
              {/* Title-casing suits enum-ish values (BUSINESS → Business) but
                  mangles a label the user typed and turns "13" into "13". An
                  explicit labelMap entry wins outright. */}
              {labelMap?.[opt] ?? opt.charAt(0) + opt.slice(1).toLowerCase()}
            </span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const DEFAULT_TYPE_COLOR = "bg-muted text-muted-foreground";

const typeColors: Record<string, string> = {
  EPIC: "bg-purple-500/20 text-purple-400",
  STORY: "bg-blue-500/20 text-blue-400",
  TASK: "bg-cyan-500/20 text-cyan-400",
  BUG: "bg-red-500/20 text-red-400",
  SUBTASK: "bg-muted text-muted-foreground",
  FEATURE: "bg-emerald-500/20 text-emerald-400",
};

/**
 * Chip color for a (bare, uppercase) type key — falls back to a neutral muted
 * color so any unknown/custom org type still renders a sensible chip instead of
 * the generic active-primary tint.
 */
export function colorFor(type: string): string {
  return typeColors[type] ?? DEFAULT_TYPE_COLOR;
}

const priorityColors: Record<string, string> = {
  CRITICAL: "bg-red-500/20 text-red-400",
  HIGH: "bg-orange-500/20 text-orange-400",
  MEDIUM: "bg-yellow-500/20 text-yellow-400",
  LOW: "bg-green-500/20 text-green-400",
};

/** Why the swimlane is locked while stand-up groups the board by person. */
export const STANDUP_SWIMLANE_NOTE = "Grouped by person for stand-up";

/**
 * The swimlane choice on its own: presentation, not a filter (see the note in
 * filter-baseline), so a board using the query language keeps it beside the
 * query bar.
 */
export function SwimlaneSelect({
  value,
  onChange,
  disabled = false,
  note,
}: {
  value: SwimlaneKey;
  onChange: (v: SwimlaneKey) => void;
  /** Locked by the board (stand-up groups by person, USMCPO-58 1d). */
  disabled?: boolean;
  /** Why it is locked: visible beside the select and its description. */
  note?: string;
}) {
  const noteId = useId();
  const showNote = disabled && !!note;
  return (
    <div className="flex items-center gap-1">
      <span className="text-xs text-muted-foreground mr-1">Swimlanes:</span>
      <Select
        items={Object.fromEntries(SWIMLANE_OPTIONS.map((o) => [o.value, o.label]))}
        value={value}
        disabled={disabled}
        onValueChange={(v) => onChange(VALID_SWIMLANES.has(v as string) ? (v as SwimlaneKey) : "none")}
      >
        <SelectTrigger
          size="sm"
          aria-label="Group into swimlanes"
          aria-describedby={showNote ? noteId : undefined}
          className="h-7 text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SWIMLANE_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {showNote && (
        <span id={noteId} className="text-xs text-muted-foreground">
          {note}
        </span>
      )}
    </div>
  );
}

/**
 * How one interval reads in the Interval dropdown.
 *
 * The list is the project's whole interval set — the API applies no
 * `intervalKind` filter — so Program Increments appear here next to the
 * sprints, and "PI 3" and "Sprint 3" are the same shape of string. Scoping a
 * board to a PI covers a quarter rather than two weeks, so the option and the
 * trigger both have to say which one you picked; an unmarked PI selection reads
 * as a sprint and silently misrepresents what is on screen.
 *
 * Anything that is not a PI keeps its plain name, including an unrecognised
 * kind — the label must never claim a PI it cannot verify.
 */
export function intervalOptionLabel(interval: Interval): string {
  const name = interval.name || `Interval ${interval.number ?? ""}`.trim();
  return interval.intervalKind === PI_KIND ? `${name} (whole PI)` : name;
}

export function FilterBar({
  filters,
  onFilterChange,
  members,
  intervals,
  teams = [],
  hideTeamControl = false,
  swimlaneLock,
  presentLabelNames = [],
  boardColumns = [],
  milestoneOptions = [],
  presentPointValues = [],
  showEstimate = false,
  orgId,
  showSwimlane = false,
  customFields = [],
  presentTypeKeys,
  presentCustomFieldKeys,
  baseFilters = emptyFilters,
  actions,
  notice,
}: FilterBarProps) {
  const [searchFocused, setSearchFocused] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const currentUserId = useCurrentUserId();
  // Drive the Type filter off the org's ACTUAL types (built-ins + custom) so a
  // custom type like "Feature" appears as a filter chip too. `bareKeys` falls
  // back to the built-in five while the types load. Build a color map covering
  // every visible key so unknown/custom types get a neutral chip color.
  const { bareKeys: typeOptions, types: typeRows } = useWorkItemTypes(orgId);
  // The assistant gets these filters as ids (never the search text): label
  // names map to ids through the org's catalogue, fetched only while a label
  // filter is on (the same request and cache as the labels manager).
  const labelCatalogue = useQuery({
    queryKey: useOrgQueryKey("labels", "__all__"),
    queryFn: () => jsonFetch<{ id: string; name: string }[]>(`/api/v1/orgs/${orgId}/labels`),
    enabled: filters.labels.length > 0,
    staleTime: 60_000,
  });
  const assistantFilters = useMemo(
    () => filterIdsFromClassic(filters, typeRows ?? [], labelCatalogue.data ?? []),
    [filters, typeRows, labelCatalogue.data],
  );
  useFiltersPageContext(assistantFilters);
  const typeColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of typeOptions) map[t] = colorFor(t);
    return map;
  }, [typeOptions]);
  // Scope the Type filter to the types actually on this board (what it can
  // display), not the org's whole catalog — but always keep an active selection
  // visible so it stays removable. No prop ⇒ full catalog (backward compatible).
  const shownTypeOptions = useMemo(() => {
    const base = typeOptions.length > 0 ? typeOptions : WORK_ITEM_TYPES;
    if (!presentTypeKeys || presentTypeKeys.length === 0) return base;
    const present = new Set(presentTypeKeys);
    for (const t of filters.types) present.add(t);
    return base.filter((t) => present.has(t));
  }, [typeOptions, presentTypeKeys, filters.types]);
  // FR "Assigned to me": one-click filter to the current user on any board view.
  // The Team filter's labels: its value and its tooltip read from here.
  const teamLabels: Record<string, string> = {
    __all__: "All teams",
    ...Object.fromEntries(teams.map((t) => [t.id, t.name])),
  };
  const assignedToMe =
    currentUserId !== null && filters.assigneeId === currentUserId;

  const filterableCustomFields = customFields.filter((f) => {
    if (!FILTERABLE_CUSTOM_KINDS.has(f.fieldType)) return false;
    // Scope to fields the board's items actually use (plus any active filter so
    // it stays clearable). No scoping info ⇒ show all (backward compatible).
    if (!presentCustomFieldKeys) return true;
    return (
      presentCustomFieldKeys.includes(f.key) ||
      Boolean(filters.customFields?.[f.key])
    );
  });

  const setCustom =(key: string, value: string | null) => {
    const next = { ...(filters.customFields ?? {}) };
    if (value) next[key] = value;
    else delete next[key];
    onFilterChange({ ...filters, customFields: next });
  };

  // What is narrowing the board RIGHT NOW, measured against the board's own
  // unfiltered state rather than a globally empty filter — so a Sprint board's
  // sprint scope doesn't read as a filter the user applied (and so "Clear"
  // doesn't offer to remove it).
  const activeKeys = useMemo(
    () => new Set<FilterKey>(activeFilterKeys(filters, baseFilters)),
    [filters, baseFilters],
  );
  const hasFilters = activeKeys.size > 0;

  /**
   * Progressive disclosure, the way Jira/Linear/Asana/Monday all settle on it:
   * search first, a small high-frequency set inline, the long tail one click
   * away. Ordering inline by how often a board is actually sliced that way —
   * "who is this on" beats "which sprint" beats everything else.
   *
   * The one rule that matters more than the layout: an ACTIVE filter is never
   * hidden. A collapsed filter still narrowing the board is how you get a user
   * staring at an empty screen wondering what broke. So the overflow row forces
   * itself open whenever anything in it is set, and the toggle carries a count.
   */
  const overflowCount = OVERFLOW_KEYS.filter((k) => activeKeys.has(k)).length;
  const showOverflow = moreOpen || overflowCount > 0;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 px-4 py-2 border-b bg-background/50">
      <div
        className={cn(
          "flex w-full items-center gap-1.5 rounded-lg border px-2 transition-colors sm:w-auto",
          searchFocused ? "border-ring ring-3 ring-ring/50" : "border-input"
        )}
      >
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          placeholder="Search tickets..."
          value={filters.search}
          onChange={(e) =>
            onFilterChange({ ...filters, search: e.target.value })
          }
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          className="h-8 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground sm:h-7 sm:w-40"
        />
      </div>

      {currentUserId && (
        <Button
          size="sm"
          variant={assignedToMe ? "default" : "outline"}
          aria-pressed={assignedToMe}
          className="h-7 gap-1.5"
          onClick={() =>
            onFilterChange({
              ...filters,
              assigneeId: assignedToMe ? null : currentUserId,
            })
          }
        >
          <UserCheck className="h-3.5 w-3.5" />
          Assigned to me
        </Button>
      )}

      <div className="flex items-center gap-1">
        <span className="text-xs text-muted-foreground mr-1">Assignee:</span>
        <SearchableSelect
          size="sm"
          aria-label="Filter by assignee"
          className="h-7 text-xs"
          searchPlaceholder="Search people…"
          emptyText="No matching people"
          value={filters.assigneeId ?? "__all__"}
          onValueChange={(v) =>
            onFilterChange({
              ...filters,
              assigneeId: v && v !== "__all__" ? v : null,
            })
          }
          options={[
            { value: "__all__", label: "All" },
            ...members.map((m) => ({
              value: m.userId,
              label: m.user?.displayName ?? m.user?.email ?? "Unknown",
            })),
          ]}
        />
      </div>

      <MultiSelectMenu
        label="Type"
        options={shownTypeOptions}
        selected={filters.types}
        onChange={(types) => onFilterChange({ ...filters, types })}
        colorMap={typeColorMap}
      />

      <MultiSelectMenu
        label="Priority"
        options={PRIORITIES}
        selected={filters.priorities}
        onChange={(priorities) => onFilterChange({ ...filters, priorities })}
        colorMap={priorityColors}
      />

      {presentLabelNames.length > 0 && (
        <MultiSelectMenu
          label="Label"
          options={presentLabelNames}
          selected={filters.labels}
          onChange={(labels) => onFilterChange({ ...filters, labels })}
        />
      )}

      {/* Everything past this point is the long tail: useful, but not what a
          board is sliced by minute to minute. One click away, and forced open
          below whenever any of it is active. */}
      <button
        type="button"
        onClick={() => setMoreOpen((v) => !v)}
        aria-expanded={showOverflow}
        className={cn(
          "inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors",
          overflowCount > 0
            ? "border-primary/50 text-foreground"
            : "border-input text-muted-foreground hover:bg-muted",
        )}
      >
        {showOverflow ? "Fewer filters" : "More filters"}
        {overflowCount > 0 && (
          <span className="rounded bg-primary/20 px-1 text-[10px] tabular-nums text-primary">
            {overflowCount}
          </span>
        )}
      </button>

      {showSwimlane && (
        <SwimlaneSelect
          value={swimlaneLock ?? filters.swimlaneBy}
          disabled={swimlaneLock !== undefined}
          note={swimlaneLock !== undefined ? STANDUP_SWIMLANE_NOTE : undefined}
          onChange={(swimlaneBy) => onFilterChange({ ...filters, swimlaneBy })}
        />
      )}

      {hasFilters && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => onFilterChange(resetToBaseline(filters, baseFilters))}
          className="gap-1 text-muted-foreground"
        >
          <X className="h-3 w-3" />
          Clear
        </Button>
      )}
      {/* The scope notice, inline. It says what is narrowing this board, which
          is what the rest of this band says, so it reads here and costs no
          vertical space. */}
      {notice}

      {/* The board's own actions, rendered BARE rather than wrapped in an
          `ml-auto` group here. Boards already wrap their primary action in
          `<BoardToolbarActions>` (which IS that group), and a wrapper added
          here would fight it: in select mode the content legitimately starts
          left -- "N selected", then the bulk controls -- with only "Done"
          taking the right edge. Reusing the existing idiom keeps one concept
          instead of two, and the band's reading order unchanged. */}
      {actions}

      {showOverflow && (
        // Second row rather than a popover: these controls are Selects, and a
        // Select inside a dropdown portal is a well-known focus/click-outside
        // trap. A row also lets several be read at once, which is the point of
        // opening it.
        <div className="flex w-full flex-wrap items-center gap-3 border-t pt-2">
          {boardColumns.length > 0 && (
            <MultiSelectMenu
              label="Status"
              options={boardColumns.map((c) => c.key)}
              selected={filters.columnKeys}
              onChange={(columnKeys) => onFilterChange({ ...filters, columnKeys })}
            />
          )}

          <MultiSelectMenu
            label="Category"
            options={["BUSINESS", "ENABLER"]}
            selected={filters.workCategories}
            onChange={(workCategories) => onFilterChange({ ...filters, workCategories })}
          />

          <div className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground mr-1">Due:</span>
            <Select
              items={Object.fromEntries(DUE_PRESETS.map((o) => [o.value, o.label]))}
              value={filters.due}
              onValueChange={(v) =>
                onFilterChange({
                  ...filters,
                  due: VALID_DUE.has(v as string) ? (v as DuePreset) : "any",
                })
              }
            >
              <SelectTrigger size="sm" aria-label="Filter by due date" className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DUE_PRESETS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {milestoneOptions.length > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground mr-1">Milestone:</span>
              <Select
                items={{
                  __all__: "Any milestone",
                  ...Object.fromEntries(milestoneOptions.map((m) => [m.id, m.title])),
                }}
                value={filters.milestoneId ?? "__all__"}
                onValueChange={(v) =>
                  onFilterChange({
                    ...filters,
                    milestoneId: v && v !== "__all__" ? v : null,
                  })
                }
              >
                <SelectTrigger size="sm" aria-label="Filter by milestone" className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">Any milestone</SelectItem>
                  {milestoneOptions.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground mr-1">Blocked:</span>
            <Select
              items={Object.fromEntries(BLOCKED_OPTIONS.map((o) => [o.value, o.label]))}
              value={filters.blocked}
              onValueChange={(v) =>
                onFilterChange({
                  ...filters,
                  blocked: VALID_BLOCKED.has(v as string) ? (v as BlockedFilter) : "any",
                })
              }
            >
              <SelectTrigger size="sm" aria-label="Filter by blocked state" className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {BLOCKED_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {showEstimate && (
            <div className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground mr-1">Estimate:</span>
              <Select
                items={Object.fromEntries(ESTIMATE_BANDS.map((o) => [o.value, o.label]))}
                value={filters.estimate}
                onValueChange={(v) =>
                  onFilterChange({
                    ...filters,
                    estimate: VALID_EST.has(v as string) ? (v as EstimateBand) : "any",
                  })
                }
              >
                <SelectTrigger size="sm" aria-label="Filter by estimate" className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ESTIMATE_BANDS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {presentPointValues.length > 0 && (
            <MultiSelectMenu
              label="Points"
              options={presentPointValues}
              selected={filters.storyPoints}
              onChange={(storyPoints) => onFilterChange({ ...filters, storyPoints })}
              labelMap={{ [NO_ESTIMATE]: "No estimate" }}
            />
          )}

          {members.length > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground mr-1">Reporter:</span>
              <SearchableSelect
                size="sm"
                aria-label="Filter by reporter"
                className="h-7 text-xs"
                searchPlaceholder="Search people…"
                emptyText="No matching people"
                value={filters.createdById ?? "__all__"}
                onValueChange={(v) =>
                  onFilterChange({
                    ...filters,
                    createdById: v && v !== "__all__" ? v : null,
                  })
                }
                options={[
                  { value: "__all__", label: "All" },
                  ...members.map((m) => ({
                    value: m.userId,
                    label: m.user?.displayName ?? m.user?.email ?? "Unknown",
                  })),
                ]}
              />
            </div>
          )}

      {teams.length > 0 && !hideTeamControl && (
        // A long team name (USMCPO-96): the picker stops at 192px with the
        // name in its tooltip, and the list below it shows the name in full.
        // A stale `?team=` id reads "Unknown team", so the empty board says why.
        <div className="flex min-w-0 items-center gap-1">
          <span className="text-xs text-muted-foreground mr-1">Team:</span>
          <Select
            items={teamLabels}
            value={filters.teamId ?? "__all__"}
            onValueChange={(v) =>
              onFilterChange({
                ...filters,
                teamId: v && v !== "__all__" ? v : null,
              })
            }
          >
            <SelectTrigger size="sm" aria-label="Filter by team" className="h-7 min-w-0 max-w-48 text-xs">
              <SelectValue className="min-w-0">
                {(v: string | null) => <CutName name={labelFrom(teamLabels, v ?? "__all__", "Unknown team")} />}
              </SelectValue>
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} className={LONG_NAME_LIST}>
              <SelectItem value="__all__">
                <span className={LONG_NAME_TEXT}>All teams</span>
              </SelectItem>
              {teams.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  <span className={LONG_NAME_TEXT}>{t.name}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {intervals.length > 0 && (
        <div className="flex items-center gap-1">
          <span className="text-xs text-muted-foreground mr-1">Interval:</span>
          <Select
            items={{
              __all__: "All",
              ...Object.fromEntries(intervals.map((s) => [s.id, intervalOptionLabel(s)])),
            }}
            value={filters.intervalId ?? "__all__"}
            onValueChange={(v) =>
              onFilterChange({
                ...filters,
                intervalId: v && v !== "__all__" ? v : null,
              })
            }
          >
            <SelectTrigger size="sm" aria-label="Filter by interval" className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All</SelectItem>
              {intervals.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {intervalOptionLabel(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {filterableCustomFields.map((f) => {
        const current = filters.customFields?.[f.key] ?? "";
        if (f.fieldType === "CHECKBOX") {
          const active = current === "true";
          return (
            <Button
              key={f.id}
              size="sm"
              variant={active ? "default" : "outline"}
              aria-pressed={active}
              className="h-7 gap-1.5"
              onClick={() => setCustom(f.key, active ? null : "true")}
            >
              {f.name}
            </Button>
          );
        }
        if (f.fieldType === "TEXT") {
          return (
            <div key={f.id} className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground mr-1">{f.name}:</span>
              <input
                type="text"
                aria-label={`Filter by ${f.name}`}
                placeholder="Contains…"
                value={current}
                onChange={(e) => setCustom(f.key, e.target.value || null)}
                className="h-7 w-32 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          );
        }
        // SELECT / MULTI_SELECT — pick one option to match.
        return (
          <div key={f.id} className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground mr-1">{f.name}:</span>
            <Select
              items={{
                __all__: "All",
                ...Object.fromEntries(f.options.map((o) => [o, o])),
              }}
              value={current || "__all__"}
              onValueChange={(v) => setCustom(f.key, v && v !== "__all__" ? v : null)}
            >
              <SelectTrigger
                size="sm"
                aria-label={`Filter by ${f.name}`}
                className="h-7 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All</SelectItem>
                {f.options.map((o) => (
                  <SelectItem key={o} value={o}>
                    {o}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        );
      })}

        </div>
      )}

    </div>
  );
}

/** True when a custom-field value counts as "set"/used on an item. */
export function customFieldHasValue(v: unknown): boolean {
  if (v === null || v === undefined || v === "" || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * Client-side predicate: does an item's stored custom-field values satisfy the
 * active `customFields` filter map? Used by board views that filter loaded
 * items in JS (mirrors the server-side JSON-path build in build-where.ts).
 *
 *   - SELECT / TEXT → the stored scalar equals (TEXT: contains, case-insensitive).
 *   - MULTI_SELECT → the stored array contains the chosen option.
 *   - CHECKBOX → the stored value is exactly `true` (filter value "true").
 * An unknown key or a field kind we don't filter on is treated as a pass-through.
 */
export function matchesCustomFieldFilters(
  itemCustomFields: Record<string, unknown> | null | undefined,
  active: Record<string, string>,
  defs: CustomField[],
): boolean {
  const entries = Object.entries(active).filter(([, v]) => v);
  if (entries.length === 0) return true;
  const values = itemCustomFields ?? {};
  const byKey = new Map(defs.map((d) => [d.key, d]));

  for (const [key, wanted] of entries) {
    const def = byKey.get(key);
    if (!def || !FILTERABLE_CUSTOM_KINDS.has(def.fieldType)) continue;
    const stored = values[key];
    switch (def.fieldType) {
      case "CHECKBOX":
        if (stored !== true) return false;
        break;
      case "MULTI_SELECT": {
        const arr = Array.isArray(stored) ? stored : [];
        if (!arr.includes(wanted)) return false;
        break;
      }
      case "TEXT": {
        const s = typeof stored === "string" ? stored : "";
        if (!s.toLowerCase().includes(wanted.toLowerCase())) return false;
        break;
      }
      default: // SELECT
        if (stored !== wanted) return false;
        break;
    }
  }
  return true;
}
