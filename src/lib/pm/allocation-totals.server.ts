import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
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
  const ids = [...new Set(orgMemberIds)];
  if (ids.length === 0) return new Map();

  const { valid, membershipRows } = await readAllocations(ctx, ids, [projectId]);

  // Which other projects may be named. Total-only callers name nothing, so they
  // skip the access checks entirely. THIS project is always named: the route
  // already checked the caller reads it.
  const nameable = new Set<string>([projectId]);
  if (!opts.totalOnly) {
    const others = [...new Set(membershipRows.map((m) => m.projectId))].filter((id) => id !== projectId);
    for (const id of await nameableProjectIds(ctx, others)) nameable.add(id);
  }

  return sumAllocations(valid, membershipRows, nameable, { thisProjectId: projectId, totalOnly: opts.totalOnly });
}

/** One membership row as `readAllocations` returns it. */
export type AllocationMembershipRow = Awaited<ReturnType<typeof readAllocations>>["membershipRows"][number];

/**
 * The two allocation reads, in one REPEATABLE READ snapshot: the people still
 * in the org, and their memberships in the org's non-archived projects. Team
 * rows are read only for teams of `teamProjectIds`.
 */
export async function readAllocations(ctx: AuthContext, orgMemberIds: string[], teamProjectIds: string[]) {
  const ids = [...new Set(orgMemberIds)];
  const [valid, membershipRows] = await prisma.$transaction(
    [
      prisma.orgMember.findMany({
        where: { id: { in: ids }, orgId: ctx.orgId, removedAt: null },
        select: { id: true, userId: true, user: { select: { displayName: true } } },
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
            // orgId too: a hand-made team with another org's id on this org's
            // project must not lend its name or % to this org's people.
            where: { team: { orgId: ctx.orgId, projectId: { in: teamProjectIds } } },
            select: {
              allocationPercent: true,
              team: { select: { id: true, name: true, projectId: true } },
            },
          },
        },
      }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  return { valid, membershipRows };
}

/**
 * Of `projectIds`, the ones this caller may see by name: passing the
 * policy-aware PROJECT_READ and ANALYTICS_READ checks, the same checks the
 * project's own detail API and staffing screen make.
 *
 * Asked once for the whole org per action (USMCPO-89), not once per project:
 * `getReadableProjectIds` applies the key's project limit, the action's bit,
 * owner break-glass, team scoping and deny rules (with `in_project`) in one
 * pass: the same checks `canReadInProject` makes for one project. (It checks
 * the bit before the owner shortcut; an owner session holds every bit, so the
 * order changes nothing.) PROJECT_READ
 * through it also covers what `getVisibleProjectIds` checks, so that is not
 * asked separately.
 */
export async function nameableProjectIds(ctx: AuthContext, projectIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(projectIds)];
  if (ids.length === 0) return new Set();
  const [projectRead, analyticsRead] = await Promise.all([
    getReadableProjectIds(ctx, "PROJECT_READ"),
    getReadableProjectIds(ctx, "ANALYTICS_READ"),
  ]);
  const readable = new Set(projectRead);
  const analytics = new Set(analyticsRead);
  return new Set(ids.filter((id) => readable.has(id) && analytics.has(id)));
}

/**
 * Sum the rows into one total per person. Pure. Projects in `nameable` are
 * listed by name; the rest go into "Other", which counts toward `anySet` only
 * above 0, so a hidden project with an empty or 0% row reveals nothing.
 *
 * `thisProjectId`: the project the staffing screen asks from. It is always
 * named, its membership row id is kept, and its teams are listed.
 */
export function sumAllocations(
  valid: { id: string }[],
  membershipRows: AllocationMembershipRow[],
  nameable: ReadonlySet<string>,
  opts: { thisProjectId?: string | null; totalOnly?: boolean } = {},
): Map<string, AllocationTotal> {
  const out = new Map<string, AllocationTotal>();
  const projectId = opts.thisProjectId ?? null;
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

  for (const m of membershipRows) {
    const t = out.get(m.orgMemberId);
    if (!t) continue; // not a current member of this org
    const pct = m.allocationPercent;
    const isThis = projectId !== null && m.projectId === projectId;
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
      // Only this project's own teams, so a hand-made team row that crosses
      // projects can neither leak a team name nor inflate the split.
      const teams: AllocationTeam[] = m.teamMembers
        .filter((tm) => tm.team.projectId === m.projectId)
        .map((tm) => ({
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
