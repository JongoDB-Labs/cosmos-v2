import { CANCELLED_COLUMN } from "@/lib/boards/default-columns";
import { isDoneStatus } from "@/lib/work-items/done-state";

/**
 * Portfolio cards (USMCPO-60): which bucket an item's status puts it in.
 *
 * One function, so every item lands in exactly one bucket. Done comes first,
 * by the sprint figures' own rule (`isDoneStatus`: the status's category, or
 * for a TODO or unknown status the key's spelling). Then cancelled, then in
 * progress; anything else is open and not started.
 *
 * `completedAt` is never read. The status alone decides done, on the card and
 * on its sprint line alike, because a reopened item keeps its old
 * `completedAt` (see src/lib/dashboard/delivery-metrics.ts).
 */
export type StatusBucket = "done" | "cancelled" | "in_progress" | "open_todo";

/** One status of one project. Archived statuses belong here too: live items can sit in them. */
export interface PortfolioStatus {
  key: string;
  category: string;
}

export function classifyStatus(columnKey: string, statuses: readonly PortfolioStatus[]): StatusBucket {
  if (isDoneStatus(columnKey, statuses)) return "done";
  const status = statuses.find((s) => s.key === columnKey);
  if (status) {
    if (status.category === "CANCELLED") return "cancelled";
    if (status.category === "IN_PROGRESS") return "in_progress";
    return "open_todo";
  }
  // A status missing from the list: only the seeded cancelled key is known.
  if (columnKey.toLowerCase() === CANCELLED_COLUMN.key) return "cancelled";
  return "open_todo";
}

/** Open = not done and not cancelled. */
export function isOpenBucket(b: StatusBucket): boolean {
  return b === "in_progress" || b === "open_todo";
}

/** A project's item counts on its card. */
export interface PortfolioCounts {
  open: number;
  inProgress: number;
  done: number;
  cancelled: number;
  overdue: number;
}

export function emptyCounts(): PortfolioCounts {
  return { open: 0, inProgress: 0, done: 0, cancelled: 0, overdue: 0 };
}
