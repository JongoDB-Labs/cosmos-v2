// @vitest-environment node
//
// The Linear import through its real route, against a real database: who may run
// it, what it writes, that a second run is a sync, and that nobody is notified.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { scopeMask } from "@/lib/auth/api-key";
import { processOutboxBatch } from "@/lib/automation/outbox.server";

const h = vi.hoisted(() => ({ ctx: null as unknown, notify: vi.fn(), files: new Map<string, string>() }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));
vi.mock("@/lib/notifications/create", () => ({ createNotification: h.notify }));
vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));
vi.mock("@/lib/cache/queries", () => ({ revalidateOrgProjects: () => undefined }));
vi.mock("@/lib/storage", () => ({
  getStorage: () => ({ put: async (k: string, b: Buffer) => { h.files.set(k, b.toString()); return { url: k, storageKey: k }; } }),
}));

import { POST } from "./route";
import { GET as listLinks } from "../../projects/[projectId]/work-item-links/route";
import { GET as readItem } from "../../projects/[projectId]/work-items/[itemId]/route";
import { GET as listComments } from "../../projects/[projectId]/work-items/[itemId]/comments/route";

const stamp = Math.random().toString(36).slice(2, 8);
const KEY = `L${stamp.slice(0, 5).toUpperCase()}`.replace(/[^A-Z0-9]/g, "X");
let orgId = "", admin = "", dana = "", outsider = "";

beforeAll(async () => {
  const user = async (name: string) => (await prisma.user.create({ data: { email: `${name}-${stamp}@li.test`, displayName: name } })).id;
  [admin, dana, outsider] = [await user("admin"), await user("dana"), await user("outsider")];
  orgId = (await prisma.organization.create({ data: { name: `li ${stamp}`, slug: `li-${stamp}` } })).id;
  await prisma.orgMember.createMany({
    data: [
      { orgId, userId: admin, role: "ADMIN", permissions: "0" },
      { orgId, userId: dana, role: "MEMBER", permissions: "0" },
      { orgId, userId: outsider, role: "MEMBER", permissions: "0" },
    ],
  });
});
afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [admin, dana, outsider] } } }).catch(() => undefined);
});

const as = (userId: string, orgRole: AuthContext["orgRole"]): AuthContext =>
  ({ userId, orgId, orgRole, permissions: -1n, basePermissions: -1n, abacRules: [] });
const key = (scopes: string[], over: Partial<AuthContext> = {}): AuthContext =>
  ({ ...as(admin, "ADMIN"), permissions: scopeMask(scopes), basePermissions: scopeMask(scopes), ownerPermissions: -1n, isApiKey: true, scopes, ...over });
beforeEach(() => { h.ctx = as(admin, "ADMIN"); });

