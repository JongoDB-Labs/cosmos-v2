/**
 * A small world for the work-item batch DB specs: its own org, people,
 * project, statuses, team, a PI with a sprint, and three org types (Epic,
 * Feature under Epic, Story under Feature). Built-ins are not used, since a
 * CI database may seed only some of them. `cleanup` removes everything.
 */
import { prisma } from "@/lib/db/client";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";

export interface BatchWorld {
  orgId: string;
  projectId: string;
  owner: string;
  people: string[];
  teamId: string;
  piId: string;
  sprintId: string;
  types: { epic: string; feature: string; story: string };
  /** Sprint dates, YYYY-MM-DD. */
  sprintStart: string;
  sprintEnd: string;
  cleanup: () => Promise<void>;
}

export async function makeBatchWorld(opts: { people?: number; tag?: string } = {}): Promise<BatchWorld> {
  const stamp = `${opts.tag ?? "b"}${Math.random().toString(36).slice(2, 8)}`;
  const users: string[] = [];
  const mkUser = async (n: string) => {
    const u = await prisma.user.create({ data: { email: `${n}-${stamp}@batch.test`, displayName: `${n} ${stamp}` } });
    users.push(u.id);
    return u.id;
  };
  const owner = await mkUser("owner");
  const people: string[] = [];
  for (let i = 0; i < (opts.people ?? 3); i++) people.push(await mkUser(`p${i}`));

  const orgId = (await prisma.organization.create({ data: { name: `batch ${stamp}`, slug: `batch-${stamp}` } })).id;
  const ownerMember = await prisma.orgMember.create({ data: { orgId, userId: owner, role: "OWNER", permissions: "0" } });
  const members = [];
  for (const userId of people) members.push(await prisma.orgMember.create({ data: { orgId, userId, role: "MEMBER", permissions: "0" } }));

  const projectId = (
    await prisma.project.create({ data: { orgId, name: `Plan ${stamp}`, key: `B${stamp.slice(-4).toUpperCase()}` } })
  ).id;
  await ensureFixtureStatuses(projectId);
  const pms = [];
  for (const m of [ownerMember, ...members]) pms.push(await prisma.projectMember.create({ data: { projectId, orgMemberId: m.id } }));
  const teamId = (await prisma.team.create({ data: { orgId, projectId, name: "Core" } })).id;
  for (const pm of pms) await prisma.teamMember.create({ data: { teamId, projectMemberId: pm.id } });

  const sprintStart = "2027-01-04";
  const sprintEnd = "2027-03-26";
  const piId = (
    await prisma.interval.create({
      data: {
        orgId, projectId, intervalKind: "PROGRAM_INCREMENT", number: 1, name: "PI 1",
        startDate: new Date(`${sprintStart}T00:00:00Z`), endDate: new Date(`${sprintEnd}T00:00:00Z`),
      },
    })
  ).id;
  const sprintId = (
    await prisma.interval.create({
      data: {
        orgId, projectId, intervalKind: "SPRINT", number: 2, name: "Sprint 1", parentId: piId,
        startDate: new Date(`${sprintStart}T00:00:00Z`), endDate: new Date(`${sprintEnd}T00:00:00Z`),
      },
    })
  ).id;

  const type = async (key: string, name: string, parent: string | null) =>
    (await prisma.workItemType.create({ data: { orgId, key, name, defaultParentTypeKey: parent } })).id;
  const types = {
    epic: await type("epic", "Epic", null),
    feature: await type("feature", "Feature", "epic"),
    story: await type("story", "Story", "feature"),
  };

  return {
    orgId, projectId, owner, people, teamId, piId, sprintId, types, sprintStart, sprintEnd,
    cleanup: async () => {
      await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
      await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    },
  };
}
