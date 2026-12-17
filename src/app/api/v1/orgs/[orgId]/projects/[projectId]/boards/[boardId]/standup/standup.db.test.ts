// @vitest-environment node
//
// The stand-up endpoint (USMCPO-58 1d) through the real route, against a real
// database. Each refusal sits beside a positive control, and the response is
// checked to hold only the contract's keys: kinds, flags and counts.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import type { AbacRule } from "@/lib/abac/engine";
import { Permission, type PermissionKey } from "@/lib/rbac/permissions";
import { scopeMask } from "@/lib/auth/api-key";
import { createFixtureWorkItem, ensureFixtureStatuses } from "@/lib/testing/db-fixtures";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { POST } from "./route";

const stamp = Math.random().toString(36).slice(2, 8);
const K = stamp.slice(0, 3).toUpperCase();
const DAY = 24 * 60 * 60 * 1000;

let orgId = "", org2 = "";
let owner = "", member = "", outsider = "", rlUser = "";
let memberOm = "";
/** Team layout on; the board under test. */
let pid = "", board = "";
/** Same org, another project (and the place items are moved to). */
let p2 = "", p2Board = "";
let kanban = "", teamBoard = "";
let closed = "", closedBoard = "";
let typeId = "";

const ALL_READ = Permission.ORG_READ | Permission.PROJECT_READ | Permission.ITEM_READ | Permission.BOARD_READ | Permission.COMMENT_READ;
const sessionOf = (userId: string, permissions: bigint = ALL_READ, abacRules: AbacRule[] = [], orgRole: AuthContext["orgRole"] = "MEMBER"): AuthContext => ({
  userId, orgId, orgRole, permissions, basePermissions: permissions, abacRules,
});
const denyOn = (action: PermissionKey, projectId = pid): AbacRule => ({
  effect: "deny", actions: [action], conditions: [{ attr: "projectId", op: "eq", value: projectId }],
});
const ownerKey = (): AuthContext => ({
  userId: owner, orgId, orgRole: "OWNER", abacRules: [],
  permissions: scopeMask(["read", "items:write"]), basePermissions: scopeMask(["read", "items:write"]),
  isApiKey: true, scopes: ["read", "items:write"],
});

const sinceAgo = (ms = DAY) => new Date(Date.now() - ms).toISOString();
const post = (body: unknown) =>
  new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const at = (projectId: string, boardId: string, org = orgId) => ({ params: Promise.resolve({ orgId: org, projectId, boardId }) });

interface Entry {
  id: string; changes: string[]; inProgress: boolean; movedToDone: boolean; newComments: number | null; blocked: boolean;
}
const ENTRY_KEYS = ["blocked", "changes", "id", "inProgress", "movedToDone", "newComments"];

/** POST as `ctx`; on 200 the body must hold only contract keys. */
async function call(ctx: AuthContext, ids: string[], opts: { since?: string; projectId?: string; boardId?: string; org?: string } = {}) {
  h.ctx = ctx;
  const res = await POST(post({ since: opts.since ?? sinceAgo(), ids }), at(opts.projectId ?? pid, opts.boardId ?? board, opts.org));
  const body = await res.json();
  if (res.status === 200) {
    expect(Object.keys(body).sort()).toEqual(["commentsCounted", "items", "since"]);
    for (const e of body.items) expect(Object.keys(e).sort()).toEqual(ENTRY_KEYS);
  }
  return { status: res.status, body, res };
}
const byId = (items: Entry[]) => new Map(items.map((e) => [e.id, e]));

const mk = (projectId: string, columnKey = "todo", org = orgId) =>
  createFixtureWorkItem({ orgId: org, projectId, workItemTypeId: typeId, createdById: owner, title: `s-${stamp}`, columnKey }).then((r) => r.id);

/** An Activity row, written directly (`minutesAgo` before now). */
const activity = (workItemId: string, field: string, newValue: string | null, minutesAgo: number, org = orgId) =>
  prisma.activity.create({
    data: { orgId: org, workItemId, userId: owner, action: "updated", field, oldValue: null, newValue, createdAt: new Date(Date.now() - minutesAgo * 60_000) },
  });
const comment = (workItemId: string, extra: Record<string, unknown> = {}, minutesAgo = 10, org = orgId) =>
  prisma.comment.create({
    data: { orgId: org, workItemId, authorId: owner, content: "c", createdAt: new Date(Date.now() - minutesAgo * 60_000), ...extra },
  });
