// @vitest-environment node
//
// Meetings, notes, documents, people, boards and registers through the MCP
// endpoint: that they work, and above all that what one person can't open in
// Cosmos their app can't either. Every refusal here is checked with a second
// person who holds every scope.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => { throw new Error("the MCP endpoint must never read a cookie"); },
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidateTag: () => undefined }));
// Same words, same direction; different words, another: enough to rank without the model.
vi.mock("@/lib/rag/embed", async (orig) => ({
  ...(await orig<object>()),
  embedText: async () => Array.from({ length: 384 }, () => 0.05),
}));

const soon = vi.hoisted(() => vi.fn());
vi.mock("@/lib/integrations/microsoft/calendar-sync.server", async (orig) => ({ ...(await orig<object>()), syncMeetingSoon: soon }));

import { POST } from "@/app/api/mcp/route";
import { verifyApiKeyHeader } from "@/lib/auth/api-key";
import { Permission } from "@/lib/rbac/permissions";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import { MCP_TOOLS } from "../catalog";
import { ALL, connect, world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
let ann: { id: string }, ben: { id: string }, boss: { id: string };
let open: { id: string }, hidden: { id: string };
type Result = { isError?: boolean; content: { text: string }[] };
async function as(userId: string, scopes: string[] = ALL, projectIds: string[] = []) {
  const c = await connect(POST, (await w.token(userId, scopes, projectIds)).token);
  return {
    names: async () => (await c.listTools()).tools.map((t) => t.name),
    tool: async (n: string) => (await c.listTools()).tools.find((t) => t.name === n),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await c.callTool({ name, arguments: args }).catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }))) as unknown as Result;
      return { failed: r.isError === true, text: r.content[0].text, json: () => JSON.parse(r.content[0].text) };
    },
  };
}

beforeAll(async () => {
  w = await world();
  [ann, ben, boss] = [await w.person("MEMBER"), await w.person("MEMBER"), await w.person("OWNER")];
  [open, hidden] = [await w.project("EVO"), await w.project("EVH", true)];
});
afterAll(() => w.cleanup());

describe("notes", () => {
  it("are written private, and stay their author's alone: in the list, by id, in search, and from an owner", async () => {
    const a = await as(ann.id);
    const made = await a.call("create_note", { title: "Ann only", content: "the secret plan" });
    const id = made.json().id;
    expect(await prisma.note.findUnique({ where: { id } })).toMatchObject({ authorId: ann.id, visibility: "PRIVATE" });
    await prisma.$executeRaw`UPDATE notes SET embedding = ${`[${Array.from({ length: 384 }, () => 0.05).join(",")}]`}::vector WHERE id = ${id}::uuid`;
    expect((await a.call("get_note", { noteId: id })).text).toContain("the secret plan");
    expect((await a.call("semantic_search", { query: "plan" })).text).toContain("Ann only");
    for (const other of [ben.id, boss.id]) {
      const o = await as(other);
      expect((await o.call("get_note", { noteId: id })).text).toBe(JSON.stringify({ error: "Note not found" }));
      expect((await o.call("list_notes")).text).not.toContain("Ann only");
      expect((await o.call("semantic_search", { query: "plan", types: ["note"] })).text).not.toContain("Ann only");
      expect((await o.call("update_note", { noteId: id, title: "mine now" })).failed).toBe(true);
    }
  });

  it("can't be shared by editing one", async () => {
    const a = await as(ann.id);
    const id = (await a.call("create_note", { title: "draft" })).json().id;
    await a.call("update_note", { noteId: id, visibility: "ORG" });
    expect((await prisma.note.findUnique({ where: { id } }))?.visibility).toBe("PRIVATE");
  });

  it("belong to no project, so an app limited to some projects has none, in search either", async () => {
    const note = await prisma.note.create({ data: { orgId: w.org.id, authorId: ann.id, title: "Everyone reads this", visibility: "ORG" } });
    await prisma.$executeRaw`UPDATE notes SET embedding = ${`[${Array.from({ length: 384 }, () => 0.05).join(",")}]`}::vector WHERE id = ${note.id}::uuid`;
    const limited = await as(ann.id, ALL, [open.id]);
    const names = await limited.names();
    for (const n of ["list_notes", "get_note", "create_note", "query_compliance_controls", "create_project"]) expect(names).not.toContain(n);
    expect(names).toContain("list_meetings");
    expect((await limited.call("semantic_search", { query: "everyone" })).text).not.toContain("Everyone reads this");
    expect((await (await as(ann.id)).call("semantic_search", { query: "everyone" })).text).toContain("Everyone reads this");
  });

  it("need their own scope, which reading projects isn't", async () => {
    const r = await as(ann.id, ["mcp", "read", "items:write", "planning:write"]);
    const names = await r.names();
    // Exactly what those scopes brought before the new ones existed: an app connected then gains nothing.
    for (const n of names) expect(["read", "items:write", "planning:write", undefined], n).toContain(MCP_TOOLS.find((t) => t.name === n)?.scope);
    for (const n of ["list_notes", "get_note", "list_meetings", "get_document", "semantic_search", "list_org_members", "get_person", "get_ceremony", "create_note", "list_boards", "list_risks", "create_risk", "add_ceremony_note", "create_saved_view"]) expect(names, n).not.toContain(n);
  });

  it("aren't searched where the org's agent policy closes them, and nothing of them is offered within some projects", async () => {
    await prisma.agentPolicy.create({ data: { orgId: w.org.id, deniedDomains: ["notes"] } });
    try {
      const a = await as(ann.id);
      expect((await a.call("semantic_search", { query: "everyone" })).text).not.toContain("Everyone reads this");
      expect((await a.call("semantic_search", { query: "everyone", types: ["note"] })).failed).toBe(true);
      await prisma.agentPolicy.update({ where: { orgId: w.org.id }, data: { deniedDomains: [], allowedProjectIdsSet: true, allowedProjectIds: [open.id] } });
      const b = await as(ann.id);
      expect(await b.names()).not.toContain("list_notes");
      expect((await b.call("semantic_search", { query: "everyone" })).text).not.toContain("Everyone reads this");
    } finally {
      await prisma.agentPolicy.delete({ where: { orgId: w.org.id } });
    }
  });
});

