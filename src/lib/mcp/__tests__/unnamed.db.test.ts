// @vitest-environment node
//
// Nobody is asked to agree to what they can't be told. Every tool that waits for
// a yes, with each name it shows made of characters nobody can see, on the page
// an app's request opens and in the assistant's own confirmation: no Approve, no
// Confirm. Each is first drawn with its name there, so the blank is what does it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import { createTestSession } from "@/lib/testing/sessions";

process.env.SSO_VAULT_KEY ??= randomBytes(32).toString("base64");
const h = vi.hoisted(() => ({ cookie: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(h.cookie ? { cookie: `session=${h.cookie}` } : {}),
  cookies: async () => ({ get: (name: string) => (name === "session" && h.cookie ? { name, value: h.cookie } : undefined) }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

import { ProposalActionsContext, ProposalControls } from "@/components/assistant/proposal-controls";
import { ApprovalCard } from "@/components/oauth/approval-card";
import { CLICK_CONFIRM_TOOLS } from "@/lib/ai/confirm-class";
import { confirmationGate, type GateInput } from "@/lib/ai/confirmation";
import { confirmationViews } from "@/lib/ai/confirmation-view";
import type { ConfirmationViewDto } from "@/lib/assistant/tool-status";
import { grantContext } from "@/lib/auth/oauth/grants.server";
import type { AuthContext } from "@/lib/rbac/check";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { answer, approvalView, propose } from "../approvals.server";
import { MCP_TOOLS, toolDefinition } from "../catalog";
import { ALL, world } from "./harness";

const BLANK = "\u200B\u2060\u3164";
let w: Awaited<ReturnType<typeof world>>;
let me: { id: string }, pal: { id: string }, typeId: string, auth: AuthContext, conversationId: string;
let n = 0;

beforeAll(async () => {
  w = await world();
  [me, pal] = [await w.person("OWNER"), await w.person("MEMBER")];
  h.cookie = await createTestSession({ userId: me.id });
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  auth = { ...(await loadEffectivePermissions(w.org.id, me.id))!, orgId: w.org.id, userId: me.id } as AuthContext;
  conversationId = (await prisma.assistantConversation.create({ data: { orgId: w.org.id, userId: me.id } })).id;
});
afterAll(() => w.cleanup());

/** A project of its own for each case, with everything in it named. */
async function scene() {
  const p = await w.project(`UN${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n++ % 26))}`);
  const org = { orgId: w.org.id }, inP = { ...org, projectId: p.id };
  const item = (title: string) => createFixtureWorkItem({ ...inP, title, columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  const sprint = await prisma.interval.create({ data: { ...inP, number: 1, name: "Sprint", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
  const retro = await prisma.board.create({ data: { ...inP, name: "Retro", type: "SPRINT_REVIEW" } });
  return {
    p, org, inP, item, sprint,
    team: await prisma.team.create({ data: { ...inP, name: "Crew" } }),
    ceremony: await prisma.sprintCeremony.create({ data: { ...org, boardId: retro.id, intervalId: sprint.id, kind: "REVIEW" } }),
    blankProject: () => prisma.project.update({ where: { id: p.id }, data: { name: BLANK } }),
  };
}
type Scene = Awaited<ReturnType<typeof scene>>;
/** The call, and how to blank each name either surface shows for it. */
type Case = { args: Record<string, unknown>; blanks: Record<string, () => Promise<unknown>> };

const CASES: Record<string, (s: Scene) => Promise<Case>> = {
  delete_work_item: async (s) => {
    const { id } = await s.item("Thing");
    return { args: { itemId: id }, blanks: { title: () => prisma.workItem.update({ where: { id }, data: { title: BLANK } }), project: s.blankProject } };
  },
  bulk_update_work_items: async (s) => {
    const { id } = await s.item("Thing");
    return {
      args: { ids: [id], status: "done", intervalId: s.sprint.id },
      blanks: {
        title: () => prisma.workItem.update({ where: { id }, data: { title: BLANK } }), project: s.blankProject,
        sprint: () => prisma.interval.update({ where: { id: s.sprint.id }, data: { name: BLANK } }),
        status: () => prisma.workflowStatus.updateMany({ where: { projectId: s.p.id, key: "done" }, data: { name: BLANK } }),
      },
    };
  },
  unlink_items: async (s) => {
    const [a, b] = [await s.item("From"), await s.item("To")];
    const l = await prisma.workItemLink.create({ data: { ...s.org, sourceItemId: a.id, targetItemId: b.id, type: "RELATES" } });
    const blank = (id: string) => () => prisma.workItem.update({ where: { id }, data: { title: BLANK } });
    return { args: { projectId: s.p.id, linkId: l.id }, blanks: { from: blank(a.id), to: blank(b.id), project: s.blankProject } };
  },
  delete_comment: async (s) => {
    const c = await prisma.comment.create({ data: { ...s.org, workItemId: (await s.item("Thing")).id, authorId: me.id, content: "Said" } });
    return { args: { commentId: c.id }, blanks: { text: () => prisma.comment.update({ where: { id: c.id }, data: { content: BLANK } }), project: s.blankProject } };
  },
  delete_objective: async (s) => {
    const o = await prisma.objective.create({ data: { ...s.inP, title: "Aim" } });
    return { args: { objectiveId: o.id }, blanks: { title: () => prisma.objective.update({ where: { id: o.id }, data: { title: BLANK } }), project: s.blankProject } };
  },
  delete_milestone: async (s) => {
    const m = await prisma.milestone.create({ data: { ...s.inP, title: "Gate", dueDate: new Date("2027-02-01") } });
    return { args: { projectId: s.p.id, milestoneId: m.id }, blanks: { title: () => prisma.milestone.update({ where: { id: m.id }, data: { title: BLANK } }), project: s.blankProject } };
  },
  delete_board: async (s) => {
    const b = await prisma.board.create({ data: { ...s.inP, name: "Spare", type: "KANBAN" } });
    return { args: { projectId: s.p.id, boardId: b.id }, blanks: { name: () => prisma.board.update({ where: { id: b.id }, data: { name: BLANK } }), project: s.blankProject } };
  },
  delete_saved_view: async (s) => {
    const v = await prisma.savedView.create({ data: { ...s.org, ownerId: me.id, name: `Filter ${n}` } });
    return { args: { viewId: v.id }, blanks: { name: () => prisma.savedView.update({ where: { id: v.id }, data: { name: BLANK + "\u200B".repeat(n) } }) } };
  },
  share_saved_view: async (s) => {
    const v = await prisma.savedView.create({ data: { ...s.org, ownerId: me.id, name: `To share ${n}` } });
    return {
      args: { viewId: v.id, visibility: "TEAM", teamId: s.team.id },
      blanks: { name: () => prisma.savedView.update({ where: { id: v.id }, data: { name: BLANK + "\u2060".repeat(n) } }), team: () => prisma.team.update({ where: { id: s.team.id }, data: { name: BLANK } }), "team's project": s.blankProject },
    };
  },
  delete_meeting: async (s) => {
    const m = await prisma.syncMeeting.create({ data: { ...s.inP, title: "Alone", meetingDate: new Date("2027-01-05"), createdById: me.id } });
    return { args: { meetingId: m.id }, blanks: { title: () => prisma.syncMeeting.update({ where: { id: m.id }, data: { title: BLANK } }), project: s.blankProject } };
  },
  ...Object.fromEntries((["delete_note", "share_note"] as const).map((tool) => [tool, async (s: Scene) => {
    const x = await prisma.note.create({ data: { ...s.org, authorId: me.id, title: "Jotting", visibility: "PRIVATE" } });
    return { args: { noteId: x.id, ...(tool === "share_note" && { visibility: "ORG" }) }, blanks: { title: () => prisma.note.update({ where: { id: x.id }, data: { title: BLANK } }) } };
  }])),
  close_ceremony: async (s) => ({
    args: { projectId: s.p.id, intervalId: s.sprint.id, ceremonyId: s.ceremony.id },
    blanks: { sprint: () => prisma.interval.update({ where: { id: s.sprint.id }, data: { name: BLANK } }), project: s.blankProject },
  }),
  delete_ceremony_note: async (s) => {
    const x = await prisma.retroNote.create({ data: { ceremonyId: s.ceremony.id, columnKey: "well", text: "Went well", authorId: me.id } });
    return { args: { projectId: s.p.id, intervalId: s.sprint.id, noteId: x.id }, blanks: { text: () => prisma.retroNote.update({ where: { id: x.id }, data: { text: BLANK } }), project: s.blankProject } };
  },
  delete_ceremony_action: async (s) => {
    const x = await prisma.retroActionItem.create({ data: { ceremonyId: s.ceremony.id, text: "Do it" } });
    return { args: { projectId: s.p.id, intervalId: s.sprint.id, actionId: x.id }, blanks: { text: () => prisma.retroActionItem.update({ where: { id: x.id }, data: { text: BLANK } }), project: s.blankProject } };
  },
  // The person's own display name isn't among these: their sign-in address says who they are
  // (person-surfaces.db.test.ts), and no one chooses that.
  ...Object.fromEntries((["add_project_member", "remove_project_member"] as const).map((tool) => [tool, async (s: Scene) => ({
    args: { projectId: s.p.id, userId: pal.id }, blanks: { project: s.blankProject },
  })])),
  ...Object.fromEntries((["add_team_member", "remove_team_member"] as const).map((tool) => [tool, async (s: Scene) => ({
    args: { projectId: s.p.id, teamId: s.team.id, userId: pal.id },
    blanks: { team: () => prisma.team.update({ where: { id: s.team.id }, data: { name: BLANK } }), project: s.blankProject },
  })])),
};
/** Confirmable in chat, and acting on nothing with a name in Cosmos: an address, or another service's own words, shown whole. */
const NAMES_NOTHING_HERE = ["nango_proxy_write", "send_email"];

const byApp = new Set(MCP_TOOLS.filter((t) => t.approval).map((t) => t.name));

/** The page an app's request opens: whether it offers Approve, and what the server says to one. */
async function page(tool: string, args: Record<string, unknown>) {
  const g = await grantContext((await w.token(me.id, ALL)).grantId);
  if (g.refusal !== null) throw new Error(g.refusal);
  const asked = await propose({ ctx: g.ctx, access: g.access, credential: { kind: "oauth", id: g.grant.id, client: "spec" } }, MCP_TOOLS.find((t) => t.name === tool)!, args, "https://cosmos.test");
  expect(asked.isError, JSON.stringify(asked.value)).toBe(false);
  const { actionId } = asked.value as { actionId: string };
  return async () => {
    const view = (await approvalView(me, actionId))!;
    return { offered: renderToStaticMarkup(createElement(ApprovalCard, { view })).includes(">Approve<"), refused: async () => (await answer(me, actionId, "approve", view.seen)).outcome === "failed" };
  };
}

/** The assistant's confirmation: whether it offers Confirm, and what the server says to a yes. */
async function chip(tool: string, args: Record<string, unknown>) {
  const input = async (a: Record<string, unknown>): Promise<GateInput> => {
    const said = await prisma.assistantMessage.create({ data: { conversationId, role: "USER", content: "go on" } });
    return {
      channel: { conversationId, runMessage: { id: said.id, createdAt: said.createdAt } }, orgId: w.org.id, userId: me.id, toolName: tool, args: a, execInput: a,
      ctx: { orgId: w.org.id, userId: me.id, auth }, targets: toolDefinition(tool)!.confirmTargets,
    };
  };
  const proposed = await confirmationGate(await input(args));
  if (proposed.kind !== "notice" || !proposed.created) throw new Error(JSON.stringify(proposed));
  const id = proposed.created.confirmationId;
  return async () => {
    const [view] = (await confirmationViews({ orgId: w.org.id, userId: me.id, conversationId, auth, ids: [id] })) as ConfirmationViewDto[];
    const html = renderToStaticMarkup(createElement(
      ProposalActionsContext.Provider, { value: { views: { [id]: view }, onConfirm: () => undefined, onCancel: () => undefined, disabled: false } },
      createElement(ProposalControls, { proposal: { confirmationId: id, expiresAt: view.expiresAt!, clickable: true }, toolName: tool }),
    ));
    return { offered: html.includes('aria-label="Confirm '), refused: async () => (await confirmationGate(await input({ ...args, confirmationToken: proposed.forModel.confirmationToken }))).kind === "notice" };
  };
}

it("has a case for every tool that waits for a yes, in either place", () => {
  expect(Object.keys(CASES).sort()).toEqual([...new Set([...byApp, ...[...CLICK_CONFIRM_TOOLS].filter((t) => !NAMES_NOTHING_HERE.includes(t))])].sort());
});

it.each(Object.keys(CASES))("%s: with any name it shows made of nothing, there is no agreeing to it", async (tool) => {
  const fields = Object.keys((await CASES[tool](await scene())).blanks);
  for (const field of fields) {
    const s = await scene();
    if (/^remove_(project|team)_member$/.test(tool)) {
      const om = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.org.id, userId: pal.id } });
      const pm = await prisma.projectMember.create({ data: { projectId: s.p.id, orgMemberId: om.id } });
      if (tool === "remove_team_member") await prisma.teamMember.create({ data: { teamId: s.team.id, projectMemberId: pm.id } });
    }
    const { args, blanks } = await CASES[tool](s);
    const surfaces = [
      ...(byApp.has(tool) ? [["the approval page", await page(tool, args)] as const] : []),
      ...(CLICK_CONFIRM_TOOLS.has(tool) ? [["the assistant's confirmation", await chip(tool, args)] as const] : []),
    ];
    for (const [where, look] of surfaces) expect((await look()).offered, `${where}, named`).toBe(true);
    await blanks[field]();
    for (const [where, look] of surfaces) {
      const { offered, refused } = await look();
      expect(offered, `${where}: ${field}`).toBe(false);
      expect(await refused(), `${where}: ${field}, a yes sent anyway`).toBe(true);
    }
  }
}, 60_000);