const T = (d: number) => `2026-03-${String(d).padStart(2, "0")}T10:00:00.000Z`;
const danaL = { name: "Dana", email: `dana-old-${stamp}@elsewhere.test` };
const ghost = { name: "Ghost Writer", email: "ghost@elsewhere.test" };
const issue = (team: string, n: number, over: Record<string, unknown> = {}) => ({
  id: `${team}-${stamp}-${n}`, identifier: `${team}-${n}`, number: n, title: `Issue ${n}`, description: `Body ${n}`, url: `https://linear.app/x/issue/${team}-${n}`,
  priority: 2, createdAt: T(1), updatedAt: T(5), state: { name: "Todo", type: "unstarted" }, creator: danaL, ...over,
});
const states = [
  { name: "Todo", type: "unstarted", position: 1 }, { name: "In Review", type: "started", position: 2 },
  { name: "Done", type: "completed", position: 3 }, { name: "Canceled", type: "canceled", position: 4 },
];
const body = (over: Record<string, unknown> = {}) => ({
  mode: "commit", step: "items", project: { key: KEY, name: "Linear: Ops", teamScopedAccess: true },
  team: { id: `team-${stamp}`, key: "OPS", states, members: [danaL, ghost] },
  people: { [danaL.email]: `dana-${stamp}@li.test` }, ...over,
});
const send = async (b: unknown) => {
  const res = await POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(b) }), { params: Promise.resolve({ orgId }) });
  return { status: res.status, body: await res.json() };
};
const ok = async (b: unknown) => { const r = await send(b); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const item = (externalId: string) =>
  prisma.workItem.findFirstOrThrow({ where: { orgId, externalSource: "linear", externalId }, include: { comments: { orderBy: { createdAt: "asc" } }, assignees: true, project: true } });

const comments = [
  { id: "c1", body: "Hello @dana", createdAt: T(3), user: danaL },
  { id: "c2", body: "Reply", createdAt: T(4), user: ghost, parent: { id: "c1" } },
];
const first = issue("OPS", 12, {
  title: "Repaint the hull", state: { name: "In Review", type: "started" }, startedAt: T(2), dueDate: "2026-04-01", estimate: 3,
  assignee: danaL, labels: [{ name: "Paint" }], project: { name: "Refit" }, projectMilestone: { name: "M1" }, previousIdentifiers: ["OLD-3"],
  parent: { id: `OPS-${stamp}-11`, identifier: "OPS-11" },
  relations: [
    { id: "r1", type: "blocks", relatedIssue: { id: `OPS-${stamp}-13`, identifier: "OPS-13" } },
    { id: "r2", type: "related", relatedIssue: { id: `SEC-${stamp}-1`, identifier: "SEC-1" } },
  ],
  comments,
});
const issues = [first, issue("OPS", 11), issue("OPS", 13, { state: { name: "Done", type: "completed" }, completedAt: T(4) })];

describe("who may run it", () => {
  it("refuses a member, a read key, a project-limited key, and a key whose creator can't create projects", async () => {
    for (const [ctx, status] of [
      [as(dana, "MEMBER"), 403],
      [key(["read"]), 403],
      [key(["items:write"], { projectScope: ["00000000-0000-4000-8000-000000000000"] }), 403],
      [key(["items:write"], { ownerPermissions: scopeMask(["items:write"]) }), 403],
      [key(["items:write"], { orgRole: "MEMBER" }), 403],
    ] as const) {
      h.ctx = ctx;
      expect((await send(body({ issues }))).status).toBe(status);
    }
    expect(await prisma.project.count({ where: { orgId } })).toBe(0);
  });

  it("refuses a people map that names someone outside the org", async () => {
    expect((await send(body({ issues, people: { "a@b.test": "nobody@li.test" } }))).status).toBe(400);
  });
});

describe("the import", () => {
  it("validate reports and writes nothing", async () => {
    const r = await ok(body({ mode: "validate", issues }));
    expect(r).toMatchObject({ project: { id: null, created: false }, items: { created: 3 }, comments: { created: 2 }, unmappedPeople: ["Ghost Writer"] });
    expect(await prisma.project.count({ where: { orgId } })).toBe(0);
  });

  it("writes items as Linear had them, with an items:write key", async () => {
    h.ctx = key(["items:write"]);
    const r = await ok(body({ issues }));
    expect(r).toMatchObject({ project: { created: true }, items: { created: 3, updated: 0, unchanged: 0 }, comments: { created: 2 }, errors: [] });
    const row = await item(first.id);
    expect(row).toMatchObject({
      ticketNumber: 12, title: "Repaint the hull", columnKey: "in-review", sourceStatus: "In Review", priority: "HIGH", storyPoints: 3,
      assigneeId: dana, createdById: dana, externalKey: "OPS-12", tags: [],
      customFields: { [`linear_project_${KEY.toLowerCase()}`]: "Refit", [`linear_milestone_${KEY.toLowerCase()}`]: "M1", [`linear_labels_${KEY.toLowerCase()}`]: "Paint" },
    });
    expect(row.assignees.map((a) => a.userId)).toEqual([dana]);
    expect([row.createdAt, row.updatedAt, row.actualStart, row.columnEnteredAt].map((d) => d?.toISOString())).toEqual([T(1), T(5), T(2), T(2)]);
    expect(row.dueDate?.toISOString().slice(0, 10)).toBe("2026-04-01");
    expect(row.description).toMatch(/^Body 12\n\n---\n\nImported from Linear: \[OPS-12\]/);
    expect(row.description).toContain("Earlier numbers: OLD-3");
    expect(row.description).toContain("Related to (in Linear): SEC-1");
    expect((await item(issues[2].id)).completedAt?.toISOString()).toBe(T(4));
  });

  it("is members-only from the start, with the team's people in it and no label in the org's catalogue", async () => {
    const { project } = await item(first.id);
    expect(project).toMatchObject({ teamScopedAccess: true, key: KEY });
    const members = await prisma.projectMember.findMany({ where: { projectId: project.id }, include: { orgMember: true } });
    expect(new Map(members.map((m) => [m.orgMember.userId, m.role]))).toEqual(new Map([[admin, "MANAGER"], [dana, "MEMBER"]]));
    expect(await prisma.label.count({ where: { orgId } })).toBe(0);
  });

  it("keeps comment authors, times and threads, and names an author with no account", async () => {
    const { comments } = await item(first.id);
    expect(comments.map((c) => [c.authorId, c.createdAt.toISOString()])).toEqual([[dana, T(3)], [admin, T(4)]]);
    expect(comments[1].parentId).toBe(comments[0].id);
    expect(comments[1].content).toBe("_Ghost Writer wrote in Linear:_\n\nReply");
  });

  it("reads back through the public routes", async () => {
    const row = await item(first.id);
    const params = { params: Promise.resolve({ orgId, projectId: row.projectId, itemId: row.id }) };
    const req = () => new NextRequest("http://localhost/x");
    expect((await readItem(req(), params)).status).toBe(200);
    expect((await listComments(req(), params)).status).toBe(200);
  });

  it("then sets parents and links inside the project, once", async () => {
    const r = await ok(body({ step: "relations", issues }));
    expect(r.relations).toEqual({ parentsSet: 1, linksCreated: 1, otherProject: 1 });
    const [a, parent, blocked] = await Promise.all([item(first.id), item(issues[1].id), item(issues[2].id)]);
    expect(a.parentId).toBe(parent.id);
    expect(a.updatedAt.toISOString()).toBe(T(5));
    expect(await prisma.workItemLink.findMany({ where: { orgId }, select: { type: true, sourceItemId: true, targetItemId: true } })).toEqual([
      { type: "BLOCKS", sourceItemId: a.id, targetItemId: blocked.id },
    ]);
    expect((await ok(body({ step: "relations", issues }))).relations).toMatchObject({ parentsSet: 0, linksCreated: 0 });
  });

  it("notifies no one, queues no webhook and runs no automation", async () => {
    const hook = await prisma.webhook.create({
      data: { orgId, url: "https://example.com/hook", secret: "x", events: ["work_item.created", "work_item.updated"], active: true } as never,
    });
    const rules = vi.fn(async (events: unknown[]) => events.length);
    const run = await processOutboxBatch(prisma, { orgId, rules });
    expect(run.events).toBeGreaterThanOrEqual(3);
    expect(run.queued).toBe(0);
    expect(rules.mock.calls.flatMap(([events]) => events)).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    expect(await prisma.notification.count({ where: { orgId } })).toBe(0);
    await prisma.webhook.delete({ where: { id: hook.id } });
  });

  it("files each Linear project and document as a page, once", async () => {
    const projects = [{ id: "p1", name: "Refit", content: "Plan", projectMilestones: [{ name: "M1", targetDate: "2026-05-01" }], documents: [{ id: "d1", title: "Notes", content: "Text" }] }];
    expect((await ok(body({ step: "documents", projects }))).documents).toEqual({ created: 2, existing: 0 });
    expect([...h.files.values()].join("\n")).toContain("### M1 (2026-05-01)");
    expect((await ok(body({ step: "documents", projects }))).documents).toEqual({ created: 0, existing: 2 });
  });
});

describe("running it again", () => {
  it("changes nothing when nothing changed", async () => {
    expect(await ok(body({ issues }))).toMatchObject({ items: { created: 0, updated: 0, unchanged: 3 }, comments: { created: 0, updated: 0 }, conflicts: [] });
  });

  it("brings over Linear's edits and new comments, and keeps an edit made in Cosmos", async () => {
    const edited = await item(issues[1].id);
    await prisma.workItem.update({ where: { id: edited.id }, data: { title: "Renamed here" } });
    const again = [
      { ...first, state: { name: "Done", type: "completed" }, completedAt: T(9), updatedAt: T(9), labels: [], comments: [{ ...comments[0], body: "Hello, edited", editedAt: T(8) }, comments[1], { id: "c3", body: "New", createdAt: T(9), user: danaL }] },
      { ...issues[1], title: "Renamed there", updatedAt: T(9) },
      issues[2],
    ];
    const preview = await ok(body({ mode: "validate", issues: again }));
    const r = await ok(body({ issues: again }));
    expect(r).toMatchObject({
      items: { created: 0, updated: 1, unchanged: 2 }, comments: { created: 1, updated: 1 },
      conflicts: [{ issue: "OPS-11", reason: expect.stringContaining("Cosmos version was kept") }],
    });
    expect({ ...preview, mode: "commit" }).toEqual(r);
    const row = await item(first.id);
    expect(row).toMatchObject({ columnKey: "done" });
    expect(row.customFields).not.toHaveProperty(`linear_labels_${KEY.toLowerCase()}`);
    expect(row.comments.map((c) => c.content)).toEqual(["Hello, edited", "_Ghost Writer wrote in Linear:_\n\nReply", "New"]);
    expect((await item(issues[1].id)).title).toBe("Renamed here");
    expect(row.parentId).not.toBeNull();
  });

  it("doesn't bring back a comment or a link deleted in Cosmos, or move an item given another parent", async () => {
    const row = await item(first.id);
    await prisma.comment.delete({ where: { id: row.comments[2].id } });
    await prisma.workItemLink.deleteMany({ where: { orgId } });
    await prisma.workItem.update({ where: { id: row.id }, data: { parentId: (await item(issues[2].id)).id } });
    const again = [{ ...first, state: { name: "Done", type: "completed" }, completedAt: T(9), labels: [], parent: null, comments: [...comments, { id: "c3", body: "New", createdAt: T(9), user: danaL }] }];
    expect((await ok(body({ issues: again }))).comments.created).toBe(0);
    const r = await ok(body({ step: "relations", issues: again }));
    expect(r.relations).toMatchObject({ parentsSet: 0, linksCreated: 0 });
    expect(r.conflicts).toEqual([{ issue: "OPS-12", reason: expect.stringContaining("parent") }]);
    expect((await item(first.id)).parentId).toBe((await item(issues[2].id)).id);
  });

  it("numbers around an item made in Cosmos, and adds a state Linear gained", async () => {
    const { project } = await item(first.id);
    const type = await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, key: "software.task" } });
    await prisma.workItem.create({ data: { orgId, projectId: project.id, title: "Native", columnKey: "todo", ticketNumber: 14, workItemTypeId: type.id, createdById: admin } });
    const extra = issue("OPS", 14, { state: { name: "Blocked", type: "started" } });
    const team = { ...body().team, states: [...states, { name: "Blocked", type: "started", position: 9 }] };
    const r = await ok(body({ team, issues: [extra] }));
    expect(r.warnings).toEqual([{ issue: "OPS-14", reason: expect.stringContaining("imported as 15") }]);
    expect(await item(extra.id)).toMatchObject({ ticketNumber: 15, columnKey: "blocked" });
    expect(await prisma.boardColumn.count({ where: { board: { projectId: project.id }, key: "blocked" } })).toBe(1);
  });

  it("doesn't set a parent that would make a loop with one set in Cosmos", async () => {
    const [a, b] = [issue("OPS", 40), issue("OPS", 41)];
    await ok(body({ issues: [a, b] }));
    await prisma.workItem.update({ where: { id: (await item(b.id)).id }, data: { parentId: (await item(a.id)).id } });
    const r = await ok(body({ step: "relations", issues: [{ ...a, parent: { id: b.id, identifier: "OPS-41" } }] }));
    expect(r.relations.parentsSet).toBe(0);
    expect(r.warnings).toEqual([{ issue: "OPS-40", reason: expect.stringContaining("loop") }]);
    expect((await item(a.id)).parentId).toBeNull();
  });
});