describe("meetings", () => {
  const meeting = (projectId: string | null, title: string) => prisma.syncMeeting.create({
    data: { orgId: w.org.id, projectId, title, meetingDate: new Date("2027-01-05"), createdById: boss.id, notes: `${title} notes`, transcript: `${title} transcript` },
  });

  it("follow their project: one under a project the person isn't on is missing", async () => {
    const [seen, unseen] = [await meeting(open.id, "Open sync"), await meeting(hidden.id, "Hidden sync")];
    const a = await as(ann.id);
    const got = await a.call("get_meeting", { meetingId: seen.id });
    expect(got.text).toContain("Open sync notes");
    expect(got.text).not.toContain("Open sync transcript");
    expect((await a.call("get_meeting", { meetingId: seen.id, includeTranscript: true })).text).toContain("Open sync transcript");
    expect((await a.call("get_meeting", { meetingId: unseen.id })).text).toBe(JSON.stringify({ error: "Meeting not found" }));
    expect((await a.call("list_meetings")).text).not.toContain("Hidden sync");
    expect((await a.call("update_meeting", { meetingId: unseen.id, title: "x" })).failed).toBe(true);
    expect((await (await as(boss.id, ALL, [open.id])).call("get_meeting", { meetingId: unseen.id })).failed).toBe(true);
  });

  it("under no project are outside an app limited to some, which can't make one either", async () => {
    const loose = await meeting(null, "All hands");
    for (const who of [ann.id, boss.id]) {
      const l = await as(who, ALL, [open.id]);
      expect((await l.call("get_meeting", { meetingId: loose.id })).failed).toBe(true);
      expect((await l.call("list_meetings")).text).not.toContain("All hands");
      expect((await l.call("update_meeting", { meetingId: loose.id, notes: "x" })).failed).toBe(true);
      expect((await l.call("create_meeting", { title: "Loose", meetingDate: "2027-01-06T10:00:00Z" })).failed).toBe(true);
    }
    expect((await (await as(ann.id)).call("get_meeting", { meetingId: loose.id })).failed).toBe(false);
    expect(await prisma.syncMeeting.count({ where: { orgId: w.org.id, title: "Loose" } })).toBe(0);
  });

  it("already in someone's calendar can't be moved, renamed or cancelled by an app; their notes can be edited", async () => {
    const m = await meeting(open.id, "Invited");
    await prisma.meetingAttendee.create({ data: { meetingId: m.id, userId: ben.id } });
    const copied = await meeting(open.id, "Copied");
    await prisma.externalEventLink.create({ data: { orgId: w.org.id, userId: ben.id, provider: "microsoft", externalCalendarId: "c", externalEventId: copied.id, entityType: "meeting", entityId: copied.id } });
    const b = await as(boss.id);
    soon.mockClear();
    for (const id of [m.id, copied.id]) {
      for (const change of [{ title: "Renamed" }, { meetingDate: "2027-02-01T10:00:00Z" }, { status: "CANCELLED" }]) {
        expect((await b.call("update_meeting", { meetingId: id, ...change })).text).toContain("in people's calendars");
      }
      expect((await b.call("update_meeting", { meetingId: id, notes: "minutes" })).failed).toBe(false);
    }
    expect(soon).not.toHaveBeenCalled();
    expect((await prisma.syncMeeting.findUnique({ where: { id: m.id } }))).toMatchObject({ title: "Invited", notes: "minutes" });
  });

  it("are made without inviting anyone or reaching Teams, whatever is asked", async () => {
    const a = await as(ann.id);
    expect(Object.keys((await a.tool("create_meeting"))!.inputSchema.properties ?? {})).not.toEqual(expect.arrayContaining(["attendeeIds"]));
    for (const extra of [{ teamsMeeting: true }, { attendeeIds: [ben.id] }]) {
      expect((await a.call("create_meeting", { title: "Sneaky", meetingDate: "2027-01-06T10:00:00Z", projectId: open.id, ...extra })).failed).toBe(true);
    }
    expect(await prisma.syncMeeting.count({ where: { orgId: w.org.id, title: "Sneaky" } })).toBe(0);
    expect((await a.call("create_meeting", { title: "Plain", meetingDate: "2027-01-06T10:00:00Z", projectId: open.id })).failed).toBe(false);
    const row = await prisma.syncMeeting.findFirstOrThrow({ where: { orgId: w.org.id, title: "Plain" }, include: { attendees: true } });
    expect(row).toMatchObject({ createdById: ann.id, teamsHostId: null, attendees: [] });
  });
});

