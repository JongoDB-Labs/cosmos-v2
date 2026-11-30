// @vitest-environment node
//
// The page context through the REAL agent loop: the ids the client reports are
// checked with the loop's `scopedAuth` (the caller's context narrowed by the
// agent policy's project allowlist), never with the raw `opts.auth`. Only the
// model (a stub that reads the system prompt) and the audit sink are doubled.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

const { runModelTurn, logEgressDecision, getAgentPolicy } = vi.hoisted(() => ({
  runModelTurn: vi.fn(),
  logEgressDecision: vi.fn(),
  getAgentPolicy: vi.fn(),
}));
vi.mock("../egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn, logEgressDecision }));
vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<object>()), logAudit: vi.fn() }));
vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: vi.fn().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false }),
}));
vi.mock("../policy", () => ({ getAgentPolicy }));

import { prisma } from "@/lib/db/client";
import { memberToolCtx } from "@/lib/testing/tool-auth";
import type { AuthContext } from "@/lib/rbac/check";
import { runAgentLoop } from "../agent-loop";
import type { PageContextAccepted, PageContextInput } from "../page-context";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const k = stamp.slice(-4).toUpperCase();
let orgId = "", userId = "", P = "", Q = "", board = "", item = "";
let auth: AuthContext;
const permissive = { allowedTools: null, deniedTools: [], deniedDomains: [], maxResultLimit: null, allowedProjectIds: null };

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `pcl ${stamp}`, slug: `pcl-${stamp}` } })).id;
  userId = (await prisma.user.create({ data: { email: `pcl-${stamp}@example.com`, displayName: "pcl" } })).id;
  await prisma.orgMember.create({ data: { orgId, userId, role: "ADMIN" } });
  P = (await prisma.project.create({ data: { orgId, name: "Loop P", key: `LP${k}` } })).id;
  Q = (await prisma.project.create({ data: { orgId, name: "Loop Q", key: `LQ${k}` } })).id;
  await prisma.workflowStatus.create({ data: { orgId, projectId: P, key: "todo", name: "To Do", category: "TODO" } });
  board = (await prisma.board.create({ data: { orgId, projectId: P, name: "Kanban", type: "KANBAN" } })).id;
  const type = (await prisma.workItemType.create({ data: { orgId, key: `t-${stamp}`, name: "Task" } })).id;
  item = (await prisma.workItem.create({
    data: { orgId, projectId: P, workItemTypeId: type, createdById: userId, title: "loop item", description: "", columnKey: "todo", ticketNumber: 1 },
  })).id;
  auth = (await memberToolCtx(orgId, userId)).auth!;
});

afterAll(async () => {
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  if (userId) await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
});

async function run(pageContext: PageContextInput, a: AuthContext = auth) {
  runModelTurn.mockReset();
  runModelTurn.mockResolvedValue({ text: "ok", toolUses: [], stopReason: "end_turn" });
  let accepted: PageContextAccepted | null = null;
  await runAgentLoop({
    orgId, userId, auth: a, tenantClass: "commercial", conversationId: `pcl-${stamp}`,
    systemPrompt: "sys", initialPrompt: "move this to done",
    pageContext, onPageContext: (x) => { accepted = x; },
  });
  return { system: (runModelTurn.mock.calls[0][0] as { system: string }).system, accepted: accepted as PageContextAccepted | null };
}

describe("agent loop: page context (e2e DB)", () => {
  it("control: with no policy the project, board and item reach the prompt", async () => {
    getAgentPolicy.mockResolvedValue(permissive);
    const r = await run({ projectId: P, boardId: board, workItemId: item, page: "board" });
    expect(r.system).toContain(`- Project id: ${P}`);
    expect(r.system).toContain(`- Board id: ${board}`);
    expect(r.system).toContain(`- Work item id: ${item}`);
    expect(r.accepted).toEqual({ projectId: P, boardId: board, workItemId: item, filters: false });
  });

  it("(a) a policy project allowlist that excludes the project drops the project, board and item", async () => {
    getAgentPolicy.mockResolvedValue({ ...permissive, allowedProjectIds: [Q] });
    const r = await run({ projectId: P, boardId: board, workItemId: item });
    expect(r.system).not.toContain(P);
    expect(r.system).not.toContain(board);
    expect(r.system).not.toContain(item);
    expect(r.accepted).toEqual({ projectId: false, boardId: false, workItemId: false, filters: false });
  });

  it("(b) a key whose project ceiling excludes the board's project drops the board", async () => {
    getAgentPolicy.mockResolvedValue(permissive);
    const key: AuthContext = { ...auth, isApiKey: true, projectScope: [Q], ownerPermissions: auth.permissions };
    const r = await run({ boardId: board, workItemId: item }, key);
    expect(r.system).not.toContain(board);
    expect(r.system).not.toContain(item);
  });
});
