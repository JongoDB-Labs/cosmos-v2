// @vitest-environment node
//
// Whether text may leave is decided on the record it came from, found by the id
// beside it (lib/ai/whole-record.server.ts). So every read tool's real output is
// walked here: an object holding something a person wrote, with no id saying
// whose it is, fails. A new tool has no entry in ARGS and fails until it has one.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { executeTool } from "@/lib/ai/tool-executor";
import { recordsOf } from "@/lib/ai/whole-record.server";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import { MCP_TOOLS } from "../catalog";
import { world } from "./harness";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
const vector = vi.hoisted(() => Array.from({ length: 384 }, () => 0.05));
vi.mock("@/lib/rag/embed", async (orig) => ({ ...(await orig<object>()), embedText: async () => vector }));

/** On everything a person could have typed. */
const H = "~typed~";
let w: Awaited<ReturnType<typeof world>>;
let run: (name: string, args: Record<string, unknown>) => Promise<unknown>;
let ARGS: Record<string, Record<string, unknown>[]>;

/** Text with no id beside it, each looked at: what it is, and why that is all of it. */
const REVIEWED: Record<string, string> = {
  "get_ceremony.columns[]": "a column's name is the whole of it, and is checked as it leaves",
  "describe_cql.values[]": "a team, label or status: the name is the whole of it. Projects, sprints and tickets carry ids",
  "semantic_search": "the search words the caller sent",
  "get_board.baseline": "judged with the records its query names, which are told to the judge and never returned (NAMES_RECORDS)",
};