describe("the org's access policies", () => {
  type Rule = AuthContext["abacRules"][number];
  const deny = (action: string, conditions: unknown[] = []) => [{ effect: "deny", actions: [action], conditions }] as unknown as Rule[];
  const extra = issue("OPS", 80, { comments: [{ id: "c80", body: "x", createdAt: T(3), user: danaL }] });
  const changed = { ...issues[2], title: "Changed there", updatedAt: T(11) };
  const asRule = (abacRules: Rule[]) => { h.ctx = { ...as(admin, "ADMIN"), abacRules }; };

  it("refuses a slice any rule denies, and writes none of it", async () => {
    const projectId = (await item(first.id)).projectId;
    const here = [{ attr: "projectId", op: "eq", value: projectId }];
    for (const [rules, slice, step] of [
      [deny("ITEM_CREATE", here), [extra], "items"],
      [deny("COMMENT_CREATE"), [extra], "items"],
      [deny("COMMENT_CREATE", here), [extra], "items"],
      [deny("ITEM_UPDATE", here), [changed], "items"],
      [deny("ITEM_UPDATE", here), issues, "relations"],
      // A rule about one person's items holds for that person's item in a slice.
      [deny("ITEM_UPDATE", [{ attr: "createdById", op: "eq", value: dana }]), [changed], "items"],
      // And one about whom work is created for, for whoever Linear assigned it to.
      [deny("ITEM_CREATE", [{ attr: "assigneeId", op: "eq", value: dana }]), [{ ...extra, assignee: danaL }], "items"],
    ] as const) {
      asRule(rules as Rule[]);
      for (const mode of ["validate", "commit"]) {
        expect((await send(body({ mode, step, issues: slice }))).status, `${mode} ${JSON.stringify(rules)}`).toBe(403);
      }
    }
    expect(await prisma.workItem.count({ where: { orgId, externalId: extra.id } })).toBe(0);
    expect((await item(issues[2].id)).title).toBe("Issue 13");
  });

  it("refuses to make a project for someone a rule stops creating items or comments", async () => {
    for (const action of ["ITEM_CREATE", "COMMENT_CREATE"]) {
      asRule(deny(action));
      const other = { project: { key: "DENIED", name: "x", teamScopedAccess: false }, team: { ...body().team, id: "denied-team" } };
      expect((await send(body({ ...other, issues: [extra] }))).status, action).toBe(403);
    }
    expect(await prisma.project.count({ where: { orgId, key: "DENIED" } })).toBe(0);
  });

  it("lets through what the rules don't name", async () => {
    asRule(deny("ITEM_UPDATE", [{ attr: "createdById", op: "eq", value: outsider }]));
    expect((await ok(body({ mode: "validate", issues: [changed] }))).items.updated).toBe(1);
  });

  it("holds a key to its projects: no other one, and no new one", async () => {
    const projectId = (await item(first.id)).projectId;
    const elsewhere = (await prisma.project.create({ data: { orgId, name: "Else", key: "ELSE" } })).id;
    h.ctx = key(["items:write"], { projectScope: [elsewhere] });
    for (const step of ["items", "relations", "documents"]) expect((await send(body({ step, issues }))).status, step).toBe(403);
    const fresh = { project: { key: "FRESH", name: "x", teamScopedAccess: false }, team: { ...body().team, id: "fresh-team" } };
    expect((await send(body({ ...fresh, issues: [] }))).status).toBe(403);
    h.ctx = key(["items:write"], { projectScope: [projectId] });
    expect((await ok(body({ mode: "validate", issues: [changed] }))).items.updated).toBe(1);
    // documents:write can create items, but not edit them or comment.
    h.ctx = key(["documents:write"]);
    expect((await send(body({ mode: "validate", issues: [changed] }))).status).toBe(403);
  });
});

