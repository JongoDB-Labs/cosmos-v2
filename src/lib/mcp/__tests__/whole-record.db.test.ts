// @vitest-environment node
//
// A tool returns a piece of a record; the marking is in the piece it left
// behind. Nothing of that record's text may leave, and its neighbours' may.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
const vector = vi.hoisted(() => Array.from({ length: 384 }, () => 0.05));
vi.mock("@/lib/rag/embed", async (orig) => ({ ...(await orig<object>()), embedText: async () => vector }));

import { POST } from "@/app/api/mcp/route";
import { TOOL_ENTITY } from "@/lib/ai/egress/projection";
import { MCP_TOOLS } from "../catalog";
import { JUDGED_WHOLE, markedDocuments, withoutMarkedRecords } from "@/lib/ai/whole-record.server";
import { executeTool } from "@/lib/ai/tool-executor";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { ALL, connect, world } from "./harness";

const BANNER = "CUI//SP-EXPT";
let w: Awaited<ReturnType<typeof world>>;
type Call = (name: string, args: Record<string, unknown>) => Promise<string>;
/** Each door to the same tools: an app over MCP, and the executor as the assistant and bots call it. */
const via = {} as Record<"mcp" | "executeTool", Call>;
const asMember = {} as Record<"mcp" | "executeTool", Call>;
const DOORS = ["mcp", "executeTool"] as const;
const at: Record<string, { id: string; plain: string; args: Record<string, unknown> }> = {};
let item: string, far: string, meeting: string, doc: string, inData: string, note: string, quiet: string, home: string, who: string, plainDoc: string;

