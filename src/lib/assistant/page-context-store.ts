"use client";

/**
 * What the user has open, for the assistant: the project, board, last-opened
 * work item and board filters.
 *
 * The pages WRITE here (project layout, board, card sheet, filter bar) and the
 * assistant panel READS at send time. The panel lives in the docked drawer,
 * which stays open while the user moves between pages, so the store must say
 * what is open NOW:
 *
 *  - Ownership tokens: `set` returns a token and `clear(key, token)` does
 *    nothing if a newer writer set the key since. A page unmounting after the
 *    next one mounted can't wipe the next one's value.
 *  - The work item and the filters record the pathname they were set on.
 *    `clearIfNavigated` (called by the always-mounted drawer on every
 *    pathname change) drops them when the user leaves that page, so coming
 *    back later does not revive an old "this". The panel also ignores them if
 *    the pathname differs, as a second guard.
 *  - The off switch and the per-part mutes live here, not in panel state, so
 *    closing the drawer or switching tabs does not turn context back on. The
 *    off switch is also remembered in localStorage when it is available.
 *
 * Labels are for the chip only and are NEVER sent; the server gets ids.
 */
import { create } from "zustand";
import { pageKindFor, type PageKind } from "./page-kind";

export interface ContextSlot {
  id: string;
  /** Shown on the chip only. */
  label: string;
  /** The page it was set on (work item, filters). */
  pathname?: string;
}

/** Board filters as structured ids — never the search text or a query string. */
export interface FilterIds {
  assigneeIds?: string[];
  statusKeys?: string[];
  typeIds?: string[];
  labelIds?: string[];
  /** Some active filter is not sent (search text, priority, ...). A flag, never the filter. */
  others?: boolean;
}

export interface FiltersSlot {
  ids: FilterIds;
  /** How many values, for the chip ("2 filters"). */
  count: number;
  pathname: string;
}

type Key = "project" | "board" | "workItem" | "filters";

type Values = {
  project?: ContextSlot;
  board?: ContextSlot;
  workItem?: ContextSlot;
  filters?: FiltersSlot;
};

export interface PageContextState extends Values {
  owners: Partial<Record<Key, number>>;
  /** Context turned off by the user. Remembered across drawer unmounts. */
  off: boolean;
  /** A part's ×: the exact value (id or filter signature) that is not sent. */
  muted: Partial<Record<Key, string>>;
  set: <K extends Key>(key: K, value: NonNullable<Values[K]>) => number;
  clear: (key: Key, token: number) => void;
  clearIfNavigated: (pathname: string) => void;
  mute: (key: Key) => void;
  setOff: (off: boolean) => void;
  /** The last send's context and what the server kept of it (the panel's strike-through). */
  last: { sent: ContextBody; accepted: AcceptedContext | null } | null;
  recordSent: (sent: ContextBody) => void;
  recordAccepted: (accepted: AcceptedContext) => void;
}

/** The server's `context` event: each id it kept, or false; whether the filters were used. */
export interface AcceptedContext {
  projectId: string | false;
  boardId: string | false;
  workItemId: string | false;
  filters: "all" | "some" | "none" | false;
}

const OFF_KEY = "cosmos:assistant:page-context-off";

function readOff(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(OFF_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOff(off: boolean) {
  try {
    if (off) window.localStorage.setItem(OFF_KEY, "1");
    else window.localStorage.removeItem(OFF_KEY);
  } catch {
    /* storage unavailable: the switch still holds for this tab */
  }
}

let nextToken = 0;

/** A filter set's identity, so a × mutes this set and not the next one. */
export function filterSignature(ids: FilterIds): string {
  const part = (xs?: string[]) => [...(xs ?? [])].sort().join(",");
  return `a:${part(ids.assigneeIds)}|s:${part(ids.statusKeys)}|t:${part(ids.typeIds)}|l:${part(ids.labelIds)}`;
}

/** The value of a slot that a mute is compared against. */
function identity(state: Values, key: Key): string | undefined {
  // Filters: the set, the `others` flag and the page they are on, so a × on one
  // board's filters (or on "Other filters") does not hide another board's.
  if (key === "filters") {
    const f = state.filters;
    return f ? `${f.pathname}#${filterSignature(f.ids)}|o:${f.ids.others ? 1 : 0}` : undefined;
  }
  return state[key]?.id;
}

export const usePageContextStore = create<PageContextState>()((set, get) => ({
  owners: {},
  off: readOff(),
  muted: {},
  set: (key, value) => {
    const token = ++nextToken;
    set((s) => ({ ...s, [key]: value, owners: { ...s.owners, [key]: token } }));
    return token;
  },
  clear: (key, token) => {
    if (get().owners[key] !== token) return;
    set((s) => ({ ...s, [key]: undefined, owners: { ...s.owners, [key]: undefined } }));
  },
  clearIfNavigated: (pathname) => {
    const s = get();
    const patch: Partial<Values> = {};
    if (s.workItem && s.workItem.pathname !== pathname) patch.workItem = undefined;
    if (s.filters && s.filters.pathname !== pathname) patch.filters = undefined;
    if (Object.keys(patch).length > 0) set(patch);
  },
  mute: (key) => {
    const value = identity(get(), key);
    if (value !== undefined) set((s) => ({ muted: { ...s.muted, [key]: value } }));
  },
  setOff: (off) => {
    writeOff(off);
    set({ off });
  },
  last: null,
  recordSent: (sent) => set({ last: { sent, accepted: null } }),
  recordAccepted: (accepted) => set((s) => (s.last ? { last: { ...s.last, accepted } } : {})),
}));

/** The parts that apply on `pathname`, before the off switch and mutes. */
export function currentParts(s: Values, pathname: string): Values {
  const out: Values = {};
  if (s.project) out.project = s.project;
  if (s.board) out.board = s.board;
  if (s.workItem && s.workItem.pathname === pathname) out.workItem = s.workItem;
  // Filters describe a board: without one they mean nothing here.
  if (s.board && s.filters && s.filters.pathname === pathname && (s.filters.count > 0 || s.filters.ids.others)) out.filters = s.filters;
  return out;
}

/** Is this part muted by its × (for its current value)? */
export function isMuted(s: Pick<PageContextState, "muted"> & Values, key: Key): boolean {
  const v = identity(s, key);
  return v !== undefined && s.muted[key] === v;
}

export interface ContextBody {
  projectId?: string;
  boardId?: string;
  workItemId?: string;
  page?: PageKind;
  filters?: FilterIds;
}

/**
 * The `context` to send with a message, or undefined when off or empty. Read
 * from `usePageContextStore.getState()` at the moment of sending.
 */
export function contextForSend(s: PageContextState, pathname: string): ContextBody | undefined {
  if (s.off) return undefined;
  const parts = currentParts(s, pathname);
  const body: ContextBody = { page: pageKindFor(pathname) };
  if (parts.project && !isMuted(s, "project")) body.projectId = parts.project.id;
  if (parts.board && !isMuted(s, "board")) body.boardId = parts.board.id;
  if (parts.workItem && !isMuted(s, "workItem")) body.workItemId = parts.workItem.id;
  if (body.boardId && parts.filters && !isMuted(s, "filters")) body.filters = parts.filters.ids;
  return body;
}
