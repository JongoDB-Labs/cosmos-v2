// @vitest-environment node
//
// What others read as a person's judgement, an app can't write. Every write tool
// is listed with what it is, so a new one fails here until someone has decided.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { executeTool } from "@/lib/ai/tool-executor";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { MCP_TOOLS, toolDefinition } from "../catalog";
import { world } from "./harness";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const GUARDED = {
  create_change_request: "its status can be a decision: approved, rejected, implemented",
  update_change_request: "the same; and a decided one is what was decided on, so none of it changes",
  create_deliverable: "its status can be the customer's answer: accepted, rejected, sent back",
  update_deliverable: "the same; and an accepted or rejected one doesn't change",
  update_risk: "mitigated says the mitigation worked, and closed accepts what is left of the risk",
  update_compliance_control: "every status is an assessment, recorded with the assessor's name and the date",
} as const;

const NOT_A_SIGN_OFF: Record<string, string> = {
  create_work_item: "work, and where it starts",
  update_work_item: "work as it goes",
  transition_item: "moves work along, by the project's own workflow rules, which bind the app as they bind the person",
  archive_work_item: "puts work out of sight, and back",
  add_comment: "someone's words, marked as written through the app",
  link_items: "says two things are related",
  update_project: "a project's name and description, and archiving it, which is undone the same way",
  create_feedback: "a suggestion; its status is set elsewhere, and no tool here does",
  create_project: "starts something",
  create_interval: "a plan",
  update_interval: "a plan, and whether it is running. Completing it properly, with its report, is not offered",
  create_milestone: "a plan",
  update_milestone: "progress: reached or missed is what happened",
  create_objective: "a plan",
  update_objective: "progress against a plan",
  create_key_result: "a measure",
  update_key_result: "a measure's value, and progress",
  add_kr_checkin: "a progress report. Its confidence is an estimate, and can be given again any day",
  link_key_result_item: "says what work counts toward a measure",
  create_goal: "a plan",
  update_goal: "progress against a plan",
  create_kpi: "a measure",
  update_kpi: "a measure's value",
  create_meeting: "an entry in Cosmos; it invites nobody",
  update_meeting: "its details; held or cancelled is what happened",
  create_note: "private words",
  update_note: "words",
  add_pm_comment: "someone's words, marked as written through the app",
  create_saved_view: "a filter",
  update_saved_view: "a filter",
  promote_ceremony_action: "turns an agreed action into a ticket",
  create_risk: "raises one. It opens as open, and has no status to give",
  create_blocker: "raises one",
  update_blocker: "progress: resolved says the way is clear, and anyone can open it again",
  add_objective_dependency: "a plan",
  add_ceremony_note: "someone's words",
  update_ceremony_note: "someone's words",
  add_ceremony_action: "what was agreed to do",
  update_ceremony_action: "what was agreed to do",
  create_board: "a view of work",
  update_board: "a view of work",
  set_board_columns: "a view of work",
  log_time: "a draft entry. Submitting and approving time are not offered",
};

it("has a decision for every tool that writes", () => {
  const writes = MCP_TOOLS.filter((t) => t.write && !(t as { approval?: boolean }).approval).map((t) => t.name);
  expect([...Object.keys(GUARDED), ...Object.keys(NOT_A_SIGN_OFF)].sort()).toEqual([...writes].sort());
});

it("has looked again at any tool that comes to take a word of signing off", () => {
  const SIGNS = /\b(approv|accept|reject|assess|certif|attest|sign(ed)?.?off|waive|verif)/i;
  const suspects = Object.keys(NOT_A_SIGN_OFF).filter((name) => {
    const { properties } = toolDefinition(name)!.input_schema as { properties: Record<string, { enum?: string[]; description?: string }> };
    return Object.entries(properties).some(([k, p]) => SIGNS.test(k) || p.enum?.some((v) => SIGNS.test(v)) || SIGNS.test(p.description ?? ""));
  });
  expect(suspects).toEqual([]);
});

