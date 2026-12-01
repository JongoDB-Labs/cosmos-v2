/**
 * The duplicate check's scoring: pure, so it is tested without a database.
 *
 * Each new item is compared only with open items in its OWN project. Titles are
 * tokenized once (the same rules as `dedup.ts`), and only items that share a
 * word are scored, through a word -> items index, so it never compares every
 * pair. A pair is flagged when the overlap (shared words over the smaller
 * title's words) is at least `threshold` AND they share at least `minShared`
 * words, which keeps very short titles from matching on one word.
 *
 * Never flagged: an item with itself, its parent, its children, its siblings,
 * or a pair the owner marked "not a duplicate".
 */
import { titleTokens } from "@/lib/dedup/dedup";
import { pairKey } from "./types";

export interface DupItem {
  id: string;
  projectId: string;
  title: string;
  createdAt: Date;
  parentId: string | null;
}

export interface DupPair {
  a: string;
  b: string;
  score: number;
}

export interface DupOptions {
  threshold?: number;
  minShared?: number;
  maxPairs?: number;
  /** Pair keys (types.ts `pairKey`) the owner dismissed. */
  dismissed?: ReadonlySet<string>;
  /** Stop (and say so) once this clock passes `deadline`. */
  deadline?: number;
  clock?: () => number;
}

export interface DupResult {
  pairs: DupPair[];
  /**
   * How many of `newItems`, in order, were fully compared. Every pair those
   * items found is in `pairs` (bar one item that alone has more than
   * `maxPairs`); the cap stops the work before an item whose pairs won't fit.
   */
  checked: number;
  /** A cap or the deadline cut the work short. */
  truncated: boolean;
}

export const DUP_THRESHOLD = 0.6;
export const DUP_MIN_SHARED = 2;

/** Parent, child or sibling: related by design, never duplicates. */
export function sameFamily(x: Pick<DupItem, "id" | "parentId">, y: Pick<DupItem, "id" | "parentId">): boolean {
  return x.parentId === y.id || y.parentId === x.id || (x.parentId !== null && x.parentId === y.parentId);
}

/** (createdAt, id) order: the duplicate check's cursor order. */
export function byCreated(x: Pick<DupItem, "id" | "createdAt">, y: Pick<DupItem, "id" | "createdAt">): number {
  const d = x.createdAt.getTime() - y.createdAt.getTime();
  return d !== 0 ? d : x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
}

export function findDuplicatePairs(newItems: readonly DupItem[], candidates: readonly DupItem[], opts: DupOptions = {}): DupResult {
  const threshold = opts.threshold ?? DUP_THRESHOLD;
  const minShared = opts.minShared ?? DUP_MIN_SHARED;
  const maxPairs = opts.maxPairs ?? 50;
  const clock = opts.clock ?? Date.now;

  // Every item once, new items included (two new items can duplicate each other).
  const all = new Map<string, DupItem>();
  for (const c of candidates) all.set(c.id, c);
  for (const n of newItems) all.set(n.id, n);

  const words = new Map<string, Set<string>>();
  // project -> word -> item ids
  const index = new Map<string, Map<string, string[]>>();
  for (const item of all.values()) {
    const w = titleTokens(item.title);
    words.set(item.id, w);
    let byWord = index.get(item.projectId);
    if (!byWord) index.set(item.projectId, (byWord = new Map()));
    for (const t of w) {
      const list = byWord.get(t);
      if (list) list.push(item.id);
      else byWord.set(t, [item.id]);
    }
  }

  const found = new Map<string, DupPair>();
  let checked = 0;
  let truncated = false;
  for (const item of newItems) {
    // An in-memory loop can't be stopped by an abort signal: it watches the clock itself.
    if (opts.deadline !== undefined && clock() > opts.deadline) {
      truncated = true;
      break;
    }
    const mine = words.get(item.id)!;
    const byWord = index.get(item.projectId);
    const own: DupPair[] = [];
    if (mine.size > 0 && byWord) {
      const shared = new Map<string, number>();
      for (const t of mine) for (const other of byWord.get(t) ?? []) if (other !== item.id) shared.set(other, (shared.get(other) ?? 0) + 1);
      for (const [otherId, n] of shared) {
        if (n < minShared) continue;
        const other = all.get(otherId)!;
        const score = n / Math.min(mine.size, words.get(otherId)!.size);
        if (score < threshold) continue;
        if (sameFamily(item, other)) continue;
        const key = pairKey(item.id, otherId);
        if (opts.dismissed?.has(key) || found.has(key)) continue;
        own.push({ a: item.id, b: otherId, score: Math.round(score * 100) / 100 });
      }
    }
    // Full: this item and the rest are not counted as checked, so the caller's
    // cursor stops before them and the next run finds their pairs. Only an item
    // that alone has more pairs than the cap is cut, keeping its best ones:
    // waiting would not help, it would be cut again every run.
    if (found.size > 0 && found.size + own.length > maxPairs) {
      truncated = true;
      break;
    }
    for (const p of own) found.set(pairKey(p.a, p.b), p);
    checked++;
  }

  const pairs = [...found.values()].sort((x, y) => y.score - x.score || (pairKey(x.a, x.b) < pairKey(y.a, y.b) ? -1 : 1));
  if (pairs.length > maxPairs) truncated = true;
  return { pairs: pairs.slice(0, maxPairs), checked, truncated };
}
