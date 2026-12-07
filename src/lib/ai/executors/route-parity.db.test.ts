// @vitest-environment node
//
// Cosmo's tools against the app's own routes and read rules, for the SAME real
// actor, in a real database (e2e DB). Each case is a rule the route already
// applies; the tool must answer the same way.
//
// `restricted` carries access rules (over a contact's owner, a meeting's
// creator, one project's OKRs, sprints and work items); `control` holds the
// same bits with no rules, so every refusal is shown to come from the rule.
//
// Own org and own users; the seeded ones are never touched.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";

const { getAuthContext } = vi.hoisted(() => ({ getAuthContext: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: vi.fn().mockResolvedValue(undefined) }));

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { Permission, maskToDb } from "@/lib/rbac/permissions";
import type { ToolContext } from "./_ctx";
import { updateCrmContact } from "./crm";
import { deleteMeeting, updateMeeting } from "./meetings";
import { deleteComment, listComments } from "./comments";
import { createWorkItem } from "./work-items";
import { listObjectives } from "./okrs";
import { logTime } from "./time";
import { executeTool } from "@/lib/ai/tool-executor";
import { narrowAuthToPolicyProjects } from "@/lib/ai/policy/project-scope";
import { PUT as crmPut } from "@/app/api/v1/orgs/[orgId]/crm/contacts/[contactId]/route";
import { DELETE as meetingDelete, PUT as meetingPut } from "@/app/api/v1/orgs/[orgId]/meetings/[meetingId]/route";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const userIds: string[] = [];
const orgIds: string[] = [];
let orgId = "";
let restricted: ToolContext;
let control: ToolContext;
let otherId = "";
/** Open to all; the meeting, comment and work-item cases live here. */
let p1 = "";
/** The project whose OKRs and sprints `restricted` is denied. */
let p2 = "";
/** The project whose work items `restricted` is denied (sprints allowed). */
let p3 = "";
let typeId = "";

type Handler = (r: NextRequest, c: unknown) => Promise<Response>;
async function callRoute(handler: unknown, method: string, actor: ToolContext, params: Record<string, string>, body?: object) {
  getAuthContext.mockResolvedValue(actor.auth);
  const res = await (handler as Handler)(
    new NextRequest("http://localhost/x", {
      method,
      ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    }),
    { params: Promise.resolve({ orgId, ...params }) },
  );
  return res.status;
}

const meetingBy = async (createdById: string, projectId: string | null) =>
  (await prisma.syncMeeting.create({ data: { orgId, projectId, meetingDate: new Date(), createdById, title: "Original" } })).id;
const meetingTitle = async (id: string) => (await prisma.syncMeeting.findUnique({ where: { id } }))?.title ?? null;

let ticket = 0;
const workItem = (projectId: string, data: Record<string, unknown> = {}) =>
  prisma.workItem.create({
    data: {
      orgId, projectId, workItemTypeId: typeId, createdById: otherId, title: "item", description: "",
      columnKey: "todo", ticketNumber: ++ticket, ...data,
    },
  });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `rp ${stamp}`, slug: `rp-${stamp}` } })).id;
  orgIds.push(orgId);
  const project = async (key: string) => {
    const p = await prisma.project.create({ data: { orgId, name: key, key: `${key}${stamp.slice(-4)}`.toUpperCase() } });
    await ensureFixtureStatuses(p.id, ["todo"]);
    return p.id;
  };
  p1 = await project("PA");
  p2 = await project("PB");
  p3 = await project("PC");
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;

  const user = async (name: string) => {
    const u = await prisma.user.create({ data: { email: `${name}-${stamp}@example.com`, displayName: name } });
    userIds.push(u.id);
    return u.id;
  };
  otherId = await user("other");
  await prisma.orgMember.create({ data: { orgId, userId: otherId, role: "MEMBER" } });

  // The bits every case needs, on top of MEMBER, for both actors.
  const extra = maskToDb(Permission.CRM_UPDATE | Permission.MEETING_UPDATE | Permission.MEETING_DELETE);
  const member = async (name: string, rules?: object[]) => {
    const id = await user(name);
    await prisma.orgMember.create({
      data: { orgId, userId: id, role: "MEMBER", permissions: extra, ...(rules ? { abacRules: rules } : {}) },
    });
    return memberToolCtx(orgId, id);
  };
  restricted = await member("restricted", [
    { effect: "deny", actions: ["CRM_UPDATE"], conditions: [{ attr: "ownerId", op: "eq", value: otherId }] },
    { effect: "deny", actions: ["MEETING_UPDATE", "MEETING_DELETE"], conditions: [{ attr: "createdById", op: "eq", value: otherId }] },
    { effect: "deny", actions: ["OKR_READ", "SPRINT_READ"], conditions: [{ attr: "projectId", op: "eq", value: p2 }] },
    { effect: "deny", actions: ["ITEM_READ"], conditions: [{ attr: "projectId", op: "eq", value: p3 }] },
  ]);
  control = await member("control");
}, 120_000);

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

