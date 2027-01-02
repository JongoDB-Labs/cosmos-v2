// @vitest-environment node
//
// A person is named for a decision in two places: the page where someone
// approves what an app asked, and the assistant's own confirmation. One table of
// names, looked up, stored and drawn by each, so neither can come to say less.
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
import { confirmationGate, type GateInput } from "@/lib/ai/confirmation";
import { confirmationViews, shownTargets, targetLabels } from "@/lib/ai/confirmation-view";
import { grantContext } from "@/lib/auth/oauth/grants.server";
import type { ConfirmationViewDto } from "@/lib/assistant/tool-status";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import { approvalView, propose } from "../approvals.server";
import { MCP_TOOLS, toolDefinition } from "../catalog";
import type { Person } from "../person-name";
import { ALL, world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
let me: { id: string }, real: { id: string; email: string }, them: { id: string; email: string }, p: { id: string }, team: { id: string };
let auth: AuthContext, conversationId: string;

const SAME = "someone else here has the same name", MIXED = "this name mixes alphabets";
/** What they call themselves; what is shown of it; what it warns of. Someone else here is "Dana Lee". */
const CASES: [typed: (real: string) => string, name: string, warns: string[]][] = [
  [() => "Sam Porter", "Sam Porter", []],
  [() => "Dana Lee", "Dana Lee", [SAME]],
  [(e) => `Dana Lee (${e})`, "Dana Lee", [SAME]],
  [(e) => `Dana Lee (${e.replace("@", " @ ")})`, "Dana Lee", [SAME]],
  [() => "Dana\u200B Lee", "Dana Lee", [SAME]],
  [() => "D\u00E1na Lee", "D\u00E1na Lee", [SAME]],
  [() => "D\u0430na Lee", "D\u0430na Lee", [MIXED]],
  [() => "\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432", "\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432", []],
  [() => "\u2060\u200B", "No name", []],
];
/** Each tool whose target is a person. */
const TOOLS = ["add_project_member", "remove_project_member", "add_team_member", "remove_team_member"] as const;

beforeAll(async () => {
  w = await world();
  [me, real, them] = [await w.person("OWNER"), await w.person("MEMBER"), await w.person("MEMBER")];
  await prisma.user.update({ where: { id: real.id }, data: { displayName: "Dana Lee" } });
  h.cookie = await createTestSession({ userId: me.id });
  p = await w.project("PSN");
  team = await prisma.team.create({ data: { orgId: w.org.id, projectId: p.id, name: "Crew" } });
  auth = { ...(await loadEffectivePermissions(w.org.id, me.id))!, orgId: w.org.id, userId: me.id } as AuthContext;
  conversationId = (await prisma.assistantConversation.create({ data: { orgId: w.org.id, userId: me.id } })).id;
});
afterAll(() => w.cleanup());

/** The same id as an app or a model might write it. The database takes each. */
const SPELLINGS: Record<string, (id: string) => string> = {
  "as it is": (id) => id,
  "in capitals": (id) => id.toUpperCase(),
  "in both": (id) => [...id].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join(""),
};
type Spell = (id: string) => string;
const argsOf = (tool: string, spell: Spell = (id) => id) => ({ projectId: spell(p.id), userId: spell(them.id), ...(tool.includes("team") && { teamId: spell(team.id) }) });
const textOf = (html: string) => html.replace(/<[^>]+>/g, "\n").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

const drawn = (html: string) => ({ html, text: textOf(html) });
/** The approval page, from an app's request to what is drawn. */
async function page(tool: string, spell?: Spell, args: Record<string, unknown> = argsOf(tool, spell)) {
  const g = await grantContext((await w.token(me.id, ALL)).grantId);
  if (g.refusal !== null) throw new Error(g.refusal);
  const asked = await propose({ ctx: g.ctx, access: g.access, credential: { kind: "oauth", id: g.grant.id, client: "spec" } }, MCP_TOOLS.find((t) => t.name === tool)!, args, "https://cosmos.test");
  expect(asked.isError, JSON.stringify(asked.value)).toBe(false);
  const view = (await approvalView(me, (asked.value as { actionId: string }).actionId))!;
  return { target: view.targets.find((t) => t.id === them.id)!, ...drawn(renderToStaticMarkup(createElement(ApprovalCard, { view }))) };
}

/** The assistant's own steps: what its model proposes, then the same call again once the person has said yes. */
const gateInput = async (tool: string, args: Record<string, unknown>) => {
  const said = await prisma.assistantMessage.create({ data: { conversationId, role: "USER", content: "go on" } });
  return {
    channel: { conversationId, runMessage: { id: said.id, createdAt: said.createdAt } } as GateInput["channel"],
    orgId: w.org.id, userId: me.id, toolName: tool, args, execInput: args, ctx: { orgId: w.org.id, userId: me.id, auth }, targets: toolDefinition(tool)!.confirmTargets,
  };
};
async function proposeInChat(tool: string, args: Record<string, unknown>) {
  const g = await confirmationGate(await gateInput(tool, args));
  if (g.kind !== "notice" || !g.created) throw new Error(JSON.stringify(g));
  const [view] = await confirmationViews({ orgId: w.org.id, userId: me.id, conversationId, auth, ids: [g.created.confirmationId] });
  return { view, token: g.forModel.confirmationToken as string };
}
/** The assistant's confirmation, from what its model proposes to what is drawn. */
async function chip(tool: string, spell?: Spell) {
  const { view } = await proposeInChat(tool, argsOf(tool, spell));
  return { target: view.targets!.find((t) => t.id === them.id)!, text: drawChip(view as ConfirmationViewDto) };
}
const chipElement = (view: ConfirmationViewDto) => createElement(
  ProposalActionsContext.Provider, { value: { views: { [view.id]: view }, onConfirm: () => undefined, onCancel: () => undefined, disabled: false } },
  createElement(ProposalControls, { proposal: { confirmationId: view.id, expiresAt: view.expiresAt ?? "", clickable: true }, toolName: view.toolName! }),
);
const drawChip = (view: ConfirmationViewDto) => textOf(renderToStaticMarkup(chipElement(view)));
const SURFACES = { "the approval page": page, "the assistant's confirmation": chip };

it.each(CASES.map(([typed, name, warns]) => [JSON.stringify(typed("…")), typed, name, warns] as const))("%s is told apart the same way in both", async (_, typed, name, warns) => {
  await prisma.user.update({ where: { id: them.id }, data: { displayName: typed(real.email) } });
  const person: Person = { email: them.email, sameName: warns.includes(SAME), mixedAlphabets: warns.includes(MIXED) };
  for (const tool of TOOLS) for (const [how, spell] of Object.entries(SPELLINGS)) {
    for (const [surface, draw] of Object.entries(SURFACES)) {
      const { target, text } = await draw(tool, spell);
      const at = `${surface}, ${tool}, ids ${how}`;
      expect(target, at).toEqual({ id: them.id, label: name, person });
      // Each on a line of its own, where a name can't reach.
      const lines = text.split("\n").map((l) => l.trim());
      const joined = text.replace(/\n+/g, "");
      expect(joined, at).toContain(`Signs in as: ${them.email}`);
      for (const warning of [SAME, MIXED]) expect(joined.includes(`Careful: ${warning}`), `${at}: ${warning}`).toBe(warns.includes(warning));
      expect(joined, at).not.toContain(real.email);
      expect(lines.some((l) => l.startsWith(name)) || lines.some((l) => l === `Target: ${name} (${them.id})`), at).toBe(true);
    }
  }
}, 60_000);

it("says the address is hidden where the viewer may not see addresses, and still warns", async () => {
  await prisma.user.update({ where: { id: them.id }, data: { displayName: `Dana Lee (${real.email})` } });
  // An API key without members:read: the one viewer the member list hides addresses from.
  const key = { ...auth, isApiKey: true, scopes: ["read", "items:write"] } as AuthContext;
  const look = async (a: AuthContext) => (await targetLabels("add_project_member", argsOf("add_project_member"), { orgId: w.org.id, userId: me.id, auth: a })).find((t) => t.id === them.id)!;
  const hidden = await look(key);
  expect(hidden).toEqual({ id: them.id, label: "Dana Lee", person: { email: null, sameName: true, mixedAlphabets: false } });
  expect((await look({ ...key, scopes: ["read", "members:read"] } as AuthContext)).person!.email).toBe(them.email);
  const drawn = [
    renderToStaticMarkup(createElement(ApprovalCard, { view: { id: "a", clientName: "c", orgName: "o", orgSlug: "o", status: "PENDING", tool: "add_project_member", args: {}, targetCount: 1, targets: [hidden], names: {}, facts: {}, result: null, problem: null, expiresAt: "", seen: "s" } })),
    drawChip({ id: "x", state: "pending", clickable: true, toolName: "add_project_member", args: {}, targets: [hidden] }),
  ].map((t) => textOf(t).replace(/\n+/g, ""));
  for (const text of drawn) {
    expect(text).toContain("Signs in as: hidden from you");
    expect(text).toContain(SAME);
    expect(text).not.toContain("@");
  }
});

/** Everything else the assistant's buttons act on, each with a name to show and how to make it go. */
const THINGS: Record<string, () => Promise<{ args: (spell: Spell) => Record<string, unknown>; id: string; label: string; gone: () => Promise<unknown> }>> = {
  delete_note: async () => {
    const n = await prisma.note.create({ data: { orgId: w.org.id, authorId: me.id, title: "Jotting", visibility: "PRIVATE" } });
    return { args: (x) => ({ noteId: x(n.id) }), id: n.id, label: "Jotting", gone: () => prisma.note.delete({ where: { id: n.id } }) };
  },
  share_note: async () => {
    const n = await prisma.note.create({ data: { orgId: w.org.id, authorId: me.id, title: "Jotting", visibility: "PRIVATE" } });
    return { args: (x) => ({ noteId: x(n.id), visibility: "ORG" }), id: n.id, label: "Jotting", gone: () => prisma.note.delete({ where: { id: n.id } }) };
  },
  delete_milestone: async () => {
    const m = await prisma.milestone.create({ data: { orgId: w.org.id, projectId: p.id, title: "Gate", dueDate: new Date("2027-02-01") } });
    return { args: (x) => ({ projectId: x(p.id), milestoneId: x(m.id) }), id: m.id, label: "Gate", gone: () => prisma.milestone.delete({ where: { id: m.id } }) };
  },
  delete_comment: async () => {
    const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
    const i = await createFixtureWorkItem({ orgId: w.org.id, projectId: p.id, title: "t", columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
    const c = await prisma.comment.create({ data: { orgId: w.org.id, workItemId: i.id, authorId: me.id, content: "Said so" } });
    return { args: (x) => ({ commentId: x(c.id) }), id: c.id, label: "Said so", gone: () => prisma.comment.delete({ where: { id: c.id } }) };
  },
  ...Object.fromEntries((["add_project_member", "remove_project_member", "add_team_member", "remove_team_member"] as const).map((tool) => [tool, async () => {
    const t = await w.person("MEMBER");
    await prisma.user.update({ where: { id: t.id }, data: { displayName: "Kim Park" } });
    return {
      args: (x: Spell) => ({ ...argsOf(tool, x), userId: x(t.id) }), id: t.id, label: "Kim Park",
      gone: () => prisma.orgMember.updateMany({ where: { orgId: w.org.id, userId: t.id }, data: { removedAt: new Date() } }),
    };
  }])),
};

it.each(Object.keys(THINGS))("%s: in chat an id in any spelling is the same thing shown, agreed to and run", async (tool) => {
  const thing = await THINGS[tool]();
  const plain = thing.args((id) => id);
  for (const [how, spell] of Object.entries(SPELLINGS)) {
    const { view, token } = await proposeInChat(tool, thing.args(spell));
    expect(view.args, how).toEqual(plain);
    expect(view.targets!.find((t) => t.id === thing.id)?.label, how).toBe(thing.label);
    expect(view.unnamed, how).toBeUndefined();
    expect(drawChip(view as ConfirmationViewDto), how).toContain("Confirm");
    // Said again in yet another spelling, it is still the call they agreed to, and runs as it was shown.
    const again = thing.args(SPELLINGS["in capitals"]);
    const go = await confirmationGate(await gateInput(tool, { ...again, confirmationToken: token }));
    expect(go, how).toMatchObject({ kind: "proceed", execInput: plain });
  }
});

it.each(Object.keys(THINGS))("%s: in chat, what can't be named can be cancelled and not confirmed, by button or by reply", async (tool) => {
  const thing = await THINGS[tool]();
  const { view: before, token } = await proposeInChat(tool, thing.args((id) => id));
  await thing.gone();
  const [view] = await confirmationViews({ orgId: w.org.id, userId: me.id, conversationId, auth, ids: [before.id] });
  expect(view.unnamed).toBe(true);
  const drawn = renderToStaticMarkup(chipElement(view as ConfirmationViewDto));
  expect(drawn).not.toContain(`aria-label="Confirm `);
  expect(drawn).toContain(`aria-label="Cancel `);
  expect(textOf(drawn)).toContain("it can't be confirmed here");
  const go = await confirmationGate(await gateInput(tool, { ...thing.args((id) => id), confirmationToken: token }));
  expect(go).toMatchObject({ kind: "notice", forModel: { error: expect.stringContaining("can't be confirmed in chat") } });
  expect((await prisma.assistantConfirmation.findUniqueOrThrow({ where: { id: before.id } })).usedAt).toBeNull();
});

it("in chat, a thing with no name anyone could see can't be confirmed either; a note the whole organization reads can", async () => {
  const note = (title: string, authorId: string, visibility: "PRIVATE" | "PROJECT") => prisma.note.create({ data: { orgId: w.org.id, authorId, title, visibility } });
  const blank = await proposeInChat("delete_note", { noteId: (await note("\u200B\u2060", me.id, "PRIVATE")).id });
  expect(blank.view).toMatchObject({ unnamed: true, targets: [{ label: "(no visible name)" }] });
  const read = await proposeInChat("delete_note", { noteId: (await note("Everyone's", them.id, "PROJECT")).id });
  expect(read.view.unnamed).toBeUndefined();
  const shut = await proposeInChat("delete_note", { noteId: (await note("Theirs", them.id, "PRIVATE")).id });
  expect(shut.view).toMatchObject({ unnamed: true, targets: [{ label: null }] });
});

it("names a note or a comment only to someone its own rule lets read it, in both", async () => {
  // The organization took reading notes away from everyone; an owner's own session passes that.
  const shut = await w.person("MEMBER");
  await prisma.orgSecuritySettings.create({ data: { orgId: w.org.id, actionRestrictions: [{ effect: "deny", actions: ["NOTE_READ"], conditions: [] }] } });
  const theirs = { ...(await loadEffectivePermissions(w.org.id, shut.id))!, orgId: w.org.id, userId: shut.id } as AuthContext;
  expect(theirs.permissions & Permission.NOTE_READ).toBe(0n);
  const note = (authorId: string, visibility: "PRIVATE" | "PROJECT" | "ORG") => prisma.note.create({ data: { orgId: w.org.id, authorId, title: "zzTitle", content: "zzBody", visibility } });
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const i = await createFixtureWorkItem({ orgId: w.org.id, projectId: p.id, title: "t", columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  const comment = (data: object) => prisma.comment.create({ data: { orgId: w.org.id, workItemId: i.id, authorId: me.id, content: "zzSaid", ...data } });
  const look = async (who: AuthContext, tool: string, args: Record<string, unknown>) => (await targetLabels(tool, args, { orgId: w.org.id, userId: who.userId, auth: who }))[0].label;

  // Not even the ones everyone else reads, nor their own.
  for (const [author, visibility] of [[me.id, "ORG"], [me.id, "PROJECT"], [shut.id, "PRIVATE"], [shut.id, "ORG"]] as const) {
    const { id } = await note(author, visibility);
    for (const tool of ["delete_note", "share_note"]) expect(await look(theirs, tool, { noteId: id }), `${tool} ${visibility}`).toBeNull();
    expect(await look(auth, "delete_note", { noteId: id }), visibility).toBe(author === me.id || visibility === "ORG" ? "zzTitle" : null);
  }
  // A comment a moderator hid, or one marked above what the organization reads, is as closed here as in its ticket.
  expect(await look(auth, "delete_comment", { commentId: (await comment({})).id })).toBe("zzSaid");
  for (const data of [{ hiddenAt: new Date() }, { deletedAt: new Date() }, { visibility: "INTERNAL" }, { classification: "CUI" }]) {
    expect(await look(auth, "delete_comment", { commentId: (await comment(data)).id }), JSON.stringify(data)).toBeNull();
  }

  // And all the way through the page: no title, no text, no Approve.
  const { id } = await note(me.id, "ORG");
  const g = await grantContext((await w.token(shut.id, ALL)).grantId);
  if (g.refusal !== null) throw new Error(g.refusal);
  const asked = await propose({ ctx: g.ctx, access: g.access, credential: { kind: "oauth", id: g.grant.id, client: "spec" } }, MCP_TOOLS.find((t) => t.name === "delete_note")!, { noteId: id }, "https://cosmos.test");
  const before = h.cookie;
  h.cookie = await createTestSession({ userId: shut.id });
  try {
    const view = (await approvalView(shut, (asked.value as { actionId: string }).actionId))!;
    expect(view.problem).not.toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/zzTitle|zzBody/);
    expect(renderToStaticMarkup(createElement(ApprovalCard, { view }))).not.toMatch(/zzTitle|zzBody|>Approve</);
  } finally {
    h.cookie = before;
    await prisma.orgSecuritySettings.delete({ where: { orgId: w.org.id } });
  }
});

it("says which project a team or a milestone is in, in both, by the same lookup", async () => {
  const m = await prisma.milestone.create({ data: { orgId: w.org.id, projectId: p.id, title: "Gate", dueDate: new Date("2027-02-01") } });
  const project = { name: "Project PSN", key: "PSN" };
  for (const [tool, args, id] of [["delete_milestone", { projectId: p.id, milestoneId: m.id }, m.id], ["add_team_member", argsOf("add_team_member"), team.id]] as const) {
    const { view } = await proposeInChat(tool, args);
    expect(view.targets!.find((t) => t.id === id), tool).toMatchObject({ project });
    const text = drawChip(view as ConfirmationViewDto).replace(/\n+/g, "");
    expect(text, tool).toContain("Project: Project PSN");
    expect(text, tool).toContain("Project key: PSN");
    expect(text, tool).not.toContain(p.id);
  }
  expect((await page("add_team_member")).text.replace(/\n+/g, "")).toContain("Project key: PSN");
});

it("doesn't call two people without a usable name namesakes, and a name can't block what is about its owner", async () => {
  const other = await w.person("MEMBER");
  const call = (id: string, displayName: string) => prisma.user.update({ where: { id }, data: { displayName } });
  await call(other.id, "\u200B");
  for (const typed of ["\u2060", "someone@else.test"]) {
    await call(them.id, typed);
    for (const draw of Object.values(SURFACES)) expect((await draw("add_project_member")).target, JSON.stringify(typed)).toMatchObject({ label: "No name", person: { email: them.email, sameName: false } });
  }
  // The words the page itself uses for a thing with no name.
  await call(them.id, "(no visible name)");
  const asked = await page("add_project_member");
  expect(asked.target.label).toBe("(no visible name)");
  expect(asked.html).toContain(">Approve<");
  expect((await chip("add_project_member")).text).toContain("Confirm");
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const i = await createFixtureWorkItem({ orgId: w.org.id, projectId: p.id, title: "t", columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  expect((await page("bulk_update_work_items", undefined, { ids: [i.id], assigneeId: them.id })).html).toContain(">Approve<");
});

it("says why a private note or a closed comment can't be deleted here, and who can do something about it, without saying which it is", async () => {
  const author = await w.person("MEMBER");
  const note = await prisma.note.create({ data: { orgId: w.org.id, authorId: author.id, title: "zzTheirs", visibility: "PRIVATE" } });
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const i = await createFixtureWorkItem({ orgId: w.org.id, projectId: p.id, title: "t", columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  const comment = (data: object) => prisma.comment.create({ data: { orgId: w.org.id, workItemId: i.id, authorId: me.id, content: "zzMine", ...data } });
  const NOTE = "Only its author can open or delete a private note", COMMENT = "isn't shown in its ticket either";
  const nowhere = "00000000-0000-4000-8000-000000000000";
  for (const [tool, args, why] of [
    ["delete_note", { noteId: note.id }, NOTE], ["delete_note", { noteId: nowhere }, NOTE],
    ["delete_comment", { commentId: (await comment({ hiddenAt: new Date() })).id }, COMMENT], ["delete_comment", { commentId: (await comment({ classification: "CUI" })).id }, COMMENT],
    ["delete_comment", { commentId: nowhere }, COMMENT],
  ] as const) {
    const { view, token } = await proposeInChat(tool, args);
    const drawn = drawChip(view as ConfirmationViewDto);
    expect(drawn.replace(/\n+/g, " "), tool).toContain(why);
    expect(drawn).not.toMatch(/zz/);
    const go = await confirmationGate(await gateInput(tool, { ...args, confirmationToken: token }));
    expect(go, tool).toMatchObject({ kind: "notice", forModel: { error: expect.stringContaining(why) } });
    const asked = await page(tool, undefined, args);
    expect(asked.text.replace(/\n+/g, " "), tool).toContain(why);
    expect(asked.html).not.toMatch(/zz|>Approve</);
  }
  expect(await prisma.note.count({ where: { id: note.id } })).toBe(1);
  // Nothing of the sort about other things.
  const gone = await proposeInChat("delete_milestone", { projectId: p.id, milestoneId: nowhere });
  expect(drawChip(gone.view as ConfirmationViewDto)).not.toMatch(/private note|ticket either/);
});

it("answers the same for what the viewer can't read as for what isn't there: not even which project it is in", async () => {
  const author = await w.person("MEMBER"), viewer = await w.person("MEMBER");
  const closed = await w.project("PSC", true);
  const typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null } })).id;
  const i = await createFixtureWorkItem({ orgId: w.org.id, projectId: p.id, title: "t", columnKey: "todo", workItemTypeId: typeId, createdById: me.id });
  const org = { orgId: w.org.id };
  const comment = await prisma.comment.create({ data: { ...org, workItemId: i.id, authorId: author.id, content: "zz", hiddenAt: new Date() } });
  const filter = await prisma.savedView.create({ data: { ...org, ownerId: author.id, name: "zz private", visibility: "PRIVATE", projectId: p.id } });
  const meeting = await prisma.syncMeeting.create({ data: { ...org, projectId: closed.id, title: "zz", meetingDate: new Date("2027-01-05"), createdById: me.id } });
  const note = await prisma.note.create({ data: { ...org, authorId: author.id, title: "zz", visibility: "PRIVATE" } });
  const theirs = { ...(await loadEffectivePermissions(w.org.id, viewer.id))!, ...org, userId: viewer.id } as AuthContext;
  const nowhere = "00000000-0000-4000-8000-000000000000";

  const before = h.cookie;
  h.cookie = await createTestSession({ userId: viewer.id });
  try {
    for (const [tool, key, id] of [["delete_comment", "commentId", comment.id], ["delete_saved_view", "viewId", filter.id], ["delete_meeting", "meetingId", meeting.id], ["delete_note", "noteId", note.id]] as const) {
      // What both cards are made from, then the whole of the page; the id asked about is the one thing that may differ.
      const plain = (v: unknown, asked: string) => JSON.parse(JSON.stringify(v).replaceAll(asked, "ID"));
      const look = async (asked: string) => plain(await shownTargets(tool, { [key]: asked }, { ...org, userId: viewer.id, auth: theirs }), asked);
      expect(await look(id), tool).toEqual([{ id: "ID", label: null, project: null }]);
      expect(await look(id), tool).toEqual(await look(nowhere));
      const view = async (asked: string) => {
        const g = await grantContext((await w.token(viewer.id, ALL)).grantId);
        if (g.refusal !== null) throw new Error(g.refusal);
        const r = await propose({ ctx: g.ctx, access: g.access, credential: { kind: "oauth", id: g.grant.id, client: "spec" } }, MCP_TOOLS.find((t) => t.name === tool)!, { [key]: asked }, "https://cosmos.test");
        const { id: _id, expiresAt: _at, seen: _seen, ...rest } = (await approvalView(viewer, (r.value as { actionId: string }).actionId))!;
        return plain(rest, asked);
      };
      expect(await view(id), `${tool}, the page`).toEqual(await view(nowhere));
    }
  } finally { h.cookie = before; }
});
