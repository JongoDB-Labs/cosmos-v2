"use client";

import * as React from "react";
import { Combobox } from "@base-ui/react/combobox";
import { ChevronDownIcon, CheckIcon, SearchIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { LONG_NAME_SEARCH_LIST, LONG_NAME_TEXT } from "@/components/ui/long-name";

export interface SearchableOption {
  value: string;
  label: string;
  disabled?: boolean;
  /**
   * Extra text the filter should match, for details worth searching but not
   * worth rendering in every row (a member's email, or a field's aliases and
   * description). WIDENS the label — it never replaces it — so a caller may
   * pass a bare detail without making the label unfindable. Honoured by both
   * <SearchableSelect> and <SearchableMultiSelect>, via `optionMatches`.
   */
  searchText?: string;
  /**
   * A one-line explanation rendered under the label, muted, by both pickers.
   * Only for lists whose entries need it — a field catalogue, say, where
   * `Ancestor` means nothing without "any item above this one, at any depth",
   * or an assignee who can't see the project. Rows without one render exactly
   * as before.
   */
  description?: string;
}

/**
 * The one filter predicate both pickers use: case-insensitive substring over
 * the label and the optional `searchText`.
 *
 * Shared rather than written twice because the two copies had already drifted —
 * the multi-select matched `searchText ?? label` (a REPLACEMENT, which hid any
 * label behind a detail) and the single-select ignored `searchText` entirely, so
 * the field rows in "Add filter" could not be found by alias: typing `interval`
 * or `pi` matched nothing, though both are registry aliases of real fields.
 */
export function optionMatches(option: Pick<SearchableOption, "label" | "searchText">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (option.label.toLowerCase().includes(q)) return true;
  return (option.searchText ?? "").toLowerCase().includes(q);
}

/**
 * A single-select dropdown with a built-in filter input — the searchable
 * counterpart to the shared <Select>. Built on base-ui's Combobox (NOT Select)
 * because Select owns its popup's keyboard typeahead and won't tolerate a
 * focusable filter input inside the popup. Drop-in for the very common
 * `options.map(o => <SelectItem value={o.id}>{label}</SelectItem>)` pattern when
 * the list is long enough to warrant filtering (members, accounts, projects…).
 *
 * API mirrors <Select>'s controlled shape: a string `value` in, a
 * `(string | null)` out — so call sites don't have to juggle base-ui's object
 * item values. Filtering is automatic: base-ui matches the input text against
 * each item's `label` (inferred from the `{ value, label }` shape).
 */
export function SearchableSelect({
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "No matches",
  size = "default",
  className,
  contentClassName,
  disabled,
  longLabels = false,
  id,
  name,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedby,
  "aria-required": ariaRequired,
}: {
  value: string | null | undefined;
  onValueChange: (value: string | null) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  size?: "sm" | "default";
  /** Classes for the trigger button (width, etc.) — matches <SelectTrigger>. */
  className?: string;
  /** Classes for the popup container. */
  contentClassName?: string;
  disabled?: boolean;
  /**
   * For lists of long names (team names: up to 80 characters, maybe with no
   * spaces): the popup gets a steady width that can be wider than the trigger.
   * Opt-in (USMCPO-96). Rows wrap and the value has the full label as its
   * tooltip with or without it (USMCPO-106).
   */
  longLabels?: boolean;
  id?: string;
  name?: string;
  "aria-label"?: string;
  // Accessibility passthrough so this composes inside <FormField> (which spreads
  // id + these aria attributes onto its control).
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
  "aria-required"?: boolean | "true" | "false";
}) {
  // Control by the matching option object so base-ui's referential equality
  // (Object.is) lines up with the rendered items, and map back to the string id
  // at the boundary so call sites stay string-in / string-out.
  // Stable prefix for the per-row description ids that `aria-describedby`
  // points at; several of these dropdowns can be open on one page.
  const descId = React.useId();
  const selected = React.useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  return (
    <Combobox.Root
      items={options}
      filter={(item: SearchableOption, query: string) => optionMatches(item, query)}
      value={selected}
      onValueChange={(next: SearchableOption | null) =>
        onValueChange(next ? next.value : null)
      }
      disabled={disabled}
      name={name}
    >
      <Combobox.Trigger
        id={id}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedby}
        aria-required={ariaRequired}
        data-size={size}
        className={cn(
          "flex w-fit items-center justify-between gap-1.5 rounded-lg border border-input bg-[var(--bg)] py-2 pr-2 pl-2.5 text-sm whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] dark:bg-[var(--input-fill)] dark:hover:bg-[var(--input-fill-hover)] dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          className,
        )}
      >
        <Combobox.Value placeholder={placeholder}>
          {(v: SearchableOption | null) =>
            v ? (
              <span className="line-clamp-1 flex-1 text-left" title={v.label}>
                {v.label}
              </span>
            ) : (
              <span className="line-clamp-1 flex-1 text-left text-muted-foreground">
                {placeholder}
              </span>
            )
          }
        </Combobox.Value>
        <Combobox.Icon
          render={
            <ChevronDownIcon className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
          }
        />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="isolate z-50">
          <Combobox.Popup
            className={cn(
              "relative isolate z-50 flex max-h-(--available-height) w-(--anchor-width) min-w-[12rem] origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
              longLabels && LONG_NAME_SEARCH_LIST,
              contentClassName,
            )}
          >
            <div className="relative border-b border-border p-1.5">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Combobox.Input
                placeholder={searchPlaceholder}
                className="h-8 w-full rounded-md bg-transparent pr-2 pl-7 text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Combobox.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">
              {emptyText}
            </Combobox.Empty>
            {/* USMCPO-106: a column, so on a short screen the list shrinks to the
                room left under the search box and its end stays reachable. */}
            <Combobox.List className="max-h-[min(18rem,var(--available-height))] min-h-0 flex-1 overflow-y-auto p-1">
              {(item: SearchableOption) => (
                <Combobox.Item
                  key={item.value}
                  value={item}
                  disabled={item.disabled}
                  // The row's accessible NAME stays the label even when a
                  // description renders under it; the description is attached
                  // as a description, which is what it is. Letting it fall into
                  // the name instead broke every `getByRole("option", { name })`
                  // selector and made the row read as one long run-on to a
                  // screen reader.
                  //
                  // Done by hiding the description from the name, not by an
                  // aria-label of the label: that label left visible text out
                  // of the name, which fails WCAG 2.5.3 Label in Name (axe
                  // label-content-name-mismatch). A description reached through
                  // aria-describedby is read even when it is aria-hidden.
                  aria-describedby={item.description ? `${descId}-${item.value}` : undefined}
                  className="relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={LONG_NAME_TEXT}>{item.label}</span>
                    {item.description ? (
                      <span
                        id={`${descId}-${item.value}`}
                        aria-hidden="true"
                        className="line-clamp-2 text-xs text-muted-foreground"
                      >
                        {item.description}
                      </span>
                    ) : null}
                  </span>
                  <Combobox.ItemIndicator
                    render={
                      <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
                    }
                  >
                    <CheckIcon className="size-4" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