const link = (sourceItemId: string, targetItemId: string, type: "BLOCKS" | "BLOCKED_BY", org = orgId) =>
  prisma.workItemLink.create({ data: { orgId: org, sourceItemId, targetItemId, type } });

beforeAll(async () => {
  const user = async (n: string) => (await prisma.user.create({ data: { email: `${n}-${stamp}@standup.test`, displayName: n } })).id;
  [owner, member, outsider, rlUser] = [await user("owner"), await user("member"), await user("outsider"), await user("rl")];
  orgId = (await prisma.organization.create({ data: { name: `standup ${stamp}`, slug: `standup-${stamp}` } })).id;
  org2 = (await prisma.organization.create({ data: { name: `standup2 ${stamp}`, slug: `standup2-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: owner, role: "OWNER", permissions: "0" } });
  memberOm = (await prisma.orgMember.create({ data: { orgId, userId: member, role: "MEMBER", permissions: "0" } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: outsider, role: "MEMBER", permissions: "0" } });
  await prisma.orgMember.create({ data: { orgId, userId: rlUser, role: "MEMBER", permissions: "0" } });

  const project = (name: string, key: string, extra: Record<string, unknown> = {}) =>
    prisma.project.create({ data: { orgId, name, key: `${key}${K}`, settings: { teamLayout: true }, ...extra } }).then((p) => p.id);
  pid = await project("Standup", "SU");
  p2 = await project("Other", "SO");
  closed = await project("Closed", "SC", { teamScopedAccess: true });
  for (const p of [pid, p2, closed]) await ensureFixtureStatuses(p);
  await ensureFixtureStatuses(pid, ["released"], { released: "DONE" });

  const mkBoard = (projectId: string, type: "SCRUM" | "KANBAN", teamId: string | null = null) =>
    prisma.board.create({ data: { orgId, projectId, name: `b-${type}`, type, teamId } }).then((b) => b.id);
  board = await mkBoard(pid, "SCRUM");
  kanban = await mkBoard(pid, "KANBAN");
  p2Board = await mkBoard(p2, "SCRUM");
  closedBoard = await mkBoard(closed, "SCRUM");
  const team = await prisma.team.create({ data: { orgId, projectId: pid, name: `t-${stamp}` } });
  teamBoard = await mkBoard(pid, "SCRUM", team.id);

  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: { endsWith: ".task" } } })).id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const o of [orgId, org2]) {
    await prisma.workItem.deleteMany({ where: { orgId: o } }).catch(() => undefined);
  }
  await prisma.workItem.deleteMany({ where: { projectId: { in: [pid, p2, closed] } } }).catch(() => undefined);
  await prisma.organization.deleteMany({ where: { id: { in: [orgId, org2] } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [owner, member, outsider, rlUser] } } }).catch(() => undefined);
});

// ─── Access ────────────────────────────────────────────────────────────────

describe("access", () => {
  it("an API key gets 403 insufficient_scope, whatever its scopes, before any item read", async () => {
    const a = await mk(pid);
    const spy = vi.spyOn(prisma.workItem, "findMany");
    const r = await call(ownerKey(), [a]);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("insufficient_scope");
    expect(spy).not.toHaveBeenCalled();
    // Positive control: the same person's session.
    expect((await call(sessionOf(owner, ALL_READ, [], "OWNER"), [a])).status).toBe(200);
  });

  it("no ITEM_READ bit → 403; no BOARD_READ bit → 403", async () => {
    const a = await mk(pid);
    expect((await call(sessionOf(member, ALL_READ & ~Permission.ITEM_READ), [a])).status).toBe(403);
    expect((await call(sessionOf(member, ALL_READ & ~Permission.BOARD_READ), [a])).status).toBe(403);
    expect((await call(sessionOf(member), [a])).status).toBe(200);
  });

  it("a project deny on ITEM_READ or BOARD_READ → 403, though the bit is held", async () => {
    const a = await mk(pid);
    expect((await call(sessionOf(member, ALL_READ, [denyOn("ITEM_READ")]), [a])).status).toBe(403);
    expect((await call(sessionOf(member, ALL_READ, [denyOn("BOARD_READ")]), [a])).status).toBe(403);
    // A deny on another project does not touch this one.
    expect((await call(sessionOf(member, ALL_READ, [denyOn("ITEM_READ", p2)]), [a])).status).toBe(200);
  });

  it("a team-scoped project the caller is not on → 404; as a project member → 200", async () => {
    const a = await mk(closed);
    expect((await call(sessionOf(outsider), [a], { projectId: closed, boardId: closedBoard })).status).toBe(404);
    await prisma.projectMember.create({ data: { projectId: closed, orgMemberId: memberOm, role: "MEMBER" } });
    const r = await call(sessionOf(member), [a], { projectId: closed, boardId: closedBoard });
    expect(r.status).toBe(200);
    expect(r.body.items.map((e: Entry) => e.id)).toEqual([a]);
  });

  it("a board on another team → 404, before any item read", async () => {
    const a = await mk(pid);
    const spy = vi.spyOn(prisma.workItem, "findMany");
    expect((await call(sessionOf(member), [a], { boardId: teamBoard })).status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a board from another project, a KANBAN board, an unknown org → 404", async () => {
    const a = await mk(pid);
    expect((await call(sessionOf(member), [a], { boardId: p2Board })).status).toBe(404);
    expect((await call(sessionOf(member), [a], { boardId: kanban })).status).toBe(404);
    expect((await call(sessionOf(member), [a], { org: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  it("switch off (key missing, false, the string \"true\") → 404, before any item read", async () => {
    const cases = [{}, { teamLayout: false }, { teamLayout: "true" }];
    for (const [i, settings] of cases.entries()) {
      const p = await prisma.project.create({ data: { orgId, name: "Off", key: `OF${"ABC"[i]}${K}`, settings } });
      await ensureFixtureStatuses(p.id);
      const b = await prisma.board.create({ data: { orgId, projectId: p.id, name: "s", type: "SCRUM" } });
      const a = await mk(p.id);
      const spy = vi.spyOn(prisma.workItem, "findMany");
      expect((await call(sessionOf(member), [a], { projectId: p.id, boardId: b.id })).status).toBe(404);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

// ─── The project id's spelling ─────────────────────────────────────────────

describe("the URL project id in upper case", () => {
  const upper = () => pid.toUpperCase();

  it("a project deny on ITEM_READ or BOARD_READ still applies", async () => {
    const a = await mk(pid);
    expect((await call(sessionOf(member, ALL_READ, [denyOn("ITEM_READ")]), [a], { projectId: upper() })).status).toBe(403);
    expect((await call(sessionOf(member, ALL_READ, [denyOn("BOARD_READ")]), [a], { projectId: upper() })).status).toBe(403);
  });

  it("a project deny on COMMENT_READ still nulls the counts", async () => {
    const a = await mk(pid);
    await comment(a);
    const r = await call(sessionOf(member, ALL_READ, [denyOn("COMMENT_READ")]), [a], { projectId: upper() });
    expect(r.status).toBe(200);
    expect(r.body.commentsCounted).toBe(false);
    expect(r.body.items[0].newComments).toBeNull();
  });

  it("a permitted caller gets the same body as at the lower-case URL; upper-case body ids come back as database ids", async () => {
    const a = await mk(pid, "in-progress");
    const since = sinceAgo();
    const lower = await call(sessionOf(member), [a], { since });
    const up = await call(sessionOf(member), [a.toUpperCase()], { since, projectId: upper() });
    expect(up.status).toBe(200);
    expect(up.body).toEqual(lower.body);
    expect(up.body.items[0].id).toBe(a);
  });
});

// ─── Rate limit ────────────────────────────────────────────────────────────

describe("rate limit", () => {
  it("60 calls fill the bucket; the 61st is 429 with Retry-After, before any item read; an API key still gets 403", async () => {
    const a = await mk(pid);
    // A frozen clock: no token comes back while the loop runs.
    const t = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(t);
    h.ctx = sessionOf(rlUser);
    for (let i = 0; i < 60; i++) {
      // A bad body: cheap, and the limit runs before parsing.
      expect((await POST(post({ since: "nope", ids: [] }), at(pid, board))).status).toBe(400);
    }
    const spy = vi.spyOn(prisma.workItem, "findMany");
    const res = await POST(post({ since: new Date(t - DAY).toISOString(), ids: [a] }), at(pid, board));
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("rate_limited");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(spy).not.toHaveBeenCalled();
    // A key for the same person: refused at step 1, not counted against it.
    h.ctx = { ...ownerKey(), userId: rlUser, orgRole: "MEMBER" };
    expect((await POST(post({ since: new Date(t - DAY).toISOString(), ids: [a] }), at(pid, board))).status).toBe(403);
  });
});

// ─── Body ──────────────────────────────────────────────────────────────────

describe("body", () => {
  it("refuses a since outside the last 7 days, bad ids, and unknown keys", async () => {
    const a = await mk(pid);
    const ctx = sessionOf(member);
    expect((await call(ctx, [a], { since: sinceAgo(8 * DAY) })).status).toBe(400);
    expect((await call(ctx, [a], { since: new Date(Date.now() + 60_000).toISOString() })).status).toBe(400);
    const many = Array.from({ length: 501 }, () => crypto.randomUUID());
    expect((await call(ctx, many)).status).toBe(400);
    expect((await call(ctx, [])).status).toBe(400);
    expect((await call(ctx, ["not-a-uuid"])).status).toBe(400);
    h.ctx = ctx;
    expect((await POST(post({ since: sinceAgo(), ids: [a], extra: 1 }), at(pid, board))).status).toBe(400);
  });

  it("accepts a since 4 days and 6 days 23 hours back (a Monday evening, far time zones)", async () => {
    const a = await mk(pid);
    expect((await call(sessionOf(member), [a], { since: sinceAgo(4 * DAY) })).status).toBe(200);
    expect((await call(sessionOf(member), [a], { since: sinceAgo(7 * DAY - 60 * 60_000) })).status).toBe(200);
  });
});

// ─── Ids ───────────────────────────────────────────────────────────────────

describe("ids", () => {
  it("drops another project's, another org's, an archived item and a random id; one entry per duplicate; request order", async () => {
    const [a, b] = [await mk(pid), await mk(pid)];
    const other = await mk(p2);
    const otherOrgProject = await prisma.project.create({ data: { orgId: org2, name: "x", key: `SX${K}` } });
    await ensureFixtureStatuses(otherOrgProject.id);
    const otherOrg = await mk(otherOrgProject.id, "todo", org2);
    const archived = await mk(pid);
    await prisma.workItem.update({ where: { id: archived }, data: { archivedAt: new Date() } });
    const r = await call(sessionOf(member), [b, other, otherOrg, archived, crypto.randomUUID(), a, b]);
    expect(r.status).toBe(200);
    expect(r.body.items.map((e: Entry) => e.id)).toEqual([b, a]);
  });

  it("tenancy: an item, a blocker and a link row carrying another org's id are not this org's", async () => {
    // An item stamped with org2 but this project: absent.
    const foreign = await mk(pid, "todo", org2);
    const control = await mk(pid);
    // A blocker stamped with org2 (this project), on a link row of this org.
    const [x1, x2, y1, y2] = [await mk(pid), await mk(pid), await mk(pid), await mk(pid)];
    await link(foreign, x1, "BLOCKS");
    await link(x2, foreign, "BLOCKED_BY");
    await link(control, y1, "BLOCKS"); // same-org controls
    await link(y2, control, "BLOCKED_BY");
    // A link row stamped with org2, between two items of this project.
    const [s1, t1, s2, t2, z1, z2] = [await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid)];
    await link(s1, t1, "BLOCKS", org2);
    await link(s2, t2, "BLOCKED_BY", org2);
    await link(s1, z1, "BLOCKS"); // same-org controls
    await link(z2, t2, "BLOCKED_BY");
    const r = await call(sessionOf(member), [foreign, control, x1, x2, y1, y2, t1, s2, z1, z2]);
    const m = byId(r.body.items);
    expect(m.has(foreign)).toBe(false);
    expect(m.get(control)).toBeDefined();
    expect(m.get(x1)!.blocked).toBe(false);
    expect(m.get(x2)!.blocked).toBe(false);
    expect(m.get(y1)!.blocked).toBe(true);
    expect(m.get(y2)!.blocked).toBe(true);
    expect(m.get(t1)!.blocked).toBe(false);
    expect(m.get(s2)!.blocked).toBe(false);
    expect(m.get(z1)!.blocked).toBe(true);
    expect(m.get(z2)!.blocked).toBe(true);
  });
});

// ─── Changes and flags ─────────────────────────────────────────────────────

describe("changes", () => {
  it("status, assignee and sprint moves after since; nothing before since, for a title, or from another org's row", async () => {
    const [moved, old, titled, foreignRow, control] = [await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid)];
    await activity(moved, "columnKey", "in-progress", 30);
    await activity(moved, "assigneeId", null, 20);
    await activity(moved, "intervalId", null, 10);
    await activity(old, "columnKey", "in-progress", 2 * 24 * 60);
    await activity(titled, "title", "new", 10);
    await activity(foreignRow, "assigneeId", null, 10, org2);
    await activity(control, "assigneeId", null, 10);
    const m = byId((await call(sessionOf(member), [moved, old, titled, foreignRow, control])).body.items);
    expect(m.get(moved)!.changes).toEqual(["status", "assignee", "sprint"]);
    expect(m.get(old)!.changes).toEqual([]);
    expect(m.get(titled)!.changes).toEqual([]);
    expect(m.get(foreignRow)!.changes).toEqual([]);
    expect(m.get(control)!.changes).toEqual(["assignee"]);
  });

  it("inProgress follows the current status's category", async () => {
    const [ip, todo, done] = [await mk(pid, "in-progress"), await mk(pid, "todo"), await mk(pid, "done")];
    const m = byId((await call(sessionOf(member), [ip, todo, done])).body.items);
    expect([m.get(ip)!.inProgress, m.get(todo)!.inProgress, m.get(done)!.inProgress]).toEqual([true, false, false]);
  });

  it("movedToDone: the latest status move since `since` went into a DONE status", async () => {
    const [toDone, backOut, doneBefore, twoDone, cancelled] = [await mk(pid, "done"), await mk(pid, "in-progress"), await mk(pid, "done"), await mk(pid, "released"), await mk(pid, "cancelled")];
    await activity(toDone, "columnKey", "done", 30);
    await activity(backOut, "columnKey", "done", 30);
    await activity(backOut, "columnKey", "in-progress", 20);
    await activity(doneBefore, "columnKey", "done", 3 * 24 * 60);
    await activity(twoDone, "columnKey", "done", 30);
    await activity(twoDone, "columnKey", "released", 20);
    await activity(cancelled, "columnKey", "cancelled", 30);
    const m = byId((await call(sessionOf(member), [toDone, backOut, doneBefore, twoDone, cancelled])).body.items);
    expect(m.get(toDone)!.movedToDone).toBe(true);
    expect(m.get(backOut)!.movedToDone).toBe(false);
    expect(m.get(doneBefore)!.movedToDone).toBe(false);
    expect(m.get(twoDone)!.movedToDone).toBe(true);
    expect(m.get(cancelled)!.movedToDone).toBe(false);
  });
});

// ─── Comments ──────────────────────────────────────────────────────────────

describe("comments", () => {
  it("counts only readable comments since `since` on that item and in this org", async () => {
    const [a, b, foreignRow, control] = [await mk(pid), await mk(pid), await mk(pid), await mk(pid)];
    await comment(a);
    await comment(a, {}, 5);
    await comment(a, {}, 3 * 24 * 60); // before since
    await comment(a, { visibility: "INTERNAL" });
    await comment(a, { deletedAt: new Date() });
    await comment(a, { hiddenAt: new Date() });
    await comment(a, { classification: "CUI" }); // over the org's ceiling
    await comment(b);
    await comment(foreignRow, {}, 10, org2);
    await comment(control);
    const r = await call(sessionOf(member), [a, foreignRow, control]);
    expect(r.body.commentsCounted).toBe(true);
    const m = byId(r.body.items);
    expect(m.get(a)!.newComments).toBe(2);
    expect(m.get(foreignRow)!.newComments).toBe(0);
    expect(m.get(control)!.newComments).toBe(1);
  });

  it("no COMMENT_READ, or a project deny on it → every count null", async () => {
    const a = await mk(pid);
    await comment(a);
    for (const ctx of [sessionOf(member, ALL_READ & ~Permission.COMMENT_READ), sessionOf(member, ALL_READ, [denyOn("COMMENT_READ")])]) {
      const r = await call(ctx, [a]);
      expect(r.status).toBe(200);
      expect(r.body.commentsCounted).toBe(false);
      expect(r.body.items[0].newComments).toBeNull();
    }
  });
});

// ─── Blocked ───────────────────────────────────────────────────────────────

describe("blocked", () => {
  it("follows the link's direction, ignores another project's end, and a done blocker still blocks", async () => {
    const [a, b, c, d, unlinked] = [await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid)];
    await link(a, b, "BLOCKS");
    await link(c, d, "BLOCKED_BY");
    const [x1, x2] = [await mk(pid), await mk(pid)];
    const f = await mk(p2);
    await link(f, x1, "BLOCKS");
    await link(x2, f, "BLOCKED_BY");
    const [doneBlocker, e] = [await mk(pid, "done"), await mk(pid)];
    await link(doneBlocker, e, "BLOCKS");
    const m = byId((await call(sessionOf(member), [a, b, c, d, unlinked, x1, x2, e])).body.items);
    expect([m.get(a)!.blocked, m.get(b)!.blocked]).toEqual([false, true]);
    expect([m.get(c)!.blocked, m.get(d)!.blocked]).toEqual([true, false]);
    expect(m.get(unlinked)!.blocked).toBe(false);
    expect([m.get(x1)!.blocked, m.get(x2)!.blocked]).toEqual([false, false]);
    expect(m.get(e)!.blocked).toBe(true);
  });
});

// ─── An item moved or archived while the request runs ──────────────────────

describe("an item moved or archived mid-request", () => {
  it("keeps its entry with no changes, no comments and not blocked; unmoved items still read their links", async () => {
    const [m1, m2, ar, y1, y2, s, t] = [await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid), await mk(pid)];
    // All ends in this project: positive controls for both link reads.
    await link(s, y1, "BLOCKS");
    await link(y2, t, "BLOCKED_BY");
    const realFindMany = prisma.workItem.findMany.bind(prisma.workItem);
    let moved = false;
    const spy = vi.spyOn(prisma.workItem, "findMany").mockImplementation((async (args: Parameters<typeof realFindMany>[0]) => {
      const kept = await realFindMany(args);
      if (!moved) {
        moved = true;
        await prisma.workItem.updateMany({ where: { id: { in: [m1, m2] } }, data: { projectId: p2 } });
        await prisma.workItem.update({ where: { id: ar }, data: { archivedAt: new Date() } });
        // After the move, so whatever a move does to old links, these exist.
        // Direct writes: the link writer refuses a cross-project link.
        await link(s, m1, "BLOCKS");
        await link(m2, t, "BLOCKED_BY");
        await link(s, ar, "BLOCKS");
        await link(ar, t, "BLOCKED_BY");
        for (const id of [m1, ar]) {
          await comment(id);
          await activity(id, "columnKey", "in-progress", 1);
        }
      }
      return kept;
    }) as unknown as typeof prisma.workItem.findMany);
    const r = await call(sessionOf(member), [m1, m2, ar, y1, y2]);
    expect(spy).toHaveBeenCalled();
    expect(r.body.commentsCounted).toBe(true);
    const m = byId(r.body.items);
    for (const id of [m1, m2, ar]) {
      expect(m.get(id)).toMatchObject({ changes: [], newComments: 0, blocked: false });
    }
    expect(m.get(y1)!.blocked).toBe(true);
    expect(m.get(y2)!.blocked).toBe(true);
  });
});

// ─── Read-only ─────────────────────────────────────────────────────────────

describe("read-only", () => {
  it("writes no Activity, no audit row and no prefs", async () => {
    const a = await mk(pid);
    await prisma.userPreferences.upsert({ where: { userId: member }, update: { tabPrefs: { x: 1 } }, create: { userId: member, tabPrefs: { x: 1 } } });
    const before = {
      activities: await prisma.activity.count({ where: { orgId } }),
      audit: await prisma.auditLog.count({ where: { orgId } }),
      prefs: await prisma.userPreferences.findUniqueOrThrow({ where: { userId: member }, select: { tabPrefs: true, updatedAt: true } }),
    };
    expect((await call(sessionOf(member), [a])).status).toBe(200);
    expect(await prisma.activity.count({ where: { orgId } })).toBe(before.activities);
    expect(await prisma.auditLog.count({ where: { orgId } })).toBe(before.audit);
    expect(await prisma.userPreferences.findUniqueOrThrow({ where: { userId: member }, select: { tabPrefs: true, updatedAt: true } })).toEqual(before.prefs);
  });
});
