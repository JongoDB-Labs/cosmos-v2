// @vitest-environment node
//
// The item cap against a real database: in one agent run at most 3 item-creating
// calls may create an item, and the next one is refused before it runs. The real
// loop and executors; the model is doubled.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

const h = vi.hoisted(() => ({ runModelTurn: vi.fn() }));
vi.mock("../egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn: h.runModelTurn, logEgressDecision: vi.fn() }));
vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<object>()), logAudit: vi.fn(async () => undefined) }));
vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: vi.fn(async () => ({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false })),
}));
vi.mock("../policy", () => ({
  getAgentPolicy: vi.fn(async () => ({ allowedTools: null, deniedTools: [], deniedDomains: [], maxResultLimit: null, allowedProjectIds: null })),
}));

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import type { ToolContext } from "../executors/_ctx";
import { openCeremonyTool, addCeremonyActionTool } from "../executors/ceremonies";
import { runAgentLoop } from "../agent-loop";
import { capRefusal } from "../item-creating";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const userIds: string[] = [];
let orgId = "", projectId = "", typeId = "", intervalId = "", boardId = "";
let owner: ToolContext;

type Out = Record<string, unknown> & { error?: string };
type ToolUse = { name: string; input: Record<string, unknown> };

/** One run: each entry is one model turn's tool calls; then the model stops. Returns what the model got back. */
async function run(turns: ToolUse[][]) {
  h.runModelTurn.mockReset();
  let n = 0;
  for (const t of turns) {
    h.runModelTurn.mockImplementationOnce(async () => ({ text: "", toolUses: t.map((c) => ({ id: `tu-${n++}`, ...c })), stopReason: "tool_use" }));
  }
  h.runModelTurn.mockResolvedValueOnce({ text: "done", toolUses: [], stopReason: "end_turn" });
  const res = await runAgentLoop({
    orgId, userId: owner.userId, auth: owner.auth, tenantClass: "commercial",
    conversationId: crypto.randomUUID(), systemPrompt: "sys", initialPrompt: "hi",
  });
  const last = h.runModelTurn.mock.calls.at(-1)![0] as { messages: { role: string; content: unknown }[] };
  const results: Out[] = [];
  for (const m of last.messages) {
    if (Array.isArray(m.content)) for (const b of m.content as { type: string; content: string }[]) if (b.type === "tool_result") results.push(JSON.parse(b.content));
  }
  return { res, results };
}
const create = (title: string): ToolUse => ({ name: "create_work_item", input: { projectId, title, workItemTypeId: typeId } });
const itemCount = () => prisma.workItem.count({ where: { projectId } });

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${name}-${stamp}@item-cap.test`, displayName: name } });
  userIds.push(u.id);
  return u.id;
}

beforeAll(async () => {
  const ownerId = await user("owner");
  orgId = (await prisma.organization.create({ data: { name: `cap ${stamp}`, slug: `cap-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId: ownerId, role: "OWNER" } });
  projectId = (await prisma.project.create({ data: { orgId, name: "Cap", key: `CAP${stamp.slice(-4).toUpperCase()}` } })).id;
  typeId = (await prisma.workItemType.create({ data: { orgId, key: `task-${stamp}`, name: "Task" } })).id;
  await ensureFixtureStatuses(projectId, ["todo"]);
  await prisma.board.create({
    data: { orgId, projectId, name: "Delivery", type: "KANBAN", columns: { create: [{ key: "todo", name: "To do", category: "TODO", sortOrder: 0 }] } },
  });
  boardId = (await prisma.board.create({
    data: {
      orgId, projectId, name: "Retro", type: "SPRINT_REVIEW",
      columns: { create: [{ key: "went_well", name: "Went well", sortOrder: 0 }] },
    },
  })).id;
  intervalId = (await prisma.interval.create({
    data: { orgId, projectId, number: 1, name: "Sprint 1", status: "ACTIVE", startDate: new Date("2026-01-05"), endDate: new Date("2026-01-16") },
  })).id;
  owner = await memberToolCtx(orgId, ownerId);
}, 120_000);

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
});

describe("item cap (real executors)", () => {
  it("4 creates: 3 items in the database, the 4th refused with the draft pointer", async () => {
    const before = await itemCount();
    const { results } = await run([[create("a"), create("b"), create("c"), create("d")]]);
    expect(results.slice(0, 3).every((r) => r.error === undefined)).toBe(true);
    expect(results[3]).toEqual(capRefusal("create_work_item"));
    expect(await itemCount()).toBe(before + 3);
  });

  it("3 creates, then a promote: refused, and the action is not promoted", async () => {
    const opened = (await openCeremonyTool({ projectId, intervalId, boardId, kind: "REVIEW" }, owner)) as Out;
    expect(opened.error).toBeUndefined();
    const ceremonyId = (opened.ceremony as { id: string }).id;
    const added = (await addCeremonyActionTool({ projectId, intervalId, ceremonyId, text: "write the runbook" }, owner)) as Out;
    expect(added.error).toBeUndefined();
    const actionId = (added.action as { id: string } | undefined)?.id ?? (added.id as string);

    const before = await itemCount();
    const { results } = await run([
      [create("e"), create("f"), create("g")],
      [{ name: "promote_ceremony_action", input: { projectId, intervalId, actionId } }],
    ]);
    expect(results[3]).toEqual(capRefusal("promote_ceremony_action"));
    expect(await itemCount()).toBe(before + 3);
    expect((await prisma.retroActionItem.findUniqueOrThrow({ where: { id: actionId } })).workItemId).toBeNull();
  });
});