describe("Cosmo's tools follow the app's routes for the same actor", () => {
  it("the fixture is what it claims: both hold the bits, one carries the rules", () => {
    expect(restricted.auth!.abacRules).toHaveLength(4);
    expect(control.auth!.abacRules).toHaveLength(0);
    const bits = [
      Permission.CRM_UPDATE, Permission.MEETING_UPDATE, Permission.MEETING_DELETE, Permission.OKR_READ,
      Permission.SPRINT_READ, Permission.ITEM_READ, Permission.ITEM_CREATE, Permission.COMMENT_READ,
      Permission.COMMENT_CREATE, Permission.TIME_CREATE,
    ];
    for (const who of [restricted, control]) {
      for (const bit of bits) expect(who.auth!.permissions & bit).toBe(bit);
    }
  });

  describe("update_crm_contact asks the contact's owner, as PUT /crm/contacts/{id}", () => {
    it("route and tool both refuse the restricted member a contact the other member owns", async () => {
      const c = await prisma.crmContact.create({ data: { orgId, name: "Original", ownerId: otherId } });
      expect(await callRoute(crmPut, "PUT", restricted, { contactId: c.id }, { name: "by route" })).toBe(403);
      expect(await updateCrmContact({ contactId: c.id, name: "by Cosmo" }, restricted)).toEqual({ error: "Access denied by policy" });
      expect((await prisma.crmContact.findUniqueOrThrow({ where: { id: c.id } })).name).toBe("Original");
    });

    it("the control updates the same kind of contact through both", async () => {
      const c = await prisma.crmContact.create({ data: { orgId, name: "Original", ownerId: otherId } });
      expect(await updateCrmContact({ contactId: c.id, name: "by Cosmo" }, control)).toMatchObject({ updated: true });
      expect((await prisma.crmContact.findUniqueOrThrow({ where: { id: c.id } })).name).toBe("by Cosmo");
    });
  });

  describe("update/delete_meeting ask the meeting's creator, as the meeting routes", () => {
    for (const where of ["no project", "a project"] as const) {
      const projectOf = () => (where === "no project" ? null : p1);

      it(`a meeting on ${where} by the other member: route and tool refuse the restricted member`, async () => {
        const m = await meetingBy(otherId, projectOf());
        expect(await callRoute(meetingPut, "PUT", restricted, { meetingId: m }, { title: "by route" })).toBe(403);
        expect(await updateMeeting({ meetingId: m, title: "by Cosmo" }, restricted)).toEqual({ error: "Access denied by policy" });
        expect(await meetingTitle(m)).toBe("Original");

        expect(await callRoute(meetingDelete, "DELETE", restricted, { meetingId: m })).toBe(403);
        expect(await deleteMeeting({ meetingId: m }, restricted)).toEqual({ error: "Access denied by policy" });
        expect(await meetingTitle(m)).toBe("Original");
      });

      it(`a meeting on ${where} by the restricted member: route and tool let them edit and delete it`, async () => {
        const viaRoute = await meetingBy(restricted.userId, projectOf());
        expect(await callRoute(meetingPut, "PUT", restricted, { meetingId: viaRoute }, { title: "by route" })).toBe(200);

        const m = await meetingBy(restricted.userId, projectOf());
        expect(await updateMeeting({ meetingId: m, title: "by Cosmo" }, restricted)).toMatchObject({ updated: true });
        expect(await meetingTitle(m)).toBe("by Cosmo");
        expect(await deleteMeeting({ meetingId: m }, restricted)).toMatchObject({ deleted: true });
        expect(await meetingTitle(m)).toBeNull();
      });
    }

    it("a meeting on a team-only project the caller is not on reads as missing, and is left alone", async () => {
      const hidden = (await prisma.project.create({
        data: { orgId, name: "Hidden", key: `PH${stamp.slice(-4)}`.toUpperCase(), teamScopedAccess: true },
      })).id;
      const m = await meetingBy(control.userId, hidden);
      expect(await updateMeeting({ meetingId: m, title: "by Cosmo" }, control)).toEqual({ error: "Meeting not found" });
      expect(await deleteMeeting({ meetingId: m }, control)).toEqual({ error: "Meeting not found" });
      expect(await meetingTitle(m)).toBe("Original");
    });

    it("a Cosmo limited to some projects can't change a meeting with no project, as a project-limited key can't", async () => {
      // Intended: a project allowlist acts like an API key's project scope, and
      // the meeting routes refuse such a key a meeting outside its projects.
      const limited: ToolContext = { ...control, auth: narrowAuthToPolicyProjects(control.auth, [p1]) };
      const m = await meetingBy(control.userId, null);
      expect(await updateMeeting({ meetingId: m, title: "by Cosmo" }, limited)).toEqual({ error: "Access denied by policy" });
      expect(await deleteMeeting({ meetingId: m }, limited)).toEqual({ error: "Access denied by policy" });
      expect(await meetingTitle(m)).toBe("Original");
      // The same caller without the limit may.
      expect(await updateMeeting({ meetingId: m, title: "by Cosmo" }, control)).toMatchObject({ updated: true });
    });

    it("the control edits a meeting the other member created", async () => {
      const m = await meetingBy(otherId, null);
      expect(await updateMeeting({ meetingId: m, title: "by Cosmo" }, control)).toMatchObject({ updated: true });
    });
  });

  describe("comments", () => {
    it("list_comments returns only what the work-item route returns: no hidden or deleted comments", async () => {
      const wi = await workItem(p1);
      await prisma.comment.create({ data: { orgId, authorId: otherId, workItemId: wi.id, content: "VISIBLE" } });
      await prisma.comment.create({ data: { orgId, authorId: otherId, workItemId: wi.id, content: "MODERATED", hiddenAt: new Date() } });
      await prisma.comment.create({ data: { orgId, authorId: otherId, workItemId: wi.id, content: "REMOVED", deletedAt: new Date() } });
      await prisma.comment.create({ data: { orgId, authorId: otherId, workItemId: wi.id, content: "STAFF", visibility: "INTERNAL" } });
      const out = (await listComments({ workItemId: wi.id }, control)) as { comments: { content: string }[] };
      expect(out.comments.map((c) => c.content)).toEqual(["VISIBLE"]);
    });

    it("delete_comment refuses a comment that is not on a work item, and leaves it", async () => {
      const c = await prisma.comment.create({
        data: { orgId, authorId: control.userId, subjectType: "feedback", subjectId: crypto.randomUUID(), content: "mine" },
      });
      const out = (await deleteComment({ commentId: c.id }, control)) as { error?: string };
      expect(out.error).toMatch(/work-item comments only/);
      expect(await prisma.comment.count({ where: { id: c.id } })).toBe(1);
    });

    it("delete_comment still deletes the caller's own work-item comment", async () => {
      const wi = await workItem(p1);
      const c = await prisma.comment.create({ data: { orgId, authorId: control.userId, workItemId: wi.id, content: "mine" } });
      expect(await deleteComment({ commentId: c.id }, control)).toMatchObject({ deleted: true });
    });
  });

  describe("create_work_item takes only this org's types or shared ones", () => {
    it("a type id from another org is refused and nothing is created", async () => {
      const foreignOrg = await prisma.organization.create({ data: { name: `rpf ${stamp}`, slug: `rpf-${stamp}` } });
      orgIds.push(foreignOrg.id);
      const foreignType = await prisma.workItemType.create({ data: { orgId: foreignOrg.id, key: `x-${stamp}`, name: "Theirs" } });
      const out = (await createWorkItem({ projectId: p1, title: "planted", type: foreignType.id }, control)) as { error?: string };
      expect(out.error).toBeDefined();
      expect(await prisma.workItem.count({ where: { workItemTypeId: foreignType.id } })).toBe(0);
    });

    it("this org's own type id still works", async () => {
      const out = await createWorkItem({ projectId: p1, title: "ours", type: typeId }, control);
      expect(out).toMatchObject({ created: true });
    });
  });

  describe("cross-project lists ask their own action", () => {
    beforeAll(async () => {
      for (const [projectId, title] of [[p1, "obj-1"], [p2, "obj-2"]] as const) {
        await prisma.objective.create({ data: { orgId, projectId, title, status: "ACTIVE" } });
      }
      let n = 0;
      for (const [projectId, name] of [[p1, "int-1"], [p2, "int-2"]] as const) {
        await prisma.interval.create({
          data: { orgId, projectId, name, number: ++n, startDate: new Date("2026-01-01"), endDate: new Date("2026-01-14") },
        });
      }
    });

    const objectiveTitles = async (who: ToolContext) =>
      (((await listObjectives({}, who)) as { objectives: { title: string }[] }).objectives).map((o) => o.title).sort();
    const intervalNames = async (who: ToolContext) =>
      (((await executeTool("query_intervals", {}, who)) as { intervals: { name: string }[] }).intervals)
        .map((i) => i.name).filter((n) => n.startsWith("int-")).sort();

    it("list_objectives with no project drops the project whose OKRs are denied", async () => {
      expect(await objectiveTitles(control)).toEqual(["obj-1", "obj-2"]);
      expect(await objectiveTitles(restricted)).toEqual(["obj-1"]);
    });

    it("query_intervals with no project drops the project whose sprints are denied", async () => {
      expect(await intervalNames(control)).toEqual(["int-1", "int-2"]);
      expect(await intervalNames(restricted)).toEqual(["int-1"]);
    });
  });

  describe("generate_interval_brief gives item titles only to a caller who may read the items", () => {
    let intervalId = "";
    beforeAll(async () => {
      const start = new Date(Date.now() - 7 * 86400000);
      const end = new Date(Date.now() + 7 * 86400000);
      intervalId = (await prisma.interval.create({
        data: { orgId, projectId: p3, name: "brief", number: 1, status: "ACTIVE", startDate: start, endDate: end },
      })).id;
      await workItem(p3, { intervalId, title: "SECRET-OVERDUE", dueDate: new Date(Date.now() - 86400000) });
    });

    it("the control sees the overdue item's title", async () => {
      const out = JSON.stringify(await executeTool("generate_interval_brief", { projectId: p3, intervalId }, control));
      expect(out).toContain("SECRET-OVERDUE");
    });

    it("a caller denied the project's work items gets the counts but no titles", async () => {
      const out = (await executeTool("generate_interval_brief", { projectId: p3, intervalId }, restricted)) as Record<string, unknown>;
      expect(out.error).toBeUndefined();
      expect(out.progress).toMatchObject({ totalItems: 1 });
      expect(JSON.stringify(out)).not.toContain("SECRET-OVERDUE");
      expect(out.overdueItems).toEqual([]);
      expect(out.overdueCount).toBe(1);
    });
  });

  it("log_time files the entry under its pay period, as POST /time-entries does", async () => {
    const out = (await logTime({ date: "2026-12-02", hours: 1 }, control)) as { id: string };
    const entry = await prisma.timeEntry.findUniqueOrThrow({ where: { id: out.id }, select: { timesheetId: true } });
    expect(entry.timesheetId).not.toBeNull();
    const sheet = await prisma.timesheet.findUniqueOrThrow({ where: { id: entry.timesheetId! } });
    expect(sheet.userId).toBe(control.userId);
    expect(sheet.periodStart.toISOString().slice(0, 10)).toBe("2026-11-30");
  });

  it("log_time files a date-time with an offset under the week of the day it stores", async () => {
    // Sunday 23:30 at UTC-5 is Monday 04:30 UTC: the entry is stored on Monday
    // 2026-11-30, so it belongs to the week starting that Monday, not the week before.
    const out = (await logTime({ date: "2026-11-29T23:30:00-05:00", hours: 1 }, control)) as { id: string };
    const entry = await prisma.timeEntry.findUniqueOrThrow({
      where: { id: out.id },
      select: { date: true, timesheet: { select: { periodStart: true } } },
    });
    expect(entry.date.toISOString().slice(0, 10)).toBe("2026-11-30");
    expect(entry.timesheet!.periodStart.toISOString().slice(0, 10)).toBe("2026-11-30");
  });

  it("log_time refuses a date it can't read, and writes nothing", async () => {
    const before = await prisma.timeEntry.count({ where: { orgId } });
    expect(await logTime({ date: "next tuesday-ish", hours: 1 }, control)).toEqual({
      error: "date must be a calendar date (YYYY-MM-DD) or an ISO date-time.",
    });
    expect(await prisma.timeEntry.count({ where: { orgId } })).toBe(before);
  });
});
