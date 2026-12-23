// @vitest-environment node
//
// USMCPO-89: which projects Portfolio and staffing may name is now asked once
// per action for the whole org (`getReadableProjectIds`), not once per project.
//
// 1. Parity: the batch gives the same answer as the old per-project rule
//    (visible AND canReadInProject for PROJECT_READ and ANALYTICS_READ, then
//    SPRINT_READ for sprint facts), kept here as an independent reference, for
//    every project and every kind of caller. Each gate has its own case.
// 2. Query count: the number of access-check reads does not grow with the
//    number of projects.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import type { AbacRule } from "@/lib/abac/engine";
import { RolePermissions, type PermissionKey } from "@/lib/rbac/permissions";
import { getVisibleProjectIds } from "@/lib/rbac/project-access";
import { canReadInProject } from "@/lib/rbac/require-project-read";
import { scopeMask } from "@/lib/auth/api-key-scopes";
import { loadAllocationTotals, nameableProjectIds } from "./allocation-totals.server";
import { loadPortfolioPeople, loadProjectCards, portfolioScope } from "./portfolio.server";

const stamp = Math.random().toString(36).slice(2, 8);
const K = stamp.slice(0, 4).toUpperCase().replace(/[^A-Z]/g, "X");
const NOW = new Date("2026-03-05T12:00:00.000Z");

const users: string[] = [];
const orgs: string[] = [];

const denyOn = (action: PermissionKey, projectId: string): AbacRule => ({
  effect: "deny", actions: [action], conditions: [{ attr: "projectId", op: "eq", value: projectId }],
});
const denyInProject = (action: PermissionKey): AbacRule => ({
  effect: "deny", actions: [action], conditions: [{ rel: "in_project" }],
});

async function newOrg(name: string) {
  const id = (await prisma.organization.create({ data: { name: `${name} ${stamp}`, slug: `${name}-${stamp}` } })).id;
  orgs.push(id);
  return id;
}
async function newUser(name: string) {
  const id = (await prisma.user.create({ data: { email: `${name}-${stamp}@nameable.test`, displayName: `${name} ${stamp}` } })).id;
  users.push(id);
  return id;
}

