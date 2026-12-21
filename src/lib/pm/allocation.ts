/**
 * Cross-project allocation (USMCPO-59): pure helpers, safe on the server and in
 * the browser. A person's "total" is the sum of their allocation % across every
 * non-archived project in the org; above 100% they are over-allocated. That is
 * a warning only: nothing is ever blocked on it.
 */

/** One project in a person's split. Only projects the viewer may name appear. */
export interface AllocationProject {
  projectId: string;
  name: string;
  key: string;
  percent: number | null;
  isThisProject: boolean;
}

/** One team of THIS project the person is on. */
export interface AllocationTeam {
  teamId: string;
  name: string;
  percent: number | null;
}

/** A person's allocation as the staffing screen sees it. */
export interface AllocationTotal {
  orgMemberId: string;
  /** This project's membership row, when the person is on this project. */
  projectMemberId: string | null;
  /** Sum of every set %, named projects and "Other" alike. */
  total: number;
  /** Whether any % counts toward the total ("not set" when false). */
  anySet: boolean;
  projects: AllocationProject[];
  /** Sum of the %s of projects the viewer may not name. */
  other: number;
  teams: AllocationTeam[];
  /** Sum of the set team %s. */
  teamSum: number;
}

/** The Add row's preview: one number and whether anything was set. */
export interface AllocationTotalOnly {
  total: number;
  anySet: boolean;
}

export type AllocationStatus = "ok" | "over";

/** Over 100% is over-allocated. Exactly 100% is fine. */
export function allocationStatus(total: number): AllocationStatus {
  return total > 100 ? "over" : "ok";
}

/**
 * The total a person would reach if THIS project's % became `next`: this
 * project's current % is replaced, not added to. `null` means the box is empty
 * (counts as 0).
 */
export function projectedTotal(
  t: Pick<AllocationTotal, "total">,
  currentThisProjectPercent: number | null | undefined,
  next: number | null | undefined,
): number {
  return t.total - (currentThisProjectPercent ?? 0) + (next ?? 0);
}

/** "130%" or "not set". */
export function formatTotal(total: number, anySet: boolean): string {
  return anySet ? `${total}%` : "not set";
}

/** A whole number from 0 to 100, as the APIs accept. */
export function isValidPercent(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 100;
}