describe("what an app is refused, and the assistant in Cosmos is not", () => {
  let w: Awaited<ReturnType<typeof world>>;
  let p: { id: string }, me: { id: string };
  let run: (who: "app" | "cosmo", name: string, args: Record<string, unknown>) => Promise<{ error?: string }>;

  beforeAll(async () => {
    w = await world();
    me = await w.person("OWNER");
    p = await w.project("SGN");
    const auth = { ...(await loadEffectivePermissions(w.org.id, me.id))!, orgId: w.org.id, userId: me.id } as AuthContext;
    run = async (who, name, args) =>
      (await executeTool(name, args, { orgId: w.org.id, userId: me.id, auth, offered: new Set([name]), ...(who === "app" && { insideCosmosOnly: true }) })) as { error?: string };
  });
  afterAll(() => w.cleanup());

  const at = () => ({ orgId: w.org.id, projectId: p.id });
  const KINDS = {
    change_request: {
      tool: "update_change_request", key: "changeId", make: (status: string) => prisma.changeRequest.create({ data: { ...at(), code: `C-${Math.random()}`, title: "t", status: status as "SUBMITTED" } }),
      status: async (id: string) => (await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status,
      open: "SUBMITTED", free: ["UNDER_REVIEW", "WITHDRAWN"], judged: ["APPROVED", "REJECTED", "IMPLEMENTED"], settled: ["APPROVED", "REJECTED", "IMPLEMENTED"], edit: { title: "x" },
    },
    deliverable: {
      tool: "update_deliverable", key: "deliverableId", make: (status: string) => prisma.deliverable.create({ data: { ...at(), code: `D-${Math.random()}`, title: "t", status: status as "SUBMITTED" } }),
      status: async (id: string) => (await prisma.deliverable.findUniqueOrThrow({ where: { id } })).status,
      open: "REVISION_REQUIRED", free: ["IN_PROGRESS", "SUBMITTED", "IN_GOVT_REVIEW"], judged: ["ACCEPTED", "ACCEPTED_WITH_COMMENTS", "REJECTED"],
      settled: ["ACCEPTED", "ACCEPTED_WITH_COMMENTS", "REJECTED"], edit: { baselineDue: "2027-03-01T00:00:00Z" },
    },
    risk: {
      tool: "update_risk", key: "riskId",
      make: (status: string) => prisma.risk.create({ data: { ...at(), code: `R-${Math.random()}`, title: "t", status: status as "OPEN" } as never }),
      status: async (id: string) => (await prisma.risk.findUniqueOrThrow({ where: { id } })).status,
      open: "OPEN", free: ["MONITORING", "MITIGATING", "ESCALATED"], judged: ["MITIGATED", "CLOSED"], settled: ["CLOSED"], edit: { mitigation: "x" },
    },
  };

  it.each(Object.keys(KINDS) as (keyof typeof KINDS)[])("%s", async (kind) => {
    const k = KINDS[kind];
    const call = (who: "app" | "cosmo", id: string, change: object) => run(who, k.tool, { projectId: p.id, [k.key]: id, ...change });
    for (const to of k.judged) {
      const { id } = await k.make(k.open);
      expect((await call("app", id, { status: to })).error, `app to ${to}`).toContain("by a person");
      expect(await k.status(id)).toBe(k.open);
      expect((await call("cosmo", id, { status: to })).error, `cosmo to ${to}`).toBeUndefined();
      expect(await k.status(id)).toBe(to);
    }
    for (const to of k.free) {
      const { id } = await k.make(k.open);
      expect((await call("app", id, { status: to })).error, `app to ${to}`).toBeUndefined();
      expect(await k.status(id)).toBe(to);
    }
    for (const from of k.settled) {
      const { id } = await k.make(from);
      for (const change of [k.edit, { status: k.free[0] }, { status: from }]) expect((await call("app", id, change)).error, `${from} ${JSON.stringify(change)}`).toContain("by a person");
      expect((await call("cosmo", id, k.edit)).error).toBeUndefined();
    }
    const open = await k.make(k.open);
    expect((await call("app", open.id, k.edit)).error).toBeUndefined();
  });

  it("a compliance control: never its status, nor the assessor's name and date; its notes and due date are fine", async () => {
    const made = await prisma.complianceControl.create({ data: { orgId: w.org.id, framework: "CMMC_L2", controlId: "AC.9", title: "t" } });
    const row = () => prisma.complianceControl.findUniqueOrThrow({ where: { id: made.id } });
    for (const status of ["IN_PROGRESS", "IMPLEMENTED", "PARTIALLY_IMPLEMENTED", "NOT_APPLICABLE", "FAILED"]) {
      expect((await run("app", "update_compliance_control", { controlId: "AC.9", status })).error, status).toContain("by a person");
    }
    expect((await run("app", "update_compliance_control", { controlId: "AC.9", notes: "Waiting on evidence", dueDate: "2027-03-01" })).error).toBeUndefined();
    expect(await row()).toMatchObject({ status: "NOT_ASSESSED", notes: "Waiting on evidence", assessedById: null, assessedAt: null });
    // It isn't offered the argument either.
    expect(MCP_TOOLS.find((t) => t.name === "update_compliance_control")!.without).toContain("status");
    expect((await run("cosmo", "update_compliance_control", { controlId: "AC.9", status: "IMPLEMENTED" })).error).toBeUndefined();
    expect(await row()).toMatchObject({ status: "IMPLEMENTED", assessedById: me.id });
    // Once assessed, an app can't send it back to unassessed.
    expect((await run("app", "update_compliance_control", { controlId: "AC.9", status: "NOT_ASSESSED" })).error).toContain("by a person");
  });

  it("new ones can't be born signed off", async () => {
    for (const [tool, statuses] of [["create_change_request", KINDS.change_request.judged], ["create_deliverable", [...KINDS.deliverable.judged, "REVISION_REQUIRED"]]] as const) {
      for (const status of statuses) expect((await run("app", tool, { projectId: p.id, title: "born", status })).error, `${tool} ${status}`).toContain("by a person");
    }
    expect(await prisma.changeRequest.count({ where: { ...at(), title: "born" } }) + await prisma.deliverable.count({ where: { ...at(), title: "born" } })).toBe(0);
  });

  it("taking a risk back from mitigated is the app's to do, and is logged from what to what", async () => {
    const { id } = await KINDS.risk.make("MITIGATED");
    expect((await run("app", "update_risk", { projectId: p.id, riskId: id, status: "MONITORING" })).error).toBeUndefined();
    const logged = await prisma.activity.findMany({ where: { orgId: w.org.id, subjectId: id }, select: { field: true, oldValue: true, newValue: true } });
    expect(logged).toEqual([{ field: "status", oldValue: "MITIGATED", newValue: "MONITORING" }]);
  });

  it("every change to a deliverable is in its activity log, its dates and description too", async () => {
    const { id } = await KINDS.deliverable.make("IN_PROGRESS");
    expect((await run("app", "update_deliverable", { projectId: p.id, deliverableId: id, description: "now this", baselineDue: "2027-03-01T00:00:00Z", actualSubmission: "2027-02-01T00:00:00Z" })).error).toBeUndefined();
    const logged = await prisma.activity.findMany({ where: { orgId: w.org.id, subjectId: id }, select: { field: true, newValue: true } });
    expect(logged.map((l) => l.field).sort()).toEqual(["actualSubmission", "baselineDue", "description"]);
    expect(logged.find((l) => l.field === "baselineDue")!.newValue).toContain("2027-03-01");
  });
});