beforeAll(async () => {
  w = await world();
  const me = await w.person("OWNER");
  await prisma.user.update({ where: { id: me.id }, data: { displayName: `${H} me` } });
  const p = await w.project("WLK");
  await prisma.project.update({ where: { id: p.id }, data: { name: `${H} project`, description: `${H} d` } });
  const org = { orgId: w.org.id }, inP = { ...org, projectId: p.id }, text = { title: `${H} title`, description: `${H} description` };
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const item = async () => (await createFixtureWorkItem({ ...inP, ...text, columnKey: "todo", workItemTypeId: typeId, createdById: me.id })).id;
  const [a, b] = [await item(), await item()];
  const sprint = await prisma.interval.create({ data: { ...inP, number: 1, name: `${H} sprint`, goal: `${H} goal`, status: "ACTIVE", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
  const planned = await prisma.interval.create({ data: { ...inP, number: 2, name: `${H} next`, startDate: new Date("2027-01-16"), endDate: new Date("2027-01-30") } });
  await prisma.workItem.update({ where: { id: a }, data: { assigneeId: me.id, intervalId: sprint.id, parentId: b, tags: [`${H} tag`] } });
  await prisma.label.create({ data: { ...org, name: `${H} label` } });
  await prisma.workItemLink.create({ data: { ...org, sourceItemId: a, targetItemId: b, type: "RELATES" } });
  await prisma.comment.create({ data: { ...org, workItemId: a, authorId: me.id, content: `${H} comment` } });
  const member = await prisma.orgMember.findFirstOrThrow({ where: { ...org, userId: me.id } });
  const pm = await prisma.projectMember.create({ data: { projectId: p.id, orgMemberId: member.id } });
  const team = await prisma.team.create({ data: { ...inP, name: `${H} team` } });
  await prisma.teamMember.create({ data: { teamId: team.id, projectMemberId: pm.id } });
  const retro = await prisma.board.create({
    data: { ...inP, name: `${H} retro`, type: "SPRINT_REVIEW", config: { showNoteAuthors: true }, columns: { create: [{ key: "well", name: `${H} column`, sortOrder: 0 }] } },
  });
  const ceremony = await prisma.sprintCeremony.create({ data: { ...org, boardId: retro.id, intervalId: sprint.id, kind: "REVIEW" as never } });
  await prisma.retroNote.create({ data: { ceremonyId: ceremony.id, columnKey: "well", text: `${H} note`, authorId: me.id } });
  await prisma.retroActionItem.create({ data: { ceremonyId: ceremony.id, text: `${H} action`, workItemId: a } });
  await prisma.savedView.create({ data: { ...org, ownerId: me.id, name: `${H} filter`, description: `${H} d`, projectId: p.id, teamId: team.id, visibility: "TEAM" } });
  await prisma.milestone.create({ data: { ...inP, ...text, notes: `${H} n`, dueDate: new Date("2027-02-01") } });
  const o = await prisma.objective.create({ data: { ...inP, ...text } });
  await prisma.keyResult.create({ data: { objectiveId: o.id, ...text } });
  await prisma.goal.create({ data: { ...inP, ...text } });
  await prisma.kpi.create({ data: { ...inP, name: `${H} kpi` } });
  await prisma.feedbackItem.create({ data: { ...inP, ...text, authorId: me.id } });
  await prisma.timeEntry.create({ data: { ...inP, userId: me.id, workItemId: a, date: new Date("2027-01-02"), hours: 1, description: `${H} did` } });
  const pmRow = { ...inP, ...text, owner: `${H} owner` };
  await prisma.risk.create({ data: { ...pmRow, code: "R-1" } as never });
  await prisma.blocker.create({ data: { ...pmRow, code: "B-1" } as never });
  await prisma.deliverable.create({ data: { ...pmRow, code: "D-1" } as never });
  await prisma.changeRequest.create({ data: { ...inP, ...text, code: "C-1" } as never });
  await prisma.complianceControl.create({ data: { ...org, framework: "CMMC_L2", controlId: "AC.1", ...text, notes: `${H} n` } as never });
  const doc = await prisma.document.create({ data: { ...inP, title: `${H} doc`, storageKey: randomUUID(), filename: `${H}.md`, contentType: "text/markdown", size: 1, uploadedById: me.id } });
  await prisma.documentBlock.create({ data: { ...org, documentId: doc.id, kind: "PARAGRAPH", text: `${H} page`, ordinal: 0, anchor: "a" } });
  const meeting = await prisma.syncMeeting.create({ data: { ...inP, title: `${H} meeting`, notes: `${H} n`, transcript: `${H} t`, meetingDate: new Date("2027-01-05"), createdById: me.id, attendees: { create: { userId: me.id, notes: `${H} a`, workingOn: `${H} w` } } } });
  const note = await prisma.note.create({ data: { ...org, authorId: me.id, title: `${H} note`, content: `${H} c`, visibility: "PRIVATE" } });
  for (const [t, id] of [["work_items", a], ["notes", note.id], ["sync_meetings", meeting.id]]) {
    await prisma.$executeRawUnsafe(`UPDATE ${t} SET embedding = $1::vector WHERE id = $2::uuid`, `[${vector.join(",")}]`, id);
  }

  const auth = { ...(await loadEffectivePermissions(w.org.id, me.id))!, ...org, userId: me.id } as AuthContext;
  run = (name, args) => executeTool(name, args, { ...org, userId: me.id, auth, offered: new Set([name]) });
  const { board } = (await run("create_board", { projectId: p.id, name: `${H} sprint board`, type: "KANBAN", cql: `sprint = "${H} sprint"` })) as { board: { id: string } };

  const inProject = [{ projectId: p.id }];
  ARGS = {
    list_projects: [{}], list_project_members: inProject, list_teams: inProject, search_work_items: [{ cql: "project = WLK" }],
    describe_cql: ["project", "sprint", "parent", "team", "label", "status", "assignee"].map((field) => ({ field })),
    query_work_items: inProject, list_work_items: inProject, get_work_item: [{ itemId: a }, { itemId: b }], list_comments: [{ workItemId: a }],
    list_item_links: inProject, list_saved_views: [{}], list_intervals: inProject, list_milestones: inProject, list_objectives: inProject,
    list_goals: inProject, list_kpis: inProject, list_documents: inProject, list_feedback: [{}], list_transitions: [{ projectId: p.id, itemId: a }],
    get_document: [{ documentId: doc.id }], semantic_search: [{ query: `${H} q` }], list_meetings: [{}],
    get_meeting: [{ meetingId: meeting.id, includeTranscript: true }], list_notes: [{}], get_note: [{ noteId: note.id }],
    list_org_members: [{}], get_person: [{ userId: me.id }],
    get_ceremony: [{ projectId: p.id, intervalId: sprint.id }, { projectId: p.id, intervalId: sprint.id, boardId: retro.id },
      // With no sprint after it, one is suggested.
      { projectId: p.id, intervalId: planned.id, boardId: retro.id }],
    list_boards: inProject, get_board: [{ projectId: p.id, boardId: retro.id }, { projectId: p.id, boardId: board.id }],
    list_risks: inProject, list_blockers: inProject, list_deliverables: inProject, list_changes: inProject,
    query_compliance_controls: [{}], list_time_entries: [{}],
  };
});
afterAll(() => w.cleanup());

/** Each object under `value` that holds typed text and names no record, as a path. */
function unnamed(value: unknown, path: string): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => unnamed(v, `${path}[]`));
  if (!value || typeof value !== "object" || value instanceof Date) return [];
  const o = value as Record<string, unknown>;
  const typed = Object.values(o).some((v) => (typeof v === "string" && v.includes(H)) || (Array.isArray(v) && v.some((x) => typeof x === "string" && x.includes(H))));
  return [...(typed && recordsOf(o).length === 0 ? [path] : []), ...Object.entries(o).flatMap(([k, v]) => unnamed(v, `${path}.${k}`))];
}

it("has every read tool's output walked", () => {
  expect(Object.keys(ARGS).sort()).toEqual(MCP_TOOLS.filter((t) => !t.write).map((t) => t.name).sort());
});

it("puts an id beside everything a person wrote", async () => {
  const found = new Set<string>();
  for (const [name, calls] of Object.entries(ARGS)) {
    let typed = false;
    for (const args of calls) {
      const out = await run(name, args);
      expect(out, name).not.toHaveProperty("error");
      typed ||= JSON.stringify(out).includes(H);
      for (const path of unnamed(out, name)) found.add(path);
    }
    // Nothing typed came back: the fixtures no longer exercise this tool.
    if (name !== "list_transitions") expect(typed, `${name} returned no typed text`).toBe(true);
  }
  expect([...found].filter((path) => !REVIEWED[path])).toEqual([]);
  expect(Object.keys(REVIEWED).filter((path) => !found.has(path)), "no longer needed").toEqual([]);
});

it("keeps what it is told for judging out of every result: no field here is one a person isn't shown", async () => {
  const found = new Set<string>();
  const look = (value: unknown, path: string): void => {
    if (Array.isArray(value)) value.forEach((v) => look(v, `${path}[]`));
    else if (value && typeof value === "object" && !(value instanceof Date)) {
      if (Object.getOwnPropertySymbols(value).length > 0) found.add(`${path} (symbol)`);
      for (const [k, v] of Object.entries(value)) {
        if (/^about|^recordId$|^textHash$/i.test(k)) found.add(`${path}.${k}`);
        look(v, `${path}.${k}`);
      }
    }
  };
  for (const [name, calls] of Object.entries(ARGS)) for (const args of calls) look(await run(name, args), name);
  expect([...found]).toEqual([]);
});
