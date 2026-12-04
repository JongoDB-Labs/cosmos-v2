// SECURITY: a withheld value (a handle) never leaves Cosmos. A tool that sends
// outside (every connector tool, and the link fetchers) is refused when its
// arguments carry a handle anywhere, before anything is resolved, whatever the
// classification ceiling. In a gov org with no classification rows a handle is
// UNCLASSIFIED, so the write-path taint check alone would let it through.
import { describe, it, expect, vi, beforeEach } from "vitest";

const { runModelTurn, executeTool, effectiveCeiling, conservativeCeiling, getRuntimeConfig, getAgentPolicy, logEgressDecision, resolveHandlesDeep } = vi.hoisted(() => ({
  runModelTurn: vi.fn(), executeTool: vi.fn(), effectiveCeiling: vi.fn(), conservativeCeiling: vi.fn(), getRuntimeConfig: vi.fn(),
  getAgentPolicy: vi.fn(), logEgressDecision: vi.fn(), resolveHandlesDeep: vi.fn(),
}));
vi.mock("../egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn, logEgressDecision, resolveHandlesDeep }));
vi.mock("../tool-executor", () => ({ executeTool }));
vi.mock("@/lib/runtime-config", () => ({ getRuntimeConfig }));
vi.mock("../policy", () => ({ getAgentPolicy }));
// A confirmation channel exists, so confirm-class tools are offered too.
vi.mock("../confirmation", async (importOriginal) => ({ ...(await importOriginal<object>()), confirmationChannel: vi.fn(async () => ({})) }));
vi.mock("@/lib/classification/effective", async (importOriginal) => ({ ...(await importOriginal<object>()), effectiveCeiling, conservativeCeiling }));

import { runAgentLoop } from "../agent-loop";
import { stubAuth } from "@/lib/testing/tool-auth";

const PERMISSIVE = { allowedTools: null, deniedTools: [], deniedDomains: [], maxResultLimit: null, allowedProjectIds: null };
const HANDLE = "h:abcdefghijklmnopqrstuvwx"; // a well-formed handle token

beforeEach(() => {
  runModelTurn.mockReset(); executeTool.mockReset().mockResolvedValue({ ok: true }); logEgressDecision.mockReset();
  effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
  conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED"); // gov org, no classification rows
  getRuntimeConfig.mockReset().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
  getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  // Were a resolve attempted, it would hand back the real (withheld) value.
  resolveHandlesDeep.mockReset().mockImplementation(async (input: unknown) => ({
    resolved: JSON.parse(JSON.stringify(input).replaceAll(HANDLE, "WITHHELD-SECRET")),
    count: JSON.stringify(input).includes(HANDLE) ? 1 : 0,
    maxCeiling: "UNCLASSIFIED",
  }));
  delete process.env.EGRESS_HANDLES_ENABLED; // handles on (the default)
});

async function run(name: string, input: Record<string, unknown>, tenantClass: "gov" | "commercial" = "gov") {
  runModelTurn.mockResolvedValueOnce({ text: "", toolUses: [{ id: "t1", name, input }], stopReason: "tool_use" });
  runModelTurn.mockResolvedValueOnce({ text: "done", toolUses: [], stopReason: "end_turn" });
  return runAgentLoop({
    orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass, conversationId: "c1",
    systemPrompt: "sys", initialPrompt: "hi",
  });
}

describe("a handle never goes out through a connector or link tool", () => {
  for (const [label, input] of [
    ["top-level arg", { jql: HANDLE }],
    ["nested in an array", { jql: "project = X", fields: ["summary", HANDLE] }],
    ["nested in an object", { jql: "project = X", extra: { note: HANDLE } }],
  ] as const) {
    it(`jira_search_issues (gov-usable, not confirm-class), handle as a ${label}: refused, executor never called`, async () => {
      const res = await run("jira_search_issues", input as Record<string, unknown>);
      expect(executeTool).not.toHaveBeenCalled();
      expect(resolveHandlesDeep).not.toHaveBeenCalled();
      expect(JSON.stringify(res.toolCalls[0].result)).toMatch(/withheld values can't be sent outside Cosmos/);
      expect(JSON.stringify(res.toolCalls)).not.toContain("WITHHELD-SECRET");
      expect(logEgressDecision).toHaveBeenCalledWith(expect.objectContaining({ toolName: "jira_search_issues", decidedBy: "handle_taint_block", exposed: false }));
    });
  }

  it("fetch_url with a handle as its url is refused too", async () => {
    const res = await run("fetch_url", { url: HANDLE });
    expect(executeTool).not.toHaveBeenCalled();
    expect(JSON.stringify(res.toolCalls[0].result)).toMatch(/can't be sent outside Cosmos/);
  });

  it.each([
    ["send_email", { to: "a@acme.us", subject: "Hi", body: HANDLE }],
    ["slack_post_message", { channel: "C1", text: HANDLE }],
    ["jira_create_issue", { projectKey: "OPS", summary: HANDLE, issueType: "Task" }],
    ["update_calendar_event", { eventId: "ev1", description: HANDLE }],
    ["nango_proxy_write", { provider: "hubspot", method: "POST", endpoint: "/x", data: { note: HANDLE } }],
    ["fetch_found_url", { url: HANDLE }],
  ])("%s (asks the user first) with a handle is refused before any preview", async (name, input) => {
    const res = await run(name, input, "commercial");
    expect(executeTool).not.toHaveBeenCalled();
    expect(resolveHandlesDeep).not.toHaveBeenCalled();
    expect(JSON.stringify(res.toolCalls[0].result)).toMatch(/can't be sent outside Cosmos/);
  });

  it("control: the same connector call without a handle runs", async () => {
    await run("jira_search_issues", { jql: "project = X" });
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it("control: a native in-Cosmos tool still gets the handle resolved (unchanged)", async () => {
    await run("list_projects", { q: HANDLE });
    expect(resolveHandlesDeep).toHaveBeenCalled();
  });
});