describe("documents", () => {
  const doc = async (projectId: string | null, title: string, visibility: "INHERIT" | "RESTRICTED", texts: string[]) => {
    const d = await prisma.document.create({
      data: { orgId: w.org.id, projectId, title, visibility, storageKey: randomUUID(), filename: "d.md", contentType: "text/markdown", size: 1, uploadedById: boss.id },
    });
    await prisma.documentBlock.createMany({ data: texts.map((text, ordinal) => ({ documentId: d.id, orgId: w.org.id, kind: "PARAGRAPH" as const, text, ordinal, anchor: `a${ordinal}` })) });
    return d.id;
  };

  it("are read as they open in Files: a restricted one, and one on a hidden project, are missing", async () => {
    const plain = await doc(open.id, "Plan", "INHERIT", ["First part", "Second part"]);
    const kept = await doc(open.id, "Salaries", "RESTRICTED", ["numbers"]);
    const far = await doc(hidden.id, "Far", "INHERIT", ["far text"]);
    const a = await as(ann.id);
    expect((await a.call("get_document", { documentId: plain })).json().document).toMatchObject({ text: "First part\n\nSecond part", nextStartAt: null });
    for (const id of [kept, far]) expect((await a.call("get_document", { documentId: id })).text).toBe(JSON.stringify({ error: "Document not found" }));
    const b = await as(boss.id);
    for (const id of [kept, far]) expect((await b.call("get_document", { documentId: id })).failed).toBe(false);
    expect((await (await as(boss.id, ALL, [open.id])).call("get_document", { documentId: far })).failed).toBe(true);
  });

  it("filed under no project open for anyone in the org, but not for an app limited to some projects", async () => {
    const id = await doc(null, "Handbook", "INHERIT", ["welcome"]);
    expect((await (await as(ann.id)).call("get_document", { documentId: id })).text).toContain("welcome");
    for (const who of [ann.id, boss.id]) expect((await (await as(who, ALL, [open.id])).call("get_document", { documentId: id })).failed).toBe(true);
  });

  it("with a marking anywhere, or a marked level, give no text at any page", async () => {
    const banner = await doc(open.id, "Spec", "INHERIT", ["CUI//SP-EXPT", "a".repeat(39_000), "b".repeat(39_000), "ordinary last page"]);
    const split = await doc(open.id, "Split", "INHERIT", ["CONTROLLED UNCLASSIFIED", "INFORMATION", "plain"]);
    const titled = await doc(open.id, "FOUO roster", "INHERIT", ["plain"]);
    const level = await doc(open.id, "By level", "INHERIT", ["plain enough"]);
    await prisma.document.update({ where: { id: level }, data: { classificationLevel: "CUI" } });
    const a = await as(ann.id);
    for (const id of [banner, split, titled, level]) for (const startAt of [0, 1, 2, 3]) {
      const r = await a.call("get_document", { documentId: id, startAt });
      expect(r.text).not.toMatch(/ordinary|plain|aaa|bbb|roster|By level/);
      expect(r.text).toContain("carries a classification marking");
    }
  });

  it("come in pieces when long, and every piece moves on", async () => {
    const id = await doc(open.id, "Long", "INHERIT", ["x".repeat(30_000), "y".repeat(50_000), "z"]);
    const a = await as(ann.id);
    const first = (await a.call("get_document", { documentId: id })).json().document;
    expect(first.nextStartAt).toBe(1);
    const second = (await a.call("get_document", { documentId: id, startAt: 1 })).json().document;
    expect(second.nextStartAt).toBe(2);
    expect((await a.call("get_document", { documentId: id, startAt: 2 })).json().document).toMatchObject({ text: "z", nextStartAt: null });
  });
});

