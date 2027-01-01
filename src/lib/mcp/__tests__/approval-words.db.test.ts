// @vitest-environment node
//
// The approval page's words against what approving does. For every tool, each
// spelling its executor takes of each argument: the words are read from the
// page, the request is approved, and what the page should have said is worked
// out from the database afterwards.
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
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidateTag: () => undefined }));

import { approvalWords } from "@/components/oauth/approval-words";
import { grantContext } from "@/lib/auth/oauth/grants.server";
import { answer, approvalView, propose } from "../approvals.server";
import type { McpSession } from "../auth.server";
import { MCP_TOOLS, toolDefinition } from "../catalog";
import { ALL, world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
let me: { id: string }, pal: { id: string; displayName: string; email: string }, p: { id: string }, sprint: { id: string }, typeId: string, team: { id: string }, retro: { id: string };
let palMember: string, ceremony: string;
const org = () => ({ orgId: w.org.id });
const up = (id: string) => id.toUpperCase();
const mixed = (id: string) => [...id].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join("");
const LABELS = ["keep", "old"];

const item = async () => {
  const i = await createFixtureWorkItem({ ...org(), projectId: p.id, title: "Thing", columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  await prisma.workItem.update({ where: { id: i.id }, data: { tags: LABELS, assigneeId: me.id, intervalId: sprint.id, priority: "MEDIUM" } });
  return i.id;
};
const personName = async (id: string) => {
  const u = await prisma.user.findUniqueOrThrow({ where: { id } });
  return [u.displayName, u.email] as const;
};

/** Runs after approval; the words the page must have used. */
type Case = { as: string; args: Record<string, unknown>; truth: () => Promise<string[]>; first?: () => Promise<unknown> };
type Make = () => Promise<Case[]>;

/** One bulk case per spelling, each on its own item. */
async function bulk(arg: string, spellings: unknown[], truth: (i: NonNullable<Awaited<ReturnType<typeof read>>>) => Promise<string[]>): Promise<Case[]> {
  return Promise.all(spellings.map(async (value) => {
    const id = await item();
    return { as: `${arg} ${JSON.stringify(value)}`, args: { ids: [id], [arg]: value }, truth: async () => truth((await read(id))!) };
  }));
}
const read = (id: string) => prisma.workItem.findUnique({ where: { id }, include: { interval: true } });
const quoted = (l: string[]) => l.map((x) => `“${x}”`).join(", ");
const gone = (count: () => Promise<number>, name: string) => async () => {
  expect(await count()).toBe(0);
  return [name, ...(["Jotting", "Filter"].includes(name) ? ["Not in a project"] : ["Project WRD (WRD)"])];
};
const both = (id: string) => [id, up(id), mixed(id)];
/** A fresh thing per spelling of its id. */
const each = async (arg: string, make: () => Promise<string>, rest: object, truth: (id: string) => () => Promise<string[]>): Promise<Case[]> =>
  Promise.all([(x: string) => x, up, mixed].map(async (spell) => {
    const id = await make();
    return { as: `${arg} ${spell === up ? "in capitals" : spell === mixed ? "in both" : "as it is"}`, args: { ...rest, [arg]: spell(id) }, truth: truth(id) };
  }));

const CASES: Record<string, Make> = {
  bulk_update_work_items: async () => [
    ...(await bulk("assigneeId", [pal.id, up(pal.id), mixed(pal.id), "me", "@me", " Self ", "MYSELF", "none", "None", " none ", ""], async (i) =>
      {
      if (!i.assigneeId) return ["Nobody is assigned"];
      const [name, email] = await personName(i.assigneeId);
      return [`Assigned to ${name}`, `Signs in as: ${email}`];
    })),
    ...(await bulk("intervalId", [sprint.id, up(sprint.id), mixed(sprint.id), "none", "NONE", ""], async (i) => [i.interval ? `Moved to ${i.interval.name}` : "Taken out of their sprint"])),
    ...(await bulk("status", ["in-progress", "In Progress", "IN PROGRESS", " in progress "], async (i) => {
      expect(i.columnKey).not.toBe("todo");
      const s = await prisma.workflowStatus.findFirstOrThrow({ where: { projectId: p.id, key: i.columnKey } });
      return [`Status becomes ${s.name}`];
    })),
    ...(await bulk("priority", ["CRITICAL", "HIGH", "LOW"], async (i) => [`Priority becomes ${i.priority.toLowerCase()}`])),
    ...(await bulk("addLabels", [["new"], [" new ", "new"], ["a, b"]], async (i) => [`Labels added: ${quoted(i.tags.filter((t) => !LABELS.includes(t)))}`])),
    ...(await bulk("removeLabels", [["old"], [" old ", "old"]], async (i) => [`Labels removed: ${quoted(LABELS.filter((t) => !i.tags.includes(t)))}`])),
    await (async (): Promise<Case> => {
      const id = await item();
      return {
        as: "a label both added and removed", args: { ids: [up(id)], addLabels: ["old", "fresh"], removeLabels: ["old"] },
        truth: async () => {
          expect((await read(id))!.tags.sort()).toEqual(["fresh", "keep"]);
          return ["Labels added: “fresh”", "Labels removed: “old”"];
        },
      };
    })(),
    await (async (): Promise<Case> => {
      const id = await item();
      const { ticketNumber } = (await read(id))!;
      return { as: "cql", args: { cql: `key = WRD-${ticketNumber}`, priority: "LOW" }, truth: async () => [`WRD-${ticketNumber} Thing`, `Priority becomes ${(await read(id))!.priority.toLowerCase()}`] };
    })(),
  ],
  delete_work_item: () => each("itemId", item, {}, (id) => gone(() => prisma.workItem.count({ where: { id } }), "Thing")),
  unlink_items: () => each("linkId", async () => (await prisma.workItemLink.create({ data: { ...org(), sourceItemId: await item(), targetItemId: await item(), type: "BLOCKS" } })).id,
    { projectId: up(p.id) }, (id) => gone(() => prisma.workItemLink.count({ where: { id } }), "blocks")),
  delete_comment: () => each("commentId", async () => (await prisma.comment.create({ data: { ...org(), workItemId: await item(), authorId: me.id, content: "Said so" } })).id, {},
    (id) => gone(() => prisma.comment.count({ where: { id, deletedAt: null } }), "Said so")),
  delete_objective: () => each("objectiveId", async () => (await prisma.objective.create({ data: { ...org(), projectId: p.id, title: "Aim" } })).id, {},
    (id) => gone(() => prisma.objective.count({ where: { id } }), "Aim")),
  delete_milestone: () => each("milestoneId", async () => (await prisma.milestone.create({ data: { ...org(), projectId: p.id, title: "Gate", dueDate: new Date("2027-02-01") } })).id,
    { projectId: up(p.id) }, (id) => gone(() => prisma.milestone.count({ where: { id } }), "Gate")),
  delete_board: () => each("boardId", async () => (await prisma.board.create({ data: { ...org(), projectId: p.id, name: "Spare", type: "KANBAN" } })).id,
    { projectId: up(p.id) }, (id) => gone(() => prisma.board.count({ where: { id } }), "Spare")),
  delete_saved_view: () => each("viewId", view, {}, (id) => gone(() => prisma.savedView.count({ where: { id } }), "Filter")),
  delete_meeting: () => each("meetingId", async () => (await prisma.syncMeeting.create({ data: { ...org(), projectId: p.id, title: "Alone", meetingDate: new Date("2027-01-05"), createdById: me.id } })).id, {},
    (id) => gone(() => prisma.syncMeeting.count({ where: { id } }), "Alone")),
  delete_note: () => each("noteId", note, {}, (id) => gone(() => prisma.note.count({ where: { id } }), "Jotting")),
  delete_ceremony_note: () => each("noteId", async () => (await prisma.retroNote.create({ data: { ceremonyId: ceremony, columnKey: "well", text: "Went well", authorId: me.id } })).id,
    { projectId: up(p.id), intervalId: up(sprint.id) }, (id) => gone(() => prisma.retroNote.count({ where: { id } }), "Went well")),
  delete_ceremony_action: () => each("actionId", async () => (await prisma.retroActionItem.create({ data: { ceremonyId: ceremony, text: "Do it" } })).id,
    { projectId: up(p.id), intervalId: up(sprint.id) }, (id) => gone(() => prisma.retroActionItem.count({ where: { id } }), "Do it")),
  share_note: async () => Promise.all((["PRIVATE", "PROJECT", "ORG"] as const).map(async (visibility) => {
    const id = await note();
    await prisma.note.update({ where: { id }, data: { visibility: visibility === "ORG" ? "PRIVATE" : "ORG" } });
    return {
      as: visibility, args: { noteId: up(id), visibility },
      // A PROJECT note belongs to no project, so everyone in the org reads it.
      truth: async () => [(await prisma.note.findUniqueOrThrow({ where: { id } })).visibility === "PRIVATE" ? "visible to only you" : "visible to everyone in the organization"],
    };
  })),
  share_saved_view: async () => Promise.all([
    { visibility: "PRIVATE" }, { visibility: "ORG" }, { visibility: "PROJECT", projectId: up(p.id) }, { visibility: "TEAM", teamId: up(team.id) },
    // Ids that the visibility makes mean nothing, and ones left out that the filter already has.
    { visibility: "PRIVATE", projectId: p.id, teamId: team.id }, { visibility: "TEAM", teamId: team.id, projectId: p.id }, { visibility: "PROJECT", kept: true },
  ].map(async ({ kept, ...args }: { visibility: string; projectId?: string; teamId?: string; kept?: boolean }) => {
    const id = await view();
    if (args.visibility === "PRIVATE") await prisma.savedView.update({ where: { id }, data: { visibility: "ORG" } });
    if (kept) await prisma.savedView.update({ where: { id }, data: { projectId: p.id } });
    return {
      as: JSON.stringify(args), args: { viewId: id, ...args },
      truth: async () => {
        const v = await prisma.savedView.findUniqueOrThrow({ where: { id }, include: { project: true, team: true } });
        const who = { PRIVATE: "its owner and co-editors", ORG: "everyone in the organization", PROJECT: "everyone who can open the project", TEAM: "the team" }[v.visibility as string]!;
        return [`visible to ${who}`, ...(v.project ? [`Project: ${v.project.name}`, `Project key: ${v.project.key}`] : ["!\nProject:"]), ...(v.team ? [`Team: ${v.team.name}`, "The team's project: Project WRD", "The team's project key: WRD"] : ["!Team:"])];
      },
    };
  })),
  // Each from nothing, then from every other role: what the page says of the change is part of it.
  add_project_member: async () => [undefined, "MANAGER", "LEAD", "MEMBER", "VIEWER"].flatMap((role) => [undefined, "MANAGER", "VIEWER"].filter((was) => was !== (role ?? "MEMBER")).map((was) => ({
    as: `role ${role} from ${was}`, args: { projectId: up(p.id), userId: up(pal.id), ...(role && { role }) },
    first: async () => {
      await prisma.projectMember.deleteMany({ where: { projectId: p.id, orgMemberId: palMember } });
      if (was) await prisma.projectMember.create({ data: { projectId: p.id, orgMemberId: palMember, role: was as "MANAGER" } });
    },
    truth: async () => [
      pal.displayName, pal.email, "Project WRD (WRD)",
      `Role: ${(await prisma.projectMember.findFirstOrThrow({ where: { projectId: p.id, orgMemberId: palMember } })).role.toLowerCase()}`,
      ...(was ? [`(now ${was.toLowerCase()})`, "Change this person's role"] : ["Put this person on", "!(now"]),
    ],
  }))),
  add_team_member: async () => [undefined, true, false].map((isLead) => ({
    as: `isLead ${isLead}`, args: { projectId: up(p.id), teamId: up(team.id), userId: up(pal.id), ...(isLead !== undefined && { isLead }) },
    truth: async () => {
      const on = await prisma.teamMember.findFirstOrThrow({ where: { teamId: team.id } });
      await prisma.teamMember.delete({ where: { id: on.id } });
      return [pal.displayName, pal.email, "Project WRD (WRD)", "Crew", on.isLead ? "As its lead" : "Not as its lead"];
    },
  })),
  remove_team_member: async () => both(pal.id).map((userId) => ({
    as: "either case", args: { projectId: p.id, teamId: team.id, userId },
    truth: gone(() => prisma.teamMember.count({ where: { teamId: team.id } }), pal.displayName),
  })),
  remove_project_member: async () => both(pal.id).map((userId) => ({
    as: "either case", args: { projectId: p.id, userId },
    truth: gone(() => prisma.projectMember.count({ where: { projectId: p.id, orgMemberId: palMember } }), pal.displayName),
  })),
};
const onProject = () => prisma.projectMember.upsert({
  where: { projectId_orgMemberId: { projectId: p.id, orgMemberId: palMember } }, update: {}, create: { projectId: p.id, orgMemberId: palMember },
});
/** What must be so before each case of a tool. */
const BEFORE: Record<string, () => Promise<unknown>> = {
  add_team_member: onProject, remove_project_member: onProject,
  remove_team_member: async () => prisma.teamMember.create({ data: { teamId: team.id, projectMemberId: (await onProject()).id } }),
};
const view = async () => (await prisma.savedView.create({ data: { ...org(), ownerId: me.id, name: `Filter ${Math.random()}` } })).id;
const note = async () => (await prisma.note.create({ data: { ...org(), authorId: me.id, title: "Jotting", visibility: "PRIVATE" } })).id;

/** A fresh grant, so neither the hourly cap nor the waiting cap is in the way. */
async function session(): Promise<McpSession> {
  const g = await grantContext((await w.token(me.id, ALL)).grantId);
  if (g.refusal !== null) throw new Error(g.refusal);
  return { ctx: g.ctx, access: g.access, credential: { kind: "oauth", id: g.grant.id, client: "spec" } };
}

beforeAll(async () => {
  w = await world();
  me = await w.person("OWNER");
  pal = await w.person("MEMBER");
  h.cookie = await createTestSession({ userId: me.id });
  p = await w.project("WRD");
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  sprint = await prisma.interval.create({ data: { ...org(), projectId: p.id, number: 1, name: "Sprint one", status: "ACTIVE", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
  team = await prisma.team.create({ data: { ...org(), projectId: p.id, name: "Crew" } });
  palMember = (await prisma.orgMember.findFirstOrThrow({ where: { ...org(), userId: pal.id } })).id;
  const mine = await prisma.orgMember.findFirstOrThrow({ where: { ...org(), userId: me.id } });
  await prisma.projectMember.create({ data: { projectId: p.id, orgMemberId: mine.id, role: "MANAGER" } });
  retro = await prisma.board.create({ data: { ...org(), projectId: p.id, name: "Retro", type: "SPRINT_REVIEW", columns: { create: [{ key: "well", name: "Well", sortOrder: 0 }] } } });
  ceremony = (await prisma.sprintCeremony.create({ data: { ...org(), boardId: retro.id, intervalId: sprint.id, kind: "REVIEW" } })).id;
});
afterAll(() => w.cleanup());

it.each(Object.keys(CASES))("%s: the page says what happens", async (name) => {
  const tool = MCP_TOOLS.find((t) => t.name === name)!;
  for (const c of await CASES[name]()) {
    await BEFORE[name]?.();
    await c.first?.();
    const asked = await propose(await session(), tool, c.args, "https://cosmos.test");
    expect(asked.isError, `${c.as}: ${JSON.stringify(asked.value)}`).toBe(false);
    const { actionId } = asked.value as { actionId: string };
    const v = (await approvalView(me, actionId))!;
    expect(v.problem, c.as).toBeNull();
    const words = approvalWords(v.tool, v.args, v.targetCount, v.names, v.facts);
    const page = [words.title, words.detail, ...words.changes, ...v.targets.flatMap((t) => [t.label, t.key && `${t.label} (${t.key})`, t.project === "none" ? "Not in a project" : t.project && `${t.project.name} (${t.project.key})`, t.person?.email])].join("\n");
    expect(await answer(me, actionId, "approve", v.seen), c.as).toMatchObject({ outcome: "done" });
    for (const t of await c.truth()) {
      if (t.startsWith("!")) expect(page, c.as).not.toContain(t.slice(1));
      else expect(page, c.as).toContain(t);
    }
  }
}, 60_000);

it("covers every tool that asks, and every argument each one takes", async () => {
  const asks = MCP_TOOLS.filter((t) => t.approval).map((t) => t.name);
  expect(Object.keys(CASES).sort()).toEqual([...asks].sort());
  for (const name of asks) {
    const used = new Set((await CASES[name]()).flatMap((c) => Object.keys(c.args)));
    const takes = Object.keys((toolDefinition(name)!.input_schema as { properties: object }).properties);
    expect(takes.filter((a) => !used.has(a)), name).toEqual([]);
  }
});

it("doesn't ask for what would change nothing", async () => {
  await BEFORE.remove_team_member();
  const r = await propose(await session(), MCP_TOOLS.find((t) => t.name === "add_team_member")!, { projectId: p.id, teamId: team.id, userId: pal.id, isLead: true }, "https://cosmos.test");
  expect(r).toMatchObject({ isError: true, value: { error: expect.stringContaining("already on the team") } });
});