afterAll(async () => {
  vi.restoreAllMocks();
  await prisma.organization.deleteMany({ where: { id: { in: orgs } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
});

// ─── 1. Parity ─────────────────────────────────────────────────────────────

let orgId = "";
const proj: Record<string, string> = {};
const u: Record<string, string> = {};

beforeAll(async () => {
  orgId = await newOrg("nb");
  for (const [n, role] of [["owner", "OWNER"], ["admin", "ADMIN"], ["member", "MEMBER"], ["guest", "GUEST"]] as const) {
    u[n] = await newUser(n);
    const om = (await prisma.orgMember.create({ data: { orgId, userId: u[n], role, permissions: "0" } })).id;
    u[`${n}Om`] = om;
  }
  const project = async (k: string, extra: Record<string, unknown> = {}) => {
    proj[k] = (await prisma.project.create({ data: { orgId, name: `NB ${k} ${stamp}`, key: `${k}${K}`, ...extra } })).id;
  };
  await project("PR"); // PROJECT_READ denied for the member
  await project("AN"); // ANALYTICS_READ denied for the member
  await project("SP"); // SPRINT_READ denied for the member: nameable, no sprint facts
  await project("OK"); // nothing denied: the control
  await project("TON", { teamScopedAccess: true }); // team-scoped, member is on it
  await project("TOND", { teamScopedAccess: true }); // team-scoped, member is on it, ANALYTICS_READ denied
  await project("TOFF", { teamScopedAccess: true }); // team-scoped, nobody but the owner is on it
  await project("IP"); // the member is on it: an in_project rule drops it
  await project("IQ"); // the member is not on it: an in_project rule keeps it
  for (const p of ["TON", "TOND", "IP"]) {
    await prisma.projectMember.create({ data: { projectId: proj[p], orgMemberId: u.memberOm } });
  }
});

const memberRules = (): AbacRule[] => [
  denyOn("PROJECT_READ", proj.PR),
  denyOn("ANALYTICS_READ", proj.AN),
  denyOn("SPRINT_READ", proj.SP),
  denyOn("ANALYTICS_READ", proj.TOND),
  // Names a project of no one's: must change nothing.
  denyOn("PROJECT_READ", "00000000-0000-4000-8000-000000000000"),
];

const contexts = (): Record<string, AuthContext> => ({
  ownerInPerson: {
    userId: u.owner, orgId, orgRole: "OWNER",
    permissions: RolePermissions.OWNER, basePermissions: RolePermissions.OWNER, abacRules: [],
  },
  member: {
    userId: u.member, orgId, orgRole: "MEMBER",
    permissions: RolePermissions.MEMBER, basePermissions: RolePermissions.MEMBER, abacRules: memberRules(),
  },
  memberInProject: {
    userId: u.member, orgId, orgRole: "MEMBER",
    permissions: RolePermissions.MEMBER, basePermissions: RolePermissions.MEMBER,
    abacRules: [denyInProject("ANALYTICS_READ")],
  },
  admin: {
    userId: u.admin, orgId, orgRole: "ADMIN",
    permissions: RolePermissions.ADMIN, basePermissions: RolePermissions.ADMIN, abacRules: [],
  },
  guest: {
    userId: u.guest, orgId, orgRole: "GUEST",
    permissions: RolePermissions.GUEST, basePermissions: RolePermissions.GUEST, abacRules: [],
  },
  // A real key's bits: the owner's, cut to its scopes' mask. No scope grants
  // ANALYTICS_READ, so such a key can never name a project here.
  realOwnerKey: {
    userId: u.owner, orgId, orgRole: "OWNER", isApiKey: true,
    permissions: RolePermissions.OWNER & scopeMask(["read", "items:write", "planning:write"]),
    basePermissions: RolePermissions.OWNER & scopeMask(["read", "items:write", "planning:write"]),
    abacRules: [],
  },
  // HAND-BUILT key contexts: no real scope grants these bits today. They test
  // the key gates on their own, so a future scope that does can't skip them.
  handKeyScopedToOK: {
    userId: u.owner, orgId, orgRole: "OWNER", isApiKey: true, projectScope: [proj.OK],
    permissions: RolePermissions.OWNER, basePermissions: RolePermissions.OWNER, abacRules: [],
  },
  handKeyInProjectDeny: {
    userId: u.owner, orgId, orgRole: "OWNER", isApiKey: true, projectScope: [proj.TOFF, proj.OK],
    permissions: RolePermissions.OWNER, basePermissions: RolePermissions.OWNER,
    abacRules: [denyInProject("ANALYTICS_READ")],
  },
});

/** The rule before USMCPO-89, one project at a time. */
async function referenceNameable(ctx: AuthContext, ids: string[]): Promise<Set<string>> {
  const visible = await getVisibleProjectIds(ctx, ids);
  const out = new Set<string>();
  for (const id of ids) {
    if (visible.has(id) && (await canReadInProject(ctx, id, "PROJECT_READ")) && (await canReadInProject(ctx, id, "ANALYTICS_READ")))
      out.add(id);
  }
  return out;
}
async function referenceSprint(ctx: AuthContext, nameable: Set<string>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of nameable) if (await canReadInProject(ctx, id, "SPRINT_READ")) out.add(id);
  return out;
}
const sorted = (s: Iterable<string>) => [...s].sort();
const names = (s: Iterable<string>) =>
  sorted([...s].map((id) => Object.keys(proj).find((k) => proj[k] === id) ?? id));

describe("nameableProjectIds and sprintReadable: same answer as the per-project rule", () => {
  const expected: Record<string, { nameable: string[]; sprint: string[] }> = {
    ownerInPerson: { nameable: ["AN", "IP", "IQ", "OK", "PR", "SP", "TOFF", "TON", "TOND"], sprint: ["AN", "IP", "IQ", "OK", "PR", "SP", "TOFF", "TON", "TOND"] },
    member: { nameable: ["IP", "IQ", "OK", "SP", "TON"], sprint: ["IP", "IQ", "OK", "TON"] },
    memberInProject: { nameable: ["AN", "IQ", "OK", "PR", "SP"], sprint: ["AN", "IQ", "OK", "PR", "SP"] },
    admin: { nameable: ["AN", "IP", "IQ", "OK", "PR", "SP", "TOFF", "TON", "TOND"], sprint: ["AN", "IP", "IQ", "OK", "PR", "SP", "TOFF", "TON", "TOND"] },
    guest: { nameable: [], sprint: [] },
    realOwnerKey: { nameable: [], sprint: [] },
    handKeyScopedToOK: { nameable: ["OK"], sprint: ["OK"] },
    // The owner is on no project here, so in_project is false everywhere and
    // the key keeps both in-scope projects; see the next test for a match.
    handKeyInProjectDeny: { nameable: ["OK", "TOFF"], sprint: ["OK", "TOFF"] },
  };

  for (const name of Object.keys(expected)) {
    it(name, async () => {
      const ctx = contexts()[name];
      const ids = Object.values(proj);
      const got = await nameableProjectIds(ctx, ids);
      const ref = await referenceNameable(ctx, ids);
      expect(names(got)).toEqual(names(ref));
      expect(names(got)).toEqual(expected[name].nameable);

      const scope = await portfolioScope(ctx, null);
      expect(names(scope.nameableIds)).toEqual(names(ref));
      expect(names(scope.sprintReadable)).toEqual(names(await referenceSprint(ctx, ref)));
      expect(names(scope.sprintReadable)).toEqual(expected[name].sprint);
    });
  }

  it("a key inside its scope, with an in_project deny that matches, drops that project", async () => {
    // The owner joins TOFF, so in_project is true there and false on OK.
    const pm = await prisma.projectMember.create({ data: { projectId: proj.TOFF, orgMemberId: u.ownerOm } });
    try {
      const ctx = contexts().handKeyInProjectDeny;
      const ids = Object.values(proj);
      const got = await nameableProjectIds(ctx, ids);
      expect(names(got)).toEqual(names(await referenceNameable(ctx, ids)));
      expect(names(got)).toEqual(["OK"]);
    } finally {
      await prisma.projectMember.delete({ where: { id: pm.id } });
    }
  });

  it("only the ids asked about: a readable project left out is not returned", async () => {
    const ctx = contexts().member;
    const ids = [proj.SP, proj.TON, proj.PR];
    const got = await nameableProjectIds(ctx, ids);
    expect(names(got)).toEqual(names(await referenceNameable(ctx, ids)));
    expect(names(got)).toEqual(["SP", "TON"]);
    expect(got.has(proj.OK)).toBe(false);
  });

  it("no ids: nothing, and no reads", async () => {
    const spy = vi.spyOn(prisma.project, "findMany");
    try {
      expect((await nameableProjectIds(contexts().member, [])).size).toBe(0);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

// ─── 2. Query count ────────────────────────────────────────────────────────

/**
 * One org of `n` projects, the same shape at every size: one team-scoped
 * project the viewer is on (so the membership reads run), an in_project rule,
 * and a person on EVERY project (so a per-project check in staffing would grow
 * with the org, as it did before USMCPO-89).
 */
async function sizedOrg(n: number) {
  const org = await newOrg(`qc${n}`);
  const viewer = await newUser(`qcv${n}`);
  const viewerOm = (await prisma.orgMember.create({ data: { orgId: org, userId: viewer, role: "MEMBER", permissions: "0" } })).id;
  const other = await newUser(`qco${n}`);
  const otherOm = (await prisma.orgMember.create({ data: { orgId: org, userId: other, role: "MEMBER", permissions: "0" } })).id;
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = (
      await prisma.project.create({
        data: { orgId: org, name: `QC ${n}-${i} ${stamp}`, key: `Q${n}X${i}${K}`.slice(0, 10), teamScopedAccess: i === 0 },
      })
    ).id;
    ids.push(id);
    await prisma.workflowStatus.create({ data: { orgId: org, projectId: id, key: "todo", name: "todo", category: "TODO" } });
    await prisma.projectMember.create({ data: { projectId: id, orgMemberId: otherOm, allocationPercent: 10 } });
  }
  await prisma.projectMember.create({ data: { projectId: ids[0], orgMemberId: viewerOm } });
  const ctx: AuthContext = {
    userId: viewer, orgId: org, orgRole: "MEMBER",
    permissions: RolePermissions.MEMBER, basePermissions: RolePermissions.MEMBER,
    abacRules: [denyInProject("SPRINT_READ"), denyOn("ANALYTICS_READ", "00000000-0000-4000-8000-000000000000")],
  };
  return { ctx, ids, otherOm };
}

/** Count the access-check reads `fn` makes. The spies call through to the DB. */
async function countReads(fn: () => Promise<unknown>): Promise<number> {
  const spies = [
    vi.spyOn(prisma.project, "findFirst"),
    vi.spyOn(prisma.project, "findMany"),
    vi.spyOn(prisma.orgMember, "findUnique"),
    vi.spyOn(prisma.projectMember, "findFirst"),
    vi.spyOn(prisma.projectMember, "findMany"),
  ];
  try {
    await fn();
    return spies.reduce((s, x) => s + x.mock.calls.length, 0);
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

describe("access checks do not grow with the number of projects", () => {
  let small: Awaited<ReturnType<typeof sizedOrg>>;
  let large: Awaited<ReturnType<typeof sizedOrg>>;
  beforeAll(async () => {
    small = await sizedOrg(3);
    large = await sizedOrg(12);
  });

  it("the fixtures name every project, so the counts below cover real work", async () => {
    expect((await portfolioScope(small.ctx, null)).nameable).toHaveLength(3);
    expect((await portfolioScope(large.ctx, null)).nameable).toHaveLength(12);
  });

  it("portfolioScope", async () => {
    const a = await countReads(() => portfolioScope(small.ctx, null));
    const b = await countReads(() => portfolioScope(large.ctx, null));
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
  });

  it("a full Projects load: scope, people and cards", async () => {
    const load = async (o: typeof small) => {
      const scope = await portfolioScope(o.ctx, null);
      const { people } = await loadPortfolioPeople(o.ctx, scope);
      await loadProjectCards(o.ctx, scope, people, NOW);
    };
    const a = await countReads(() => load(small));
    const b = await countReads(() => load(large));
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
  });

  it("one staffing load (loadAllocationTotals) for a person on every project", async () => {
    const a = await countReads(() => loadAllocationTotals(small.ctx, small.ids[1], [small.otherOm]));
    const b = await countReads(() => loadAllocationTotals(large.ctx, large.ids[1], [large.otherOm]));
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
  });
});