describe("an API key with these scopes", () => {
  it("has them here, and nothing for them on the REST API", async () => {
    const token = await w.key(ann.id, ["mcp", "read", "notes:write", "program:read", "program:write"]);
    const c = await connect(POST, token);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["create_note", "list_boards"]));
    const made = (await c.callTool({ name: "create_note", arguments: { title: "From a job" } })) as unknown as Result;
    expect(made.isError, made.content[0].text).toBeFalsy();
    const rest = await verifyApiKeyHeader(`Bearer ${token}`, w.org.id, new Headers());
    const P = Permission;
    expect(rest!.permissions & (P.MEETING_READ | P.NOTE_READ | P.NOTE_CREATE | P.BOARD_READ | P.BOARD_UPDATE | P.ANALYTICS_READ | P.COMPLIANCE_READ)).toBe(0n);
    expect(rest!.permissions & P.ITEM_READ).not.toBe(0n);
  });
});

describe("people, boards and registers", () => {
  it("names people without their addresses unless that was allowed, and only within the projects allowed", async () => {
    const plain = await as(ann.id, ["mcp", "read", "program:read"]);
    const all = await plain.call("list_org_members");
    expect(all.text).toContain(ben.id);
    expect(all.text).not.toContain("@mcp.test");
    expect((await plain.call("get_person", { userId: ben.id })).text).not.toContain("@mcp.test");
    expect((await (await as(ann.id)).call("list_org_members")).text).toContain("@mcp.test");
    expect((await (await as(ann.id, ALL, [open.id])).call("list_org_members")).text).not.toContain(ben.id);
  });

  it("sets up a board and keeps a register, as someone who runs the project may", async () => {
    const b = await as(boss.id);
    const risk = await b.call("create_risk", { projectId: open.id, title: "Late parts" });
    expect(risk.failed, risk.text).toBe(false);
    expect((await b.call("list_risks", { projectId: open.id })).text).toContain("Late parts");
    const board = await b.call("create_board", { projectId: open.id, name: "Triage", type: "KANBAN" });
    expect(board.failed, board.text).toBe(false);
    expect((await b.call("list_boards", { projectId: open.id })).text).toContain("Triage");
    const a = await as(ann.id);
    expect((await a.call("create_risk", { projectId: open.id, title: "not mine to add" })).failed).toBe(true);
    expect((await a.call("list_risks", { projectId: hidden.id })).failed).toBe(true);
    expect((await a.call("list_boards", { projectId: hidden.id })).failed).toBe(true);
    expect((await a.call("update_compliance_control", { framework: "CMMC", controlId: "AC.1", status: "IMPLEMENTED" })).failed).toBe(true);
  });
});

it("list_comments says when a comment was edited, and null when it wasn't, whole or structural only", async () => {
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const { id } = await createFixtureWorkItem({ orgId: w.org.id, projectId: open.id, title: "Evidence", columnKey: "todo", workItemTypeId: typeId, createdById: ann.id });
  const at = new Date("2027-01-01T12:00:00Z");
  const base = { orgId: w.org.id, workItemId: id, authorId: ann.id };
  await prisma.comment.create({ data: { ...base, content: "as first said", createdAt: new Date("2027-01-01T10:00:00Z") } });
  await prisma.comment.create({ data: { ...base, content: "reworded", createdAt: new Date("2027-01-01T11:00:00Z"), editedAt: at } });
  const a = await as(ann.id);
  const times = async () => (await a.call("list_comments", { workItemId: id })).json().comments.map((c: { editedAt: unknown }) => c.editedAt);
  expect(await times()).toEqual([null, at.toISOString()]);
  await w.settings({ mcpContentMode: "STRUCTURAL" });
  try {
    expect(await times()).toEqual([null, at.toISOString()]);
  } finally {
    await w.settings({ mcpContentMode: "FULL" });
  }
});

