"use client"

import * as React from "react"
import { Select as SelectPrimitive } from "@base-ui/react/select"

import { cn } from "@/lib/utils"
import { ChevronDownIcon, CheckIcon, ChevronUpIcon } from "lucide-react"

/**
 * Walk the Select's subtree and map each <SelectItem value> to its (string)
 * label. base-ui's <Select.Value> renders the raw value unless the Root is
 * given an `items` map; deriving it here means every call site shows labels
 * (not raw enum values / UUIDs) without having to hand-maintain a map. Items
 * whose label isn't a plain string are skipped (base-ui falls back gracefully).
 */
/**
 * Flatten a SelectItem's children to a display string. Handles a plain
 * string/number AND interpolated children like `{p.key} - {p.name}` (which JSX
 * compiles to an array). Without the array case, such items were skipped, the
 * derived `items` map had no label for that value, and <Select.Value> fell back
 * to rendering the RAW value — e.g. a project UUID instead of its name.
 */
function selectItemLabel(children: React.ReactNode): string | null {
  if (typeof children === "string" || typeof children === "number") {
    return String(children)
  }
  if (Array.isArray(children)) {
    const parts = children.filter(
      (c): c is string | number =>
        typeof c === "string" || typeof c === "number",
    )
    if (parts.length > 0) return parts.map(String).join("").trim()
  }
  return null
}

function collectSelectItems(
  node: React.ReactNode,
  acc: Record<string, React.ReactNode>,
): Record<string, React.ReactNode> {
  React.Children.forEach(node, (child) => {
    if (!React.isValidElement(child)) return
    const props = child.props as { value?: unknown; children?: React.ReactNode }
    if (child.type === SelectItem && props.value !== undefined) {
      const label = selectItemLabel(props.children)
      if (label !== null) acc[String(props.value)] = label
    } else if (props.children) {
      collectSelectItems(props.children, acc)
    }
  })
  return acc
}

function SelectWithDerivedItems({
  items,
  children,
  ...props
}: SelectPrimitive.Root.Props<unknown>) {
  // Honor an explicit `items` map; otherwise derive one from the SelectItem
  // children so <Select.Value> shows labels instead of raw values everywhere.
  const derivedItems = React.useMemo(
    () => items ?? collectSelectItems(children, {}),
    [items, children],
  )
  return (
    <SelectPrimitive.Root items={derivedItems} {...props}>
      {children}
    </SelectPrimitive.Root>
  )
}

// Cast back to base-ui's generic Root type so call sites keep inferring the
// value type (e.g. `onValueChange={(v) => …}` stays typed, not `any`).
const Select = SelectWithDerivedItems as unknown as typeof SelectPrimitive.Root

function SelectGroup({ className, ...props }: SelectPrimitive.Group.Props) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1 p-1", className)}
      {...props}
    />
  )
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("flex flex-1 text-left", className)}
      {...props}
    />
  )
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: SelectPrimitive.Trigger.Props & {
  size?: "sm" | "default"
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-1.5 rounded-lg border border-input bg-[var(--bg)] py-2 pr-2 pl-2.5 text-sm whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:bg-[var(--input-fill)] dark:hover:bg-[var(--input-fill-hover)] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon
        render={
          <ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />
        }
      />
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  alignItemWithTrigger = true,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<
    SelectPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger"
  >) {
  return (
    // The stacking classes belong on the PORTAL element, not only on the
    // positioner below (COSMOS-173).
    //
    // A modal Select renders an invisible full-viewport "internal backdrop"
    // (position:fixed, inset:0, NO z-index) as a sibling of the positioner.
    // That backdrop is what absorbs a press aimed anywhere other than the
    // option list, so such a press closes the list and nothing else.
    //
    // Inside a Dialog the Select portals into the DIALOG's portal element, so
    // that backdrop shares a stacking context with DialogOverlay — which we
    // paint at z-50. An auto z-index loses to z-50, so the backdrop sat
    // UNDERNEATH the dialog's overlay and never received the press: the overlay
    // did, and the dialog dismissed, taking an unsaved draft with it. Raising
    // the portal (equal z-index, later sibling) puts the backdrop AND the popup
    // above the overlay, so the press lands where it was aimed.
    //
    // Outside a dialog this is a no-op — the positioner already carried z-50.
    <SelectPrimitive.Portal data-slot="select-portal" className="relative z-50">
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        className="isolate z-50"
      >
        {/* USMCPO-106: in a list over the trigger (always trigger-wide), row
            text may run 28px into the check mark's 32px space, as it did
            before rows wrapped, so names that showed in full stay on one
            line. Content-sized (opt-in) lists keep the text clear of it. */}
        <SelectPrimitive.Popup
          data-slot="select-content"
          data-align-trigger={alignItemWithTrigger}
          className={cn("relative isolate z-50 max-h-(--available-height) w-(--anchor-width) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[align-trigger=true]:animate-none data-[align-trigger=true]:**:data-[slot=select-item-text]:-mr-7 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", className )}
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List>{children}</SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({
  className,
  ...props
}: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={cn("px-1.5 py-1 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className
      )}
      {...props}
    >
      {/* USMCPO-106: a long name wraps (breaking inside a long word) instead of
          being cut at the list's edge. */}
      <SelectPrimitive.ItemText
        data-slot="select-item-text"
        className="flex min-w-0 flex-1 gap-2 whitespace-normal [overflow-wrap:anywhere]"
      >
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
        }
      >
        <CheckIcon className="pointer-events-none" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        "top-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronUpIcon
      />
    </SelectPrimitive.ScrollUpArrow>
  )
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        "bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronDownIcon
      />
    </SelectPrimitive.ScrollDownArrow>
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectTrigger,
  SelectValue,
}