describe("when a write fails", () => {
  it("logs and reports which row and what kind of error, never what the row says", async () => {
    // Prisma quotes the data it was given in some messages.
    const quoting = new Prisma.PrismaClientKnownRequestError("Invalid create(): title: \"Quiet title\"", { code: "P2003", clientVersion: "x" });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fail = vi.spyOn(prisma, "$transaction").mockRejectedValue(quoting);
    const put = vi.spyOn(prisma.document, "create").mockRejectedValue(quoting);
    const bad = issue("OPS", 95, { title: "Quiet title" });
    const unlinked = { ...issues[1], relations: [{ id: "r95", type: "related", relatedIssue: { id: issues[2].id, identifier: "OPS-13" } }] };
    const out = [];
    try {
      out.push(await ok(body({ issues: [bad] })));
      out.push(await ok(body({ step: "relations", issues: [unlinked] })));
      out.push(await ok(body({ step: "documents", projects: [{ id: "p95", name: "Quiet title" }] })));
    } finally {
      fail.mockRestore();
      put.mockRestore();
    }
    const lines = log.mock.calls.map((args) => args.map((a) => (a instanceof Error ? `${a.stack} ${a.message}` : JSON.stringify(a))).join(" "));
    log.mockRestore();
    expect(out.map((r) => r.errors)).toEqual([
      [{ issue: "OPS-95", reason: "Could not be written" }],
      [{ issue: "OPS-11", reason: "Could not be written" }],
      [{ issue: "linear-project-p95.md", reason: "Could not be written" }],
    ]);
    const mine = lines.filter((l) => l.includes("[linear-import]"));
    expect(mine).toHaveLength(3);
    expect(mine.every((l) => l.includes("P2003") && l.includes("PrismaClientKnownRequestError"))).toBe(true);
    expect(mine[0]).toContain(bad.id);
    expect(JSON.stringify([lines, out])).not.toContain("Quiet title");
  });

  it("answers a number the database can't hold with a 400", async () => {
    for (const over of [{ number: 2 ** 31 }, { estimate: 2 ** 31 }, { estimate: -(2 ** 31) - 1 }]) {
      expect((await send(body({ mode: "validate", issues: [issue("OPS", 96, over)] }))).status, JSON.stringify(over)).toBe(400);
    }
  });
});

