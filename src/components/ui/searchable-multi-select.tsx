"use client";

import * as React from "react";
import { Combobox } from "@base-ui/react/combobox";
import { ChevronDownIcon, CheckIcon, SearchIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { optionMatches, type SearchableOption } from "@/components/ui/searchable-select";
import { LONG_NAME_SEARCH_LIST, LONG_NAME_TEXT } from "@/components/ui/long-name";

/**
 * The multi-select sibling of <SearchableSelect>: a dropdown with a built-in
 * filter input that lets you pick ANY number of options. Built on base-ui's
 * Combobox in `multiple` mode so the popup stays open while you toggle items and
 * the filter clears after each pick. Shares the single-select variant's visual
 * language, so search behaves consistently across dropdowns — use it wherever a
 * checkbox/multi dropdown would otherwise force users to scroll a long list
 * (e.g. assignees on a large org). (COSMOS-37)
 *
 * Controlled shape mirrors the checkbox lists it replaces: an array of string
 * ids in, an array of string ids out. Selection ORDER is preserved — existing
 * ids keep their position and newly-checked ids are appended — so a
 * "primary-first" convention survives the swap. Filtering is case-insensitive
 * substring matching against each item's `label`, widened to its optional
 * `searchText` when one is given — so a picker can match on something it does
 * not render, e.g. a member's email behind their display name (COSMOS-171).
 */
export function SearchableMultiSelect({
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "No matches",
  maxLabels = 2,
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
  value: string[];
  onValueChange: (value: string[]) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  /** How many selected labels to show in the trigger before collapsing to "+N". */
  maxLabels?: number;
  size?: "sm" | "default";
  /** Classes for the trigger button (width, etc.) — matches <SelectTrigger>. */
  className?: string;
  /** Classes for the popup container. */
  contentClassName?: string;
  disabled?: boolean;
  /**
   * As on <SearchableSelect> (USMCPO-96): for lists of long names, the popup
   * gets a steady width that can be wider than the trigger. Rows wrap and the
   * trigger's tooltip lists EVERY pick (its text stops at `maxLabels`) with or
   * without it (USMCPO-106).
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
  // Stable prefix for the per-row description ids that `aria-describedby`
  // points at; several of these dropdowns can be open on one page.
  const descId = React.useId();
  // Control by the matching option objects (in `value` order) so base-ui's
  // referential equality (Object.is) lines up with the rendered items AND the
  // selection order the caller passed in is preserved. Map back to string ids at
  // the boundary so call sites stay string[]-in / string[]-out.
  const selected = React.useMemo(
    () =>
      value
        .map((v) => options.find((o) => o.value === v))
        .filter((o): o is SearchableOption => o != null),
    [options, value],
  );

  return (
    <Combobox.Root
      multiple
      items={options}
      filter={(item: SearchableOption, query: string) => {
        // Label OR searchText, never searchText INSTEAD of the label. This read
        // `searchText ?? label`, so a caller that passed a row's detail (and not
        // a copy of the label with it) made the label unsearchable — the CQL
        // value pickers pass `s.detail`, so typing a sprint's own name into the
        // Sprint picker matched nothing. COSMOS-171's fixture duplicated the
        // label into its searchText, which is why no test saw it.
        return optionMatches(item, query);
      }}
      value={selected}
      onValueChange={(next: SearchableOption[]) =>
        onValueChange(next.map((o) => o.value))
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
        <Combobox.Value>
          {(vals: SearchableOption[]) =>
            vals.length === 0 ? (
              <span className="line-clamp-1 flex-1 text-left text-muted-foreground">
                {placeholder}
              </span>
            ) : (
              <span
                className="line-clamp-1 flex-1 text-left"
                title={vals.map((v) => v.label).join(", ")}
              >
                {vals
                  .slice(0, maxLabels)
                  .map((v) => v.label)
                  .join(", ")}
                {vals.length > maxLabels ? ` +${vals.length - maxLabels}` : ""}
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
                  // As in <SearchableSelect>: the row's accessible NAME stays the
                  // label, and a description under it is attached as a
                  // description, so `getByRole("option", { name })` and a
                  // screen reader both still get the label alone. Also as
                  // there: the description is hidden from the name rather than
                  // the label repeated in an aria-label (WCAG 2.5.3).
                  aria-describedby={item.description ? `${descId}-${item.value}` : undefined}
                  className="relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  {item.description ? (
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={LONG_NAME_TEXT}>{item.label}</span>
                      <span id={`${descId}-${item.value}`} aria-hidden="true" className="line-clamp-2 text-xs text-muted-foreground">
                        {item.description}
                      </span>
                    </span>
                  ) : (
                    <span className={cn("flex-1", LONG_NAME_TEXT)}>{item.label}</span>
                  )}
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
