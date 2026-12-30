/**
 * The saving half of the ⌘K capture form: which status an item starts in, the
 * create itself, its undo, and the project remembered per org. No React here,
 * so the form is left with fields and keys.
 */
import { FetchError, jsonFetch } from "@/lib/query/json-fetcher";
import { parseDurationSeconds } from "@/lib/import/work-item-fields";
import { localDateString } from "@/lib/time/local-date";
import type { StatusColumn } from "@/lib/boards/project-statuses";
import type { Board, WorkItem } from "@/types/models";

/** A to-do is a plan; "done" logs work that has already happened. */
export type QuickIntent = "todo" | "done";

/** Marks finished work nobody planned, so the next PI planning can count it. */
export const UNPLANNED_LABEL = "unplanned";

/** Recorded on every log, so a project with the closing rule shows why there is no file. */
export const LOGGED_AFTER_THE_FACT = "Logged after the fact";

/** A refusal of our own, worded for the person: shown as it is. */
export class QuickLogError extends Error {}

// Lower-case hours and minutes, at the very end, after a space. Days and weeks
// would be more than today holds, and "in 3D" or "at 5M" isn't time.
const TRAILING_TIME = /^(.*?\S)\s+(\d+(?:\.\d+)?h(?:\s*\d+(?:\.\d+)?m)?|\d+(?:\.\d+)?m)$/;

/** "Fixed the login page 45m" -> the title without the time, and 0.75 hours. */
export function splitTime(text: string): { title: string; hours: number } | null {
  const match = TRAILING_TIME.exec(text.trim());
  if (!match) return null;
  const hours = Math.round((parseDurationSeconds(match[2]) ?? 0) / 36) / 100;
  return hours > 0 && hours <= 24 ? { title: match[1], hours } : null;
}

/** The project's first finished status, by category: teams name it what they like. */
export function doneStatusKey(statuses: readonly StatusColumn[]): string | null {
  return statuses.find((s) => s.category === "DONE")?.key ?? null;
}

/**
 * Where a to-do lands: the first column of the first board that has one, as
 * someone opening the project would see it. Some boards own no columns, and a
 * ceremony board's columns are prompts rather than statuses, so a column only
 * counts when it names an open status of the project.
 */
export function todoStatusKey(boards: readonly Board[], statuses: readonly StatusColumn[]): string {
  const open = statuses.filter((s) => s.category !== "DONE" && s.category !== "CANCELLED");
  const openKeys = new Set(open.map((s) => s.key));
  for (const board of boards) {
    const columns = [...(board.columns ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const first = columns.find((c) => openKeys.has(c.key));
    if (first) return first.key;
  }
  return open[0]?.key ?? "backlog";
}

export interface QuickItem {
  orgId: string;
  project: { id: string; key: string };
  intent: QuickIntent;
  title: string;
  /** When the key was pressed: the completion time of a log. */
  at: Date;
  /** Null leaves the type to the server, which picks the project's own Task. */
  workItemTypeId: string | null;
  assigneeId: string | null;
  /** The assignee is our default, not a choice: unassigned is better than unsaved. */
  assigneeIsDefault: boolean;
  dueDate: string;
}

export async function saveQuickItem(q: QuickItem): Promise<WorkItem> {
  const base = `/api/v1/orgs/${q.orgId}/projects/${q.project.id}`;
  const [statuses, boards] = await Promise.all([
    jsonFetch<StatusColumn[]>(`${base}/statuses`),
    q.intent === "todo" ? jsonFetch<Board[]>(`${base}/boards`) : [],
  ]);
  const columnKey = q.intent === "done" ? doneStatusKey(statuses) : todoStatusKey(boards, statuses);
  if (columnKey === null) {
    throw new QuickLogError(
      `${q.project.key} has no done status, so this can't be logged there. Pick another project, or press Enter to make it a to-do.`,
    );
  }

  const create = (assigneeId: string | null) =>
    jsonFetch<WorkItem>(`${base}/work-items`, {
      method: "POST",
      body: JSON.stringify({
        title: q.title,
        ...(q.workItemTypeId ? { workItemTypeId: q.workItemTypeId } : { type: "TASK" }),
        columnKey,
        assigneeId,
        dueDate: q.dueDate ? new Date(q.dueDate).toISOString() : null,
        // No actualStart: nobody said when it began.
        ...(q.intent === "done" && {
          completedAt: q.at.toISOString(),
          tags: [UNPLANNED_LABEL],
          closeEvidenceNote: LOGGED_AFTER_THE_FACT,
        }),
      }),
    });
  try {
    return await create(q.assigneeId);
  } catch (err) {
    // A create rule may refuse the assignee (403) where an unassigned item is allowed.
    if (!(q.assigneeIsDefault && q.assigneeId && err instanceof FetchError && err.status === 403)) throw err;
    return create(null);
  }
}

/** Time for the day the work was logged, on the item. Returns the entry's id. */
export async function saveQuickTime(
  orgId: string,
  item: Pick<WorkItem, "id" | "projectId" | "title">,
  hours: number,
  at: Date,
): Promise<string> {
  const entry = await jsonFetch<{ id: string }>(`/api/v1/orgs/${orgId}/time-entries`, {
    method: "POST",
    body: JSON.stringify({
      date: localDateString(at),
      hours,
      projectId: item.projectId,
      workItemId: item.id,
      description: item.title,
      billableType: "BILLABLE",
    }),
  });
  return entry.id;
}

/**
 * Deletes exactly the item that was just created, and voids its time entry.
 * Time first: if that is refused, both are still there and nothing is half done.
 */
export async function undoQuickItem(
  orgId: string,
  item: Pick<WorkItem, "id" | "projectId">,
  timeEntryId: string | null,
): Promise<void> {
  if (timeEntryId) {
    await jsonFetch(`/api/v1/orgs/${orgId}/time-entries/${timeEntryId}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: "Undone right after it was logged" }),
    });
  }
  try {
    await jsonFetch(`/api/v1/orgs/${orgId}/projects/${item.projectId}/work-items/${item.id}`, { method: "DELETE" });
  } catch (err) {
    if (timeEntryId) throw new QuickLogError("The time was removed, but the item couldn't be deleted.");
    throw err;
  }
}

const lastProjectKey = (orgId: string) => `cosmos:quick-log:last-project:${orgId}`;

export function readLastProject(orgId: string): string | null {
  try {
    return window.localStorage.getItem(lastProjectKey(orgId));
  } catch {
    return null; // Storage can be unavailable (private mode): nothing is remembered.
  }
}

export function rememberProject(orgId: string, projectId: string): void {
  try {
    window.localStorage.setItem(lastProjectKey(orgId), projectId);
  } catch {
    /* as above */
  }
}

/** The key people hold with Enter, as their keyboard prints it. */
export function modEnter(): string {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl+↵";
}
