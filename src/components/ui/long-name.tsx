/**
 * USMCPO-88/96: let a picker show a long name (up to 80 characters, maybe with
 * no spaces) in full. The closed picker stays inside its box and cuts the name
 * with "…", with the full name in its tooltip; the open list is wider than the
 * picker, up to a cap that fits a phone, and its names wrap.
 */

/**
 * Popup: at least the trigger, as wide as its longest row, capped to fit a
 * phone (the minimum wins over the cap). `w-max`, not `w-auto`: the popup sits
 * in an absolutely placed box, so `w-auto` shrinks near a screen edge.
 */
export const LONG_NAME_LIST = "w-max min-w-(--anchor-width) max-w-[min(20rem,calc(100vw-2rem))]";

/**
 * Searchable popup: a steady width (its rows change as you type, so `w-max`
 * would jump on each key), at least the trigger, and the 12rem floor kept.
 */
export const LONG_NAME_SEARCH_LIST = "w-[max(var(--anchor-width),min(20rem,calc(100vw-2rem)))] min-w-[12rem]";

/** Row text: wraps, and breaks inside a word with no spaces. */
export const LONG_NAME_TEXT = "min-w-0 whitespace-normal [overflow-wrap:anywhere]";

/** Closed picker value: one line with "…", full name on hover. */
export function CutName({ name }: { name: string }) {
  return (
    <span className="truncate" title={name}>
      {name}
    </span>
  );
}

/**
 * A label from a call site's map, read with an own-property check so a value
 * from a URL such as `constructor` cannot pick up an inherited property.
 */
export function labelFrom(labels: Record<string, string>, value: string, fallback: string): string {
  return Object.hasOwn(labels, value) ? labels[value] : fallback;
}