describe("staying in its own project", () => {
  it("never writes into a project it didn't make", async () => {
    await prisma.project.create({ data: { orgId, name: "Native", key: "NATIVE" } });
    // The preview says so too, before anything is written.
    for (const mode of ["validate", "commit"]) {
      const r = await send(body({ mode, project: { key: "NATIVE", name: "x", teamScopedAccess: false }, team: { ...body().team, id: "other-team" }, issues }));
      expect(r.status, mode).toBe(409);
    }
  });

  it("stops when the request and the project disagree on who can see it, either way, and no label name gets out", async () => {
    // Asked for an org-visible import, a members-only project must not have its
    // label names put in the catalogue the whole org reads.
    const labelled = [issue("OPS", 90, { labels: [{ name: "Secret plan" }] })];
    for (const mode of ["validate", "commit"]) {
      const r = await send(body({ mode, project: { key: KEY, name: "x", teamScopedAccess: false }, issues: labelled }));
      expect(r.status, mode).toBe(409);
    }
    await prisma.project.updateMany({ where: { orgId, key: KEY }, data: { teamScopedAccess: false } });
    expect((await send(body({ issues: labelled }))).status).toBe(409);
    await prisma.project.updateMany({ where: { orgId, key: KEY }, data: { teamScopedAccess: true } });
    expect(await prisma.label.count({ where: { orgId } })).toBe(0);
  });

  it("puts labels in the project's field even if that field was removed", async () => {
    const field = `linear_labels_${KEY.toLowerCase()}`;
    await prisma.customField.deleteMany({ where: { orgId, key: field } });
    const extra = issue("OPS", 91, { labels: [{ name: "Secret plan" }] });
    await ok(body({ issues: [extra] }));
    expect((await item(extra.id)).customFields).toMatchObject({ [field]: "Secret plan" });
    expect(await prisma.customField.count({ where: { orgId, key: field } })).toBe(1);
  });

  it("never links across projects, so a reader of one can't see a title in the other", async () => {
    // A second, org-visible team whose issue relates to the members-only one.
    const open = issue("SEC", 1, {
      labels: [{ name: "Guard" }], parent: { id: first.id, identifier: "OPS-12" },
      relations: [{ id: "x1", type: "related", relatedIssue: { id: first.id, identifier: "OPS-12" } }],
    });
    const sec = { project: { key: `S${KEY}`.slice(0, 10), name: "Linear: Sec", teamScopedAccess: false }, team: { id: `sec-${stamp}`, key: "SEC", states, members: [] } };
    await ok(body({ ...sec, issues: [open] }));
    expect((await ok(body({ ...sec, step: "relations", issues: [open] }))).relations).toEqual({ parentsSet: 0, linksCreated: 0, otherProject: 2 });
    const row = await item(open.id);
    expect(row.parentId).toBeNull();
    expect(row.tags).toEqual(["Guard"]);
    expect(row.description).toContain("Parent (in Linear): OPS-12");

    h.ctx = as(outsider, "MEMBER");
    const params = { orgId, projectId: row.projectId, itemId: row.id };
    const seen = [
      await (await listLinks(new NextRequest("http://localhost/x"), { params: Promise.resolve(params) })).text(),
      await (await readItem(new NextRequest("http://localhost/x"), { params: Promise.resolve(params) })).text(),
    ].join("\n");
    expect(seen).toContain("OPS-12");
    expect(seen).not.toContain("Repaint the hull");
  });

  it("audits every committed run", async () => {
    const rows = await prisma.auditLog.findMany({ where: { orgId, action: "project.linear_imported" } });
    expect(rows.length).toBeGreaterThan(5);
    expect(JSON.stringify(rows.map((r) => r.metadata))).not.toContain("Repaint");
  });
});
