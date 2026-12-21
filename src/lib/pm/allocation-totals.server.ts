import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { getVisibleProjectIds } from "@/lib/rbac/project-access";
import { canReadInProject } from "@/lib/rbac/require-project-read";
import type { AllocationProject, AllocationTeam, AllocationTotal, AllocationTotalOnly } from "./allocation";

/**
 * Each person's allocation % across the org's projects (USMCPO-59), as seen
 * from `projectId`, the project whose staffing screen or Members page asks.
 *
 * Counted: every non-archived project of the org, for people still in the org.
 * An empty % counts as 0 and, if nothing is set, reads "not set".
 *
 * Named: THIS project (the route already checked the caller reads it), and any
 * other project the caller can see AND passes the policy-aware PROJECT_READ and
 * ANALYTICS_READ checks on, the same checks its own detail API and staffing
 * screen make. Everything else is summed into one "Other" number, which counts
 * toward `anySet` only when above 0, so a hidden project with an empty or 0% row
 * reveals nothing.
 *
 * Teams: only teams of THIS project, read through this project's membership
 * row, so a hand-made team row that crosses projects can neither leak a team
 * name nor inflate the split.
 *
 * The two reads run in one REPEATABLE READ snapshot: a person removed from the
 * org between them is either in both or in neither, never an empty "not set"
 * result for someone who is gone.
 */
export async function loadAllocationTotals(
  ctx: AuthContext,
  projectId: string,
  orgMemberIds: string[],
  opts: { totalOnly?: boolean } = {},
): Promise<Map<string, AllocationTotal>> {
  const out = new Map<string, AllocationTotal>();
  const ids = [...new Set(orgMemberIds)];
  if (ids.length === 0) return out;

  const [valid, memberships] = await prisma.$transaction(
    [
      prisma.orgMember.findMany({
        where: { id: { in: ids }, orgId: ctx.orgId, removedAt: null },
        select: { id: true },
      }),
      prisma.projectMember.findMany({
        where: {
          orgMemberId: { in: ids },
          orgMember: { orgId: ctx.orgId, removedAt: null },
          project: { orgId: ctx.orgId, archived: false },
        },
        select: {
          id: true,
          orgMemberId: true,
          projectId: true,
          allocationPercent: true,
          project: { select: { name: true, key: true } },
          teamMembers: {
            where: { team: { projectId } },
            select: { allocationPercent: true, team: { select: { id: true, name: true } } },
          },
        },
      }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );

  for (const m of valid) {
    out.set(m.id, {
      orgMemberId: m.id,
      projectMemberId: null,
      total: 0,
      anySet: false,
      projects: [],
      other: 0,
      teams: [],
      teamSum: 0,
    });
  }

  // Which other projects may be named. Total-only callers name nothing, so they
  // skip the per-project checks entirely.
  const nameable = new Set<string>([projectId]);
  if (!opts.totalOnly) {
    const others = [...new Set(memberships.map((m) => m.projectId))].filter((id) => id !== projectId);
    const visible = await getVisibleProjectIds(ctx, others);
    for (const id of others) {
      if (!visible.has(id)) continue;
      if (!(await canReadInProject(ctx, id, "PROJECT_READ"))) continue;
      if (!(await canReadInProject(ctx, id, "ANALYTICS_READ"))) continue;
      nameable.add(id);
    }
  }

  for (const m of memberships) {
    const t = out.get(m.orgMemberId);
    if (!t) continue; // not a current member of this org
    const pct = m.allocationPercent;
    const isThis = m.projectId === projectId;
    if (isThis) t.projectMemberId = m.id;
    t.total += pct ?? 0;

    if (opts.totalOnly) {
      // No project is named here, so every other project follows the hidden
      // rule: only a number above 0 marks the total as set.
      if (pct != null && (isThis || pct > 0)) t.anySet = true;
      continue;
    }

    if (isThis || nameable.has(m.projectId)) {
      if (pct != null) t.anySet = true;
      const row: AllocationProject = {
        projectId: m.projectId,
        name: m.project.name,
        key: m.project.key,
        percent: pct,
        isThisProject: isThis,
      };
      t.projects.push(row);
    } else {
      // Hidden: only a number above 0 shows, and only as part of "Other".
      t.other += pct ?? 0;
      if (pct != null && pct > 0) t.anySet = true;
    }

    if (isThis) {
      const teams: AllocationTeam[] = m.teamMembers.map((tm) => ({
        teamId: tm.team.id,
        name: tm.team.name,
        percent: tm.allocationPercent,
      }));
      teams.sort((a, b) => a.name.localeCompare(b.name));
      t.teams = teams;
      t.teamSum = teams.reduce((s, x) => s + (x.percent ?? 0), 0);
    }
  }

  for (const t of out.values()) {
    // This project first, then the others by name.
    t.projects.sort((a, b) => (a.isThisProject === b.isThisProject ? a.name.localeCompare(b.name) : a.isThisProject ? -1 : 1));
  }
  return out;
}

/** The Add row's preview: one total, nothing else. */
export function toTotalOnly(t: AllocationTotal): AllocationTotalOnly {
  return { total: t.total, anySet: t.anySet };
}