beforeAll(async () => {
  w = await world();
  const me = await w.person("OWNER");
  const p = await w.project("WHL");
  quiet = (await prisma.project.create({ data: { orgId: w.org.id, name: "zzproject", key: "ZZQ", description: BANNER } })).id;
  const membership = await prisma.orgMember.findFirstOrThrow({ where: { orgId: w.org.id, userId: me.id } });
  await prisma.projectMember.create({ data: { projectId: quiet, orgMemberId: membership.id } });
  home = p.id;
  who = me.id;
  const org = { orgId: w.org.id }, inProject = { ...org, projectId: p.id };
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const filed = (title: string, description = "") => createFixtureWorkItem({ ...inProject, title, description, columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  const embed = (table: "work_items" | "notes" | "sync_meetings", id: string) =>
    prisma.$executeRawUnsafe(`UPDATE ${table} SET embedding = $1::vector WHERE id = $2::uuid`, `[${vector.join(",")}]`, id);

  item = (await filed("zzmarked item", `long ${"text ".repeat(200)} ${BANNER}`)).id;
  far = (await filed("plainneighbour item", "ordinary")).id;
  await prisma.workItemLink.create({ data: { ...org, sourceItemId: far, targetItemId: item, type: "RELATES" } });
  await prisma.workItem.updateMany({ where: { id: { in: [item, far] } }, data: { assigneeId: me.id } });
  const met = (title: string, transcript: string) => prisma.syncMeeting.create({ data: { ...inProject, title, notes: "zznotes", transcript, meetingDate: new Date("2027-01-05"), createdById: me.id } });
  meeting = (await met("zzmarked meeting", `${"x".repeat(70_000)} ${BANNER}`)).id;
  await met("plainneighbour meeting", "ordinary");
  const noted = (title: string, content: string) => prisma.note.create({ data: { ...org, authorId: me.id, title, content, visibility: "PRIVATE" } });
  note = (await noted("zzmarked note", `${"long ".repeat(100)}${BANNER}`)).id;
  const near = await noted("plainneighbour note", "ordinary");
  const file = async (title: string, texts: string[]) => {
    const d = await prisma.document.create({ data: { ...inProject, title, storageKey: randomUUID(), filename: "f.md", contentType: "text/markdown", size: 1, uploadedById: me.id } });
    await prisma.documentBlock.createMany({ data: texts.map((text, ordinal) => ({ ...org, documentId: d.id, kind: "PARAGRAPH" as const, text, ordinal, anchor: `a${ordinal}` })) });
    return d.id;
  };
  doc = await file("zzmarked document", ["zzpage one", "x".repeat(39_990), `page three ${BANNER}`]);
  plainDoc = await file("plainneighbour document", ["ordinary"]);
  await prisma.objective.createMany({ data: [["zzmarked objective", BANNER], ["plainneighbour objective", "ordinary"]].map(([title, description]) => ({ ...inProject, title, description })) as never });
  const parent = await prisma.objective.create({ data: { ...inProject, title: "plainneighbour parent" } });
  await prisma.keyResult.create({ data: { objectiveId: parent.id, title: "zzmarked result", description: BANNER } });
  inData = await file("zztabled document", ["zzpage one", "a table"]);
  await prisma.documentBlock.updateMany({ where: { documentId: inData, ordinal: 1 }, data: { data: { rows: [["ok", BANNER]] } } });
  const leveled = await file("zzlevel document", ["nothing says so"]);
  await prisma.document.update({ where: { id: leveled }, data: { classificationLevel: "CUI" } });
  await prisma.feedbackItem.createMany({ data: [["zzmarked feedback", BANNER], ["plainneighbour feedback", "ordinary"]].map(([title, description]) => ({ ...org, authorId: me.id, title, description })) });
  await prisma.milestone.createMany({ data: [["zzmarked milestone", BANNER], ["plainneighbour milestone", "ordinary"]].map(([title, notes]) => ({ ...inProject, title, notes, dueDate: new Date("2027-02-01") })) });
  // A level someone set, and not a word of it in the text.
  for (const [title, classification] of [["zzleveled", "CONFIDENTIAL"], ["plainneighbour", null]] as const) {
    const row = { ...inProject, title, description: "ordinary", classification };
    await prisma.risk.create({ data: { ...row, code: `R-${title.length}` } as never });
    await prisma.blocker.create({ data: { ...row, code: `B-${title.length}` } as never });
    await prisma.deliverable.create({ data: { ...row, code: `D-${title.length}` } as never });
    await prisma.changeRequest.create({ data: { ...row, code: `C-${title.length}` } as never });
    await prisma.comment.create({ data: { ...org, workItemId: far, authorId: me.id, content: title, classification } });
  }
  await prisma.complianceControl.createMany({ data: [["zzmarked control", BANNER], ["plainneighbour control", ""]].map(([title, description], i) => ({ ...org, framework: "CMMC_L2", controlId: `AC.${i}`, title, description })) as never });
  for (const [t, ids] of [["work_items", [item, far]], ["notes", [note, near.id]], ["sync_meetings", [meeting]]] as const) for (const id of ids) await embed(t, id);

  const c = await connect(POST, (await w.token(me.id, ALL)).token);
  const auth = { ...(await loadEffectivePermissions(w.org.id, me.id))!, orgId: w.org.id, userId: me.id } as AuthContext;
  via.executeTool = async (name, args) => JSON.stringify(await executeTool(name, args, { orgId: w.org.id, userId: me.id, auth, offered: new Set([name]) }));
  via.mcp = async (name, args) => ((await c.callTool({ name, arguments: args })) as unknown as { content: { text: string }[] }).content[0].text;
  const other = await w.person("MEMBER");
  const theirs = { ...(await loadEffectivePermissions(w.org.id, other.id))!, orgId: w.org.id, userId: other.id } as AuthContext;
  asMember.executeTool = async (name, args) => JSON.stringify(await executeTool(name, args, { orgId: w.org.id, userId: other.id, auth: theirs, offered: new Set([name]) }));
  const c2 = await connect(POST, (await w.token(other.id, ALL)).token);
  asMember.mcp = async (name, args) => ((await c2.callTool({ name, arguments: args })) as unknown as { content: { text: string }[] }).content[0].text;
  Object.assign(at, {
    list_work_items: { args: { projectId: p.id } }, query_work_items: { args: { projectId: p.id } }, search_work_items: { args: { cql: "project = WHL" } },
    list_item_links: { args: { projectId: p.id }, alone: true }, get_person: { args: { userId: me.id } },
    semantic_search: { args: { query: "anything" } }, list_notes: { args: {} }, list_meetings: { args: {} }, list_documents: { args: { projectId: p.id } },
    list_risks: { args: { projectId: p.id } }, list_blockers: { args: { projectId: p.id } }, list_deliverables: { args: { projectId: p.id } },
    list_changes: { args: { projectId: p.id } },
    query_compliance_controls: { args: {} },
    list_objectives: { args: { projectId: p.id } }, list_feedback: { args: {} }, list_milestones: { args: { projectId: p.id } },
  });
});
afterAll(() => w.cleanup());

describe.each(DOORS)("through %s", (door) => {
  it.each([
    "list_work_items", "query_work_items", "search_work_items", "get_person", "semantic_search", "list_notes", "list_meetings",
    "list_documents", "list_objectives", "list_feedback", "list_milestones", "list_risks", "list_blockers", "list_deliverables", "list_changes", "query_compliance_controls",
  ])("%s names a marked record by id and dates only, and its neighbour in full", async (tool) => {
    const text = await via[door](tool, at[tool].args);
    expect(text).not.toContain("zz");
    expect(text).toContain("plainneighbour");
    expect(text).toContain("textWithheld");
  });

  it.each(["get_meeting", "get_note", "get_work_item"])("%s gives none of a marked record's text", async (tool) => {
    const args = { get_meeting: { meetingId: meeting, includeTranscript: true }, get_note: { noteId: note }, get_work_item: { itemId: item } }[tool]!;
    const text = await via[door](tool, args);
    expect(text).not.toMatch(/zz|xxx/);
    expect(text).toContain(Object.values(args)[0]);
  });

  it("get_document refuses every page, wherever the marking is, a table's cells included", async () => {
    for (const documentId of [doc, inData]) for (const startAt of [0, 1, 2]) {
      const text = await via[door]("get_document", { documentId, startAt });
      expect(text).toContain("its text can't be read here");
      expect(text).not.toMatch(/zz|xxx|page three|a table/);
    }
  });

  it("list_item_links says nothing of a link's marked end", async () => {
    const text = await via[door]("list_item_links", at.list_item_links.args);
    expect(text).not.toContain("zz");
    expect(text).toContain(item);
  });
});

describe.each(DOORS)("a marked project's name, through %s", (door) => {
  it("is not given beside the id that names it, in someone's work or as a value to search for", async () => {
    const person = await via[door]("get_person", at.get_person.args);
    expect(person).toContain(quiet);
    expect(person).not.toContain("zzproject");
    expect(await via[door]("describe_cql", { field: "project" })).not.toContain("zzproject");
    expect(await via[door]("describe_cql", { field: "parent", prefix: "zz" })).not.toContain("zz");
  });
});

it("takes out a name borrowed from a marked record, and leaves the row it sits on", async () => {
  const row = { id: far, title: "plainneighbour", projectId: quiet, projectName: "zzproject", projectKey: "ZZQ" };
  expect(await withoutMarkedRecords(w.org.id, { items: [row] }, "work_item")).toEqual({ items: [{ id: far, title: "plainneighbour", projectId: quiet }] });
});

it("keeps a board's query to itself when it names a marked sprint", async () => {
  await prisma.interval.create({ data: { orgId: w.org.id, projectId: home, number: 1, name: "zzsprint", goal: BANNER, startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
  const made = JSON.parse(await via.executeTool("create_board", { projectId: home, name: "plain board", type: "KANBAN", cql: 'sprint = "zzsprint"' }));
  for (const door of DOORS) {
    const text = await via[door]("get_board", { projectId: home, boardId: made.board.id });
    expect(text).toContain("plain board");
    expect(text).toContain("textWithheld");
    expect(text).not.toContain("zzsprint");
  }
});

describe.each(DOORS)("a board whose saved query names what the viewer can't see, through %s", (door) => {
  it("gives none of its ids, marked or not", async () => {
    const shut = await prisma.project.create({ data: { orgId: w.org.id, name: "zzshut", key: `SH${door === "mcp" ? "A" : "B"}`, teamScopedAccess: true } });
    const sprint = await prisma.interval.create({ data: { orgId: w.org.id, projectId: shut.id, number: 1, name: "zzshut sprint", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-15") } });
    const eq = (id: string, entity: string, ref: string) => ({ op: "cmp", field: { kind: "sys", id }, cmp: "eq", value: { t: "ref", entity, id: ref } });
    const board = await prisma.board.create({
      data: { orgId: w.org.id, projectId: home, name: "plain board", type: "KANBAN", config: { query: { v: 1, where: { op: "or", args: [eq("project", "project", shut.id), eq("sprint", "interval", sprint.id)] } } } },
    });
    for (const description of ["", BANNER]) {
      await prisma.project.update({ where: { id: shut.id }, data: { description } });
      // A member who was never given that project.
      const text = await asMember[door]("get_board", { projectId: home, boardId: board.id });
      expect(text).toContain("plain board");
      expect(text).toContain("baseline");
      expect(text).not.toContain(shut.id);
      expect(text).not.toContain(sprint.id);
      expect(text).not.toContain("zzshut");
    }
  });
});

it("gives no text of a record that says not which it is", async () => {
  const rows = { count: 1, blockers: [{ title: "zz", status: "OPEN" }, { id: far, title: "plainneighbour" }] };
  const judged = JSON.stringify(await withoutMarkedRecords(w.org.id, rows, "blocker"));
  expect(judged).not.toContain("zz");
  expect(judged).toContain("OPEN");
  expect(judged).toContain("plainneighbour");
});

it("reads only the kinds of record a result holds", async () => {
  const reads = { kpi: vi.spyOn(prisma.kpi, "findMany"), document: vi.spyOn(prisma.document, "findMany"), item: vi.spyOn(prisma.workItem, "findMany") };
  try {
    await withoutMarkedRecords(w.org.id, { items: [{ id: far, title: "x" }] }, "work_item");
    expect([reads.item.mock.calls.length, reads.kpi.mock.calls.length, reads.document.mock.calls.length]).toEqual([1, 0, 0]);
  } finally { for (const r of Object.values(reads)) r.mockRestore(); }
});

it("finds a marking however a document's pieces divide it, and lets a web address be", async () => {
  const made = async (texts: string[], data?: object) => {
    const d = await prisma.document.create({ data: { orgId: w.org.id, projectId: home, title: "t", storageKey: randomUUID(), filename: "f.md", contentType: "text/markdown", size: 1, uploadedById: who } });
    await prisma.documentBlock.createMany({ data: texts.map((text, ordinal) => ({ orgId: w.org.id, documentId: d.id, kind: "PARAGRAPH" as const, text, ordinal, anchor: `a${ordinal}`, ...(data && { data }) })) });
    return d.id;
  };
  const marked = [await made(["S//", "NF"]), await made(["CONTROLLED", "UNCLASSIFIED", "INFORMATION"]), await made(["LAW ENFORCEMENT ", "SENSITIVE"]), await made(["x"], { cell: "a\nCUI" }),
    await made(["controlled unclassified", "", " ", "information"]),
    // However far apart the pieces' words are.
    await made([`controlled${" ".repeat(900)}`, `${"\n ".repeat(900)}unclassified${"\t".repeat(900)}information`]), await made([`S//${" ".repeat(500)}`, `${"\u00a0".repeat(500)}NF`]),
    await made([`law${"\\n".repeat(400)}enforcement${" ".repeat(400)}`, `${" ".repeat(400)}sensitive`]),
    // More empty pieces than it looks past: not judged, so taken as marked.
    await made(["controlled unclassified", ...Array.from({ length: 12 }, () => ""), "information"]), await made(["as in\\nNOFORN"])];
  const plain = [await made(["see https://fedramp.gov and //les.example.com"]), await made(["the law", "of the land"]), await made(["https://", "example.com"]), await made(["controlled", "unclassified", "matters"]), await made(["the law"])];
  expect((await markedDocuments(w.org.id, [...marked, ...plain])).sort()).toEqual([...marked].sort());
});

it("reads past many megabytes of ordinary text in a moment, and still finds the one banner", async () => {
  const d = await prisma.document.create({ data: { orgId: w.org.id, projectId: home, title: "big", storageKey: randomUUID(), filename: "b.md", contentType: "text/markdown", size: 1, uploadedById: who } });
  await prisma.$executeRaw`
    INSERT INTO document_blocks (org_id, document_id, kind, text, ordinal, anchor)
    SELECT ${w.org.id}::uuid, ${d.id}::uuid, 'PARAGRAPH', (
      SELECT string_agg((ARRAY['the','system','lawful','review','contract','controlled','schedule','https://example.com/a','security','circuit','budget','officer','federal','program','support','law'])[1 + floor(random() * 16)::int], ' ')
      FROM generate_series(1, 90) WHERE g > 0), g, 'b' || g FROM generate_series(1, 40000) g`;
  const [{ mb }] = await prisma.$queryRaw<{ mb: number }[]>`SELECT (sum(length(text)) / 1e6)::float8 AS mb FROM document_blocks WHERE document_id = ${d.id}::uuid`;
  expect(mb).toBeGreaterThan(20);
  const started = performance.now();
  expect(await markedDocuments(w.org.id, [d.id])).toEqual([]);
  const ms = performance.now() - started;
  console.info(`scanned ${mb.toFixed(1)} MB in ${Math.round(ms)} ms`);
  // Half a second here. With look-arounds in the pattern it was ten and more.
  expect(ms).toBeLessThan(4_000);
  await prisma.documentBlock.updateMany({ where: { documentId: d.id, ordinal: 39_999 }, data: { text: "S//NF" } });
  expect(await markedDocuments(w.org.id, [d.id])).toEqual([d.id]);
}, 60_000);

it("isn't held up by a file made of near misses", async () => {
  const d = await prisma.document.create({ data: { orgId: w.org.id, projectId: home, title: "crafted", storageKey: randomUUID(), filename: "c.docx", contentType: "text/markdown", size: 1, uploadedById: who } });
  await prisma.$executeRaw`
    INSERT INTO document_blocks (org_id, document_id, kind, text, ordinal, anchor)
    SELECT ${w.org.id}::uuid, ${d.id}::uuid, 'PARAGRAPH', 'https://fedramp.gov and the law', g, 'n' || g FROM generate_series(1, 100000) g`;
  // The longest the event loop was held: everyone else's requests wait that long.
  let held = 0, last = performance.now();
  const beat = setInterval(() => { const now = performance.now(); held = Math.max(held, now - last); last = now; }, 5);
  const started = performance.now();
  const marked = await markedDocuments(w.org.id, [d.id]);
  clearInterval(beat);
  const ms = Math.round(performance.now() - started);
  console.info(`100,000 near misses: ${ms} ms, ${marked.length ? "ran out of time" : "judged plain"}, longest hold ${Math.round(held)} ms`);
  // Five seconds for each stage at the very most; and no one else kept waiting for long.
  expect(ms).toBeLessThan(12_000);
  expect(held).toBeLessThan(1_000);
}, 90_000);

it("shows nothing of a document it ran out of time to judge", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const slow = vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error("canceling statement due to statement timeout"));
  try {
    for (const [tool, args] of [["list_documents", at.list_documents.args], ["get_document", { documentId: plainDoc }]] as const) {
      expect(await via.executeTool(tool, args), tool).not.toMatch(/plainneighbour|ordinary|zz/);
    }
  } finally { slow.mockRestore(); quiet.mockRestore(); }
  // And it does stop: the limit is the database's own, for this one query.
  expect((await prisma.$queryRaw<{ statement_timeout: string }[]>`SHOW statement_timeout`)[0].statement_timeout).toBe("0");
});

it("gives ids and no text when a result can't be judged", async () => {
  const broken = vi.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("down"));
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const text = await via.executeTool("list_work_items", at.list_work_items.args);
    expect(text).toContain(far);
    expect(text).not.toMatch(/zz|plainneighbour/);
  } finally { broken.mockRestore(); quiet.mockRestore(); }
});

/** Kinds with no text beyond what the tool returns, or that only carry other records, each judged by its own id. */
const NOTHING_LEFT_BEHIND = new Set([
  "work_item_link", "work_item_transition", "search_result", "org_member", "project_member", "person", "team", "team_membership",
  "board", "ceremony", "ceremony_note", "ceremony_action", "kr_checkin", "key_result_link", "objective_dependency",
]);
/** Names and values only, or rows that always carry their id. */
const UNMAPPED = ["add_pm_comment", "create_risk", "describe_cql", "list_risks", "update_risk"];
it("covers every kind of record a tool here can return", () => {
  // With no kind on file a result is withheld whole or judged by its ids alone, so each is looked at by name.
  expect(MCP_TOOLS.map((t) => t.name).filter((n) => !TOOL_ENTITY[n]).sort()).toEqual(UNMAPPED);
  const kinds = MCP_TOOLS.map((t) => TOOL_ENTITY[t.name]).filter((k) => k !== undefined);
  expect([...new Set(kinds)].filter((k) => !JUDGED_WHOLE.has(k) && !NOTHING_LEFT_BEHIND.has(k))).toEqual([]);
});