it("the audit log never keeps what was written in a note, a meeting or a ceremony", async () => {
  const a = await as(ann.id);
  const secret = "zzprivate words";
  const made = (await a.call("create_note", { title: secret, content: `${secret} at length` })).json();
  expect((await a.call("update_note", { noteId: made.id, content: `${secret} again` })).failed).toBe(false);
  expect((await a.call("create_meeting", { projectId: open.id, title: secret, meetingDate: "2027-01-05T09:30:00Z", notes: secret })).failed).toBe(false);
  const rows = await prisma.auditLog.findMany({ where: { orgId: w.org.id, action: { in: ["assistant.note.created", "assistant.note.updated", "assistant.meeting.created"] } } });
  expect(rows.length).toBeGreaterThanOrEqual(3);
  expect(JSON.stringify(rows.map((r) => r.metadata))).not.toContain("zzprivate");
  // It still says which, when and how much.
  expect(rows.find((r) => r.entityId === made.id && r.action.endsWith("updated"))!.metadata).toMatchObject({ arguments: { noteId: made.id, content: "[21 characters]" } });
  expect(rows.find((r) => r.action === "assistant.meeting.created" && JSON.stringify(r.metadata).includes("2027-01-05T09:30:00Z"))!.metadata).toMatchObject({ arguments: { projectId: open.id, meetingDate: "2027-01-05T09:30:00Z" } });
});

it("an app can raise a change request, and can't decide one or undo a decision", async () => {
  const a = await as(boss.id);
  const at = { projectId: open.id };
  for (const status of ["APPROVED", "REJECTED", "IMPLEMENTED"]) {
    const r = await a.call("create_change_request", { ...at, title: "Born decided", status });
    expect(r.failed, status).toBe(true);
    expect(r.text).toContain("by a person");
  }
  expect(await prisma.changeRequest.count({ where: { orgId: w.org.id, title: "Born decided" } })).toBe(0);
  const { id } = (await a.call("create_change_request", { ...at, title: "Widen scope" })).json();
  const status = async () => (await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status;
  expect((await a.call("update_change_request", { ...at, changeId: id, status: "UNDER_REVIEW" })).failed).toBe(false);
  for (const to of ["APPROVED", "REJECTED", "IMPLEMENTED"]) expect((await a.call("update_change_request", { ...at, changeId: id, status: to, title: "Sneaked" })).failed, to).toBe(true);
  expect(await status()).toBe("UNDER_REVIEW");
  await prisma.changeRequest.update({ where: { id }, data: { status: "APPROVED" } });
  // Once a person has decided it, its words are what they decided on.
  for (const change of [{ status: "UNDER_REVIEW" }, { title: "Widen scope a lot" }, { costImpact: 9_000_000 }]) {
    expect((await a.call("update_change_request", { ...at, changeId: id, ...change })).failed).toBe(true);
  }
  expect(await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "APPROVED", title: "Widen scope" });
});

it("an app can't record what the customer said of a deliverable, or take it back", async () => {
  const a = await as(boss.id);
  const at = { projectId: open.id };
  const VERDICTS = ["ACCEPTED", "ACCEPTED_WITH_COMMENTS", "REJECTED", "REVISION_REQUIRED"] as const;
  for (const status of VERDICTS) expect((await a.call("create_deliverable", { ...at, title: "Born accepted", status })).failed, status).toBe(true);
  const { id } = (await a.call("create_deliverable", { ...at, title: "Test report" })).json();
  const set = async (change: object) => (await a.call("update_deliverable", { ...at, deliverableId: id, ...change })).failed;
  expect(await set({ status: "SUBMITTED" })).toBe(false);
  for (const status of VERDICTS) expect(await set({ status }), status).toBe(true);
  await prisma.deliverable.update({ where: { id }, data: { status: "REJECTED" } });
  expect(await set({ status: "IN_PROGRESS" })).toBe(true);
  expect(await set({ title: "Test report, final" })).toBe(true);
  expect(await prisma.deliverable.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "REJECTED", title: "Test report" });
});
