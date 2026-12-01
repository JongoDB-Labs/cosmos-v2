/**
 * Cosmo routines: the shapes, limits and rules shared by the server and the
 * Routines page. Pure and client-safe (zod only), like `query/schedule.ts`.
 *
 * A routine is a personal, report-only check Cosmo runs on a schedule:
 *   - DUPLICATES: open items created since the last run whose titles closely
 *     match another open item in the same project.
 *   - STALE: open items whose status hasn't changed in N days.
 * It calls no AI model and changes nothing; findings are item ids only.
 */
import { z } from "zod";
import { atMostDaily, checkSchedule } from "@/lib/query/schedule";

export const ROUTINE_CHECKS = ["DUPLICATES", "STALE"] as const;
export type RoutineCheck = (typeof ROUTINE_CHECKS)[number];

export const CHECK_LABELS: Record<RoutineCheck, string> = {
  DUPLICATES: "Possible duplicates",
  STALE: "Stale items",
};

export const ROUTINE_LIMITS = {
  /** Routines one person may own in an org. */
  perUser: 10,
  /** Routines in one org. */
  perOrg: 200,
  /** Projects one routine may name (none = all the owner's projects). */
  projects: 50,
  /** Duplicate pairs kept per run. */
  pairs: 50,
  /** New items compared per duplicate run; the rest wait for the next run. */
  newItems: 500,
  /** Stale ids kept per run (the stalest). */
  staleIds: 200,
  /** Runs kept per routine. */
  runsKept: 30,
  /** Run now: once per this many ms per routine. */
  manualEveryMs: 5 * 60_000,
  /** Failed runs in a row before the routine pauses itself. */
  failuresToPause: 3,
} as const;

export const staleParams = z.strictObject({
  days: z.number().int().min(1).max(365),
  onlyMine: z.boolean().default(false),
});
export const duplicateParams = z.strictObject({});
export type StaleParams = z.infer<typeof staleParams>;

/** A routine's params, validated for its check. Throws a ZodError. */
export function parseParams(check: RoutineCheck, raw: unknown): StaleParams | Record<string, never> {
  return check === "STALE" ? staleParams.parse(raw ?? {}) : duplicateParams.parse(raw ?? {});
}

/** Why this cron + zone can't be a routine's schedule, or null. */
export function scheduleProblem(cron: string, timezone: string, now = new Date()): string | null {
  const c = checkSchedule(cron, timezone, now);
  if ("error" in c) return c.error;
  if (!atMostDaily(cron)) return "A routine runs at most once a day: pick one time.";
  return null;
}

const Uuid = z.string().uuid();

export const routineInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  check: z.enum(ROUTINE_CHECKS),
  params: z.record(z.string(), z.unknown()).default({}),
  projectIds: z.array(Uuid).max(ROUTINE_LIMITS.projects).default([]),
  cron: z.string().trim().min(9).max(100),
  timezone: z.string().min(1).max(64),
  notifyWhenUnchanged: z.boolean().default(false),
});
export type RoutineInput = z.infer<typeof routineInput>;

export const routinePatch = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  projectIds: z.array(Uuid).max(ROUTINE_LIMITS.projects).optional(),
  cron: z.string().trim().min(9).max(100).optional(),
  timezone: z.string().min(1).max(64).optional(),
  notifyWhenUnchanged: z.boolean().optional(),
  paused: z.boolean().optional(),
});
export type RoutinePatch = z.infer<typeof routinePatch>;

/** One finding as stored on a run: ids and a score, never a title. */
export type Finding = { kind: "duplicate"; a: string; b: string; score: number } | { kind: "stale"; id: string };

/** A pair's key, order-free: the smaller id first. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export function findingKey(f: Finding): string {
  return f.kind === "duplicate" ? `d:${pairKey(f.a, f.b)}` : `s:${f.id}`;
}

/** Stored findings, read defensively (a run row is JSON). */
export function readFindings(raw: unknown): Finding[] {
  if (!Array.isArray(raw)) return [];
  const out: Finding[] = [];
  for (const f of raw) {
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    if (r.kind === "duplicate" && typeof r.a === "string" && typeof r.b === "string") {
      out.push({ kind: "duplicate", a: r.a, b: r.b, score: typeof r.score === "number" ? r.score : 0 });
    } else if (r.kind === "stale" && typeof r.id === "string") {
      out.push({ kind: "stale", id: r.id });
    }
  }
  return out;
}

/** How many findings are not in the previous good run's list. */
export function countNew(current: Finding[], previous: Finding[] | null): number {
  if (!previous) return current.length;
  const before = new Set(previous.map(findingKey));
  return current.filter((f) => !before.has(findingKey(f))).length;
}

/**
 * The bell notification's text. Counts only: the same text goes out as a web
 * push through the browser's push service, so no title, project or routine
 * name is in it.
 */
export function notificationText(agentName: string, check: RoutineCheck, total: number, fresh: number): { title: string; message: string } {
  const what = check === "DUPLICATES" ? (total === 1 ? "possible duplicate" : "possible duplicates") : total === 1 ? "stale item" : "stale items";
  const title = `${agentName} found ${total} ${what}`;
  const message = fresh > 0 ? `${fresh} new since the last run. Open Routines to see them.` : "Nothing new since the last run. Open Routines to see them.";
  return { title, message };
}

/** The org switch: on unless an admin turned it off. */
export function routinesEnabled(settings: unknown): boolean {
  const s = (settings ?? {}) as { routines?: { enabled?: unknown } };
  return s.routines?.enabled !== false;
}
