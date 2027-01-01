// src/lib/ai/__tests__/agent-loop.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { stubAuth } from "@/lib/testing/tool-auth";

// vi.hoisted keeps the spies safe to reference inside the hoisted mock factory.
const { runModelTurn, executeTool, effectiveCeiling, conservativeCeiling, getRuntimeConfig, getAgentPolicy, logEgressDecision } = vi.hoisted(() => ({
  runModelTurn: vi.fn(), executeTool: vi.fn(), effectiveCeiling: vi.fn(), conservativeCeiling: vi.fn(), getRuntimeConfig: vi.fn(),
  getAgentPolicy: vi.fn(), logEgressDecision: vi.fn(),
}));
// Mock the SAME specifier agent-loop imports ("./egress" → "../egress" from here)
// so both resolve to the one module id and the mock actually intercepts. We override
// runModelTurn (drive the loop) AND logEgressDecision (assert the agentpolicy audit row)
// while keeping every other real helper (sha256Hex, projectResult, …).
vi.mock("../egress", async (importOriginal) => ({ ...(await importOriginal<object>()), runModelTurn, logEgressDecision }));
vi.mock("../tool-executor", () => ({ executeTool }));
// The loop loads the org's runtime config (DB-backed). Mock it to the DEFAULT (all
// connectors enabled, breadth on) so the tool-list filtering here matches today's behavior.
vi.mock("@/lib/runtime-config", () => ({ getRuntimeConfig }));
// The loop loads the org's AgentPolicy (DB-backed). Mock the loader; each test sets the
// policy it needs (default = permissive so existing tests are unaffected).
vi.mock("../policy", () => ({ getAgentPolicy }));
// The loop resolves each tool result's effective ceiling (DB-backed). Mock it to
// UNCLASSIFIED so a commercial org's tool result is EXPOSED (the enforced policy).
// Keep the real pure helpers (maxByRank/rankOf) so the loop's C1 ceiling fold runs.
vi.mock("@/lib/classification/effective", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  effectiveCeiling,
  conservativeCeiling,
}));

// The PERMISSIVE default (no policy row) — no restriction on any axis. Most tests use this so
// behavior is unchanged; the agent-policy describe block below sets restrictive policies.
const PERMISSIVE = { allowedTools: null, deniedTools: [], deniedDomains: [], maxResultLimit: null, allowedProjectIds: null };

describe("runAgentLoop (native tool_use)", () => {
  beforeEach(() => {
    runModelTurn.mockReset(); executeTool.mockReset(); logEgressDecision.mockReset();
    effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    // The read-path gate asks `conservativeCeiling(orgId)`; the write-path taint
    // check still asks `effectiveCeiling(orgId, projectId)`. Both UNCLASSIFIED here.
    conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    getRuntimeConfig.mockReset().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
    getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  });

  it("runs a tool, projects the result, and returns the final text", async () => {
    runModelTurn
      .mockResolvedValueOnce({ text: "", toolUses: [{ id: "tu1", name: "list_projects", input: {} }], stopReason: "tool_use" })
      .mockResolvedValueOnce({ text: "You have 2 projects.", toolUses: [], stopReason: "end_turn" });
    executeTool.mockResolvedValue({ projects: [{ id: "p1" }, { id: "p2" }] });

    const { runAgentLoop } = await import("../agent-loop");
    const res = await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "list projects", conversationId: "c1",
    });

    expect(executeTool).toHaveBeenCalledWith("list_projects", {}, { orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), offered: expect.any(Set), tenantClass: "commercial", conversationId: "c1", enabled: { enabledConnectors: null, breadthEnabled: true }, original: {} });
    expect(res.text).toBe("You have 2 projects.");
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0].name).toBe("list_projects");
    // The 2nd model turn received a tool_result message (native), not a TOOL_CALL string.
    const secondCallMessages = runModelTurn.mock.calls[1][0].messages;
    expect(JSON.stringify(secondCallMessages)).toContain("tool_result");
    // commercial + UNCLASSIFIED ceiling => the result is EXPOSED (not withheld).
    expect(JSON.stringify(secondCallMessages)).toContain("p1");
  });

  it("keeps a marked record's text from the model and on the asker's screen", async () => {
    runModelTurn
      .mockResolvedValueOnce({ text: "", toolUses: [{ id: "tu1", name: "list_projects", input: {} }], stopReason: "tool_use" })
      .mockResolvedValueOnce({ text: "done", toolUses: [], stopReason: "end_turn" });
    const textWithheld = "This record carries a classification marking. Open it in Cosmos.";
    executeTool.mockImplementation(async (_n: string, _i: unknown, c: { original?: { value?: unknown } }) => {
      c.original!.value = { projects: [{ id: "p1", name: "Marked name" }, { id: "p2", name: "Plain name" }] };
      return { projects: [{ id: "p1", textWithheld }, { id: "p2", name: "Plain name" }] };
    });
    const { runAgentLoop } = await import("../agent-loop");
    const res = await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "list projects", conversationId: "c1",
    });
    const sent = JSON.stringify(runModelTurn.mock.calls[1][0].messages);
    expect(sent).toContain("Plain name");
    expect(sent).not.toContain("Marked name");
    expect(JSON.stringify(res.toolCalls[0].result)).toContain("Marked name");
  });

  it("hands the user's own texts to the tool, so a link tool can tell what the user typed", async () => {
    runModelTurn
      .mockResolvedValueOnce({ text: "", toolUses: [{ id: "tu1", name: "fetch_url", input: { url: "https://a.example/" } }], stopReason: "tool_use" })
      .mockResolvedValueOnce({ text: "done", toolUses: [], stopReason: "end_turn" });
    executeTool.mockResolvedValue({ status: 200, text: "page" });

    const { runAgentLoop } = await import("../agent-loop");
    await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "read https://a.example/", conversationId: "c1",
      userTexts: ["read https://a.example/"],
    });

    expect(executeTool.mock.calls[0][2].userTexts).toEqual(["read https://a.example/"]);
  });
});

// ── Streaming across turns ──────────────────────────────────────────────────
// The assistant route forwards `textSoFar.slice(lastSent.length)` and drops any
// update no longer than the last one, so it relies on every onDelta value
// EXTENDING the previous one. When the text restarted on each model turn, a
// tool turn's preamble ("Let me check…") swallowed the start of the final
// answer, which then surfaced mid-sentence and snapped into place at `done`.
describe("runAgentLoop — onDelta across model turns", () => {
  beforeEach(() => {
    runModelTurn.mockReset(); executeTool.mockReset();
    effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    // The read-path gate asks `conservativeCeiling(orgId)`; the write-path taint
    // check still asks `effectiveCeiling(orgId, projectId)`. Both UNCLASSIFIED here.
    conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    getRuntimeConfig.mockReset().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
    getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  });

  /** A model turn that streams `chunks` through onTextDelta, then replies. */
  function streamingTurn(chunks: string[], toolUses: unknown[] = []) {
    return async ({ onTextDelta }: { onTextDelta?: (d: string) => void }) => {
      for (const c of chunks) onTextDelta?.(c);
      return { text: chunks.join(""), toolUses, stopReason: toolUses.length ? "tool_use" : "end_turn" };
    };
  }

  it("every update extends the previous one, through a tool turn", async () => {
    runModelTurn
      .mockImplementationOnce(streamingTurn(["Let me look ", "that up."], [{ id: "tu1", name: "list_projects", input: {} }]))
      .mockImplementationOnce(streamingTurn(["You have ", "2 projects."]));
    executeTool.mockResolvedValue({ projects: [] });

    const seen: string[] = [];
    const { runAgentLoop } = await import("../agent-loop");
    const res = await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "list projects", conversationId: "c1",
      onDelta: (t) => seen.push(t),
    });

    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].startsWith(seen[i - 1])).toBe(true);
      expect(seen[i].length).toBeGreaterThan(seen[i - 1].length);
    }
    expect(seen.at(-1)).toBe("Let me look that up.\n\nYou have 2 projects.");
    // `text` is still the final turn alone; `transcript` is what streamed.
    expect(res.text).toBe("You have 2 projects.");
    expect(res.transcript).toBe(seen.at(-1));
  });

  it("adds no separator when the tool turn streamed nothing", async () => {
    runModelTurn
      .mockImplementationOnce(streamingTurn([], [{ id: "tu1", name: "list_projects", input: {} }]))
      .mockImplementationOnce(streamingTurn(["You have ", "2 projects."]));
    executeTool.mockResolvedValue({ projects: [] });

    const seen: string[] = [];
    const { runAgentLoop } = await import("../agent-loop");
    await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "list projects", conversationId: "c1",
      onDelta: (t) => seen.push(t),
    });

    expect(seen).toEqual(["You have ", "You have 2 projects."]);
  });
});

// ── D5 gov-block, LAYER 1 at the AGENT LOOP (the model never SEES a commercial-only
// tool) ─────────────────────────────────────────────────────────────────────────
describe("runAgentLoop — D5 commercial-only tool-list filter", () => {
  beforeEach(() => {
    runModelTurn.mockReset(); executeTool.mockReset();
    effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    // The read-path gate asks `conservativeCeiling(orgId)`; the write-path taint
    // check still asks `effectiveCeiling(orgId, projectId)`. Both UNCLASSIFIED here.
    conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    getRuntimeConfig.mockReset().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
    getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  });

  async function toolNamesForClass(tenantClass: "gov" | "commercial"): Promise<string[]> {
    const { registerConnector, resetConnectors, getConnectorDescriptors } = await import("../connectors/registry");
    // Snapshot the REAL connectors so we can restore them after (other tests rely on
    // google/github being registered — the registry is a global singleton).
    const saved = [...getConnectorDescriptors()];
    resetConnectors();
    // A commercial-only fixture connector (the Nango case) registered into the live
    // registry the loop reads from.
    registerConnector({
      provider: "broker_fixture",
      availability: "commercial-only",
      toolDefs: [{ name: "broker_fixture_proxy", description: "p", input_schema: { type: "object", properties: {}, required: [] } }],
      execute: async () => ({}),
      egress: {},
      access: {},
    });
    // One turn, no tool use → the loop returns immediately after building `tools`.
    runModelTurn.mockResolvedValueOnce({ text: "ok", toolUses: [], stopReason: "end_turn" });
    const { runAgentLoop } = await import("../agent-loop");
    await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass,
      systemPrompt: "sys", initialPrompt: "hi", conversationId: "c1",
    });
    const tools = runModelTurn.mock.calls[0][0].tools as { name: string }[];
    // Restore the real registry exactly as it was.
    resetConnectors();
    for (const d of saved) registerConnector(d);
    return tools.map((t) => t.name);
  }

  it("a GOV tenant's model tool list contains NO commercial-only (nango_*-style) tool", async () => {
    const names = await toolNamesForClass("gov");
    expect(names).not.toContain("broker_fixture_proxy");
    // Native tools are still present (the filter only removes commercial-only connectors).
    expect(names).toContain("list_projects");
  });

  it("a COMMERCIAL tenant's model tool list DOES contain the commercial-only tool", async () => {
    const names = await toolNamesForClass("commercial");
    expect(names).toContain("broker_fixture_proxy");
    expect(names).toContain("list_projects");
  });
});

// ── GUI runtime-config (design §8) — the loop narrows the tool list by the org's config ──
describe("runAgentLoop — per-org runtime-config gating", () => {
  beforeEach(() => {
    runModelTurn.mockReset(); executeTool.mockReset();
    effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    // The read-path gate asks `conservativeCeiling(orgId)`; the write-path taint
    // check still asks `effectiveCeiling(orgId, projectId)`. Both UNCLASSIFIED here.
    conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  });

  async function toolNamesWithConfig(config: { enabledConnectors: string[] | null; breadthEnabled: boolean; mcpEnabled: boolean }): Promise<string[]> {
    const { registerConnector, resetConnectors, getConnectorDescriptors } = await import("../connectors/registry");
    const saved = [...getConnectorDescriptors()];
    resetConnectors();
    // A native github fixture + a native jira fixture (both availability:"all").
    registerConnector({
      provider: "github",
      toolDefs: [{ name: "github_list_issues", description: "i", input_schema: { type: "object", properties: {}, required: [] } }],
      execute: async () => ({}), egress: {}, access: {},
    });
    registerConnector({
      provider: "jira",
      toolDefs: [{ name: "jira_search_issues", description: "i", input_schema: { type: "object", properties: {}, required: [] } }],
      execute: async () => ({}), egress: {}, access: {},
    });
    getRuntimeConfig.mockReset().mockResolvedValue(config);
    runModelTurn.mockResolvedValueOnce({ text: "ok", toolUses: [], stopReason: "end_turn" });
    const { runAgentLoop } = await import("../agent-loop");
    await runAgentLoop({ orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial", systemPrompt: "s", initialPrompt: "hi", conversationId: "c1" });
    const tools = runModelTurn.mock.calls[0][0].tools as { name: string }[];
    resetConnectors();
    for (const d of saved) registerConnector(d);
    return tools.map((t) => t.name);
  }

  it("enabledConnectors:['github'] ⇒ the model sees github tools but NOT jira (gated)", async () => {
    const names = await toolNamesWithConfig({ enabledConnectors: ["github"], breadthEnabled: true, mcpEnabled: false });
    expect(names).toContain("github_list_issues");
    expect(names).not.toContain("jira_search_issues");
    // Native non-connector tools are always present.
    expect(names).toContain("list_projects");
  });

  it("the DEFAULT config (null allowlist) ⇒ all connectors present (unchanged behavior)", async () => {
    const names = await toolNamesWithConfig({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
    expect(names).toContain("github_list_issues");
    expect(names).toContain("jira_search_issues");
  });
});

// ── AGENT POLICY (the MIDDLE gate, design D9/§8) — the SECURITY-CRITICAL enforcement core ──
// resolve → AGENTPOLICY → taint → execute. Deny ⇒ NOT executed + audited (no CUI); clamp ⇒
// executed with the clamped args; permissive (no policy) ⇒ all execute unchanged.
describe("runAgentLoop — AgentPolicy enforcement (the middle gate)", () => {
  beforeEach(() => {
    runModelTurn.mockReset(); executeTool.mockReset(); logEgressDecision.mockReset();
    effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    // The read-path gate asks `conservativeCeiling(orgId)`; the write-path taint
    // check still asks `effectiveCeiling(orgId, projectId)`. Both UNCLASSIFIED here.
    conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    getRuntimeConfig.mockReset().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
    getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  });

  // Drive ONE tool turn (the model asks for `toolUse`, then ends) and return the loop result
  // + the messages handed to the 2nd model turn (where the tool_result block lives).
  async function driveOneTool(toolUse: { id: string; name: string; input: Record<string, unknown> }) {
    runModelTurn
      .mockResolvedValueOnce({ text: "", toolUses: [toolUse], stopReason: "tool_use" })
      .mockResolvedValueOnce({ text: "done", toolUses: [], stopReason: "end_turn" });
    const { runAgentLoop } = await import("../agent-loop");
    const res = await runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "go", conversationId: "c1",
    });
    const secondTurnMessages = runModelTurn.mock.calls[1]?.[0]?.messages;
    return { res, secondTurnMessages };
  }

  it("a DENIED TOOL is NOT executed; the model sees a block; an agentpolicy audit row is logged", async () => {
    getAgentPolicy.mockResolvedValue({ ...PERMISSIVE, deniedTools: ["fetch_url"] });
    executeTool.mockResolvedValue({ ok: true });

    const { res, secondTurnMessages } = await driveOneTool({ id: "t1", name: "fetch_url", input: { url: "https://x" } });

    // The executor was NEVER called (the security core: deny ⇒ not executed).
    expect(executeTool).not.toHaveBeenCalled();
    // The model received a tool_result block naming the block (no CUI).
    const json = JSON.stringify(secondTurnMessages);
    expect(json).toContain("tool_result");
    expect(json).toContain("blocked by agent policy");
    expect(json).toContain("tools axis");
    // The UI trail records the block error (not a fabricated success).
    expect(res.toolCalls[0].result).toMatchObject({ error: expect.stringMatching(/blocked by agent policy/) });
    // An agentpolicy audit row was logged: exposed:false, withheld, no CUI in the payload.
    const apRow = logEgressDecision.mock.calls.map((c) => c[0]).find((d) => d.decidedBy === "agentpolicy");
    expect(apRow).toMatchObject({ decidedBy: "agentpolicy", exposed: false, toolName: "fetch_url", valueKind: "tool_args" });
    expect(JSON.stringify(apRow)).not.toContain("https://x"); // hash only, never the arg
  });

  it("a DENIED DOMAIN refuses the tool (finance ⇒ query_finance not executed)", async () => {
    getAgentPolicy.mockResolvedValue({ ...PERMISSIVE, deniedDomains: ["finance"] });
    const { secondTurnMessages } = await driveOneTool({ id: "t1", name: "query_finance", input: {} });
    expect(executeTool).not.toHaveBeenCalled();
    expect(JSON.stringify(secondTurnMessages)).toContain("domain axis");
  });

  it("a projectId OUTSIDE allowedProjectIds is refused", async () => {
    getAgentPolicy.mockResolvedValue({ ...PERMISSIVE, allowedProjectIds: ["p-allowed"] });
    const { secondTurnMessages } = await driveOneTool({ id: "t1", name: "create_work_item", input: { projectId: "p-other", title: "x" } });
    expect(executeTool).not.toHaveBeenCalled();
    expect(JSON.stringify(secondTurnMessages)).toContain("projectId");
  });

  it("a LIMIT above maxResultLimit is CLAMPED — the EXECUTOR receives the clamped value", async () => {
    getAgentPolicy.mockResolvedValue({ ...PERMISSIVE, maxResultLimit: 10 });
    executeTool.mockResolvedValue({ count: 0, items: [] });
    await driveOneTool({ id: "t1", name: "query_work_items", input: { projectId: "p1", limit: 100 } });
    // The tool STILL ran (clamp, not deny) — with limit clamped to 10 at the executor.
    expect(executeTool).toHaveBeenCalledTimes(1);
    const [name, execArgs] = executeTool.mock.calls[0];
    expect(name).toBe("query_work_items");
    expect(execArgs).toMatchObject({ projectId: "p1", limit: 10 });
    // A non-blocking agentpolicy audit row marks the clamp (allow-path).
    const apRow = logEgressDecision.mock.calls.map((c) => c[0]).find((d) => d.decidedBy === "agentpolicy");
    expect(apRow).toMatchObject({ decidedBy: "agentpolicy", exposed: true });
  });

  it("NO POLICY (permissive default) ⇒ every tool executes UNCHANGED, no agentpolicy audit", async () => {
    // getAgentPolicy already returns PERMISSIVE in beforeEach.
    executeTool.mockResolvedValue({ count: 1, items: [{ id: "w1" }] });
    await driveOneTool({ id: "t1", name: "query_work_items", input: { projectId: "p1", limit: 100 } });
    expect(executeTool).toHaveBeenCalledTimes(1);
    // Args passed through UNCHANGED (no clamp under the permissive default).
    expect(executeTool.mock.calls[0][1]).toMatchObject({ projectId: "p1", limit: 100 });
    // No agentpolicy decision was logged.
    expect(logEgressDecision.mock.calls.map((c) => c[0]).some((d) => d.decidedBy === "agentpolicy")).toBe(false);
  });
});

describe("toolLimitReply — a draft is never counted as an applied action", () => {
  it("only drafts, one saved: says a draft was saved and nothing created", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const ok = { batchId: "b", revision: 1 };
    const t = toolLimitReply([{ name: "draft_work_item_batch", result: ok }]);
    expect(t).toMatch(/draft.*Nothing was created/s);
    // The next turn can't find this draft, so the reply never offers to continue it.
    expect(t).not.toMatch(/continue/i);
    expect(t).toContain("Open the draft");
  });
  it("only drafts, all refused: the plain limit text", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const t = toolLimitReply([{ name: "draft_work_item_batch", result: { error: "x" } }]);
    expect(t).toBe("I couldn't complete that within the tool-call budget — please narrow the request.");
  });
  it("reads and a saved draft: counts only the reads, and says the draft created nothing", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const t = toolLimitReply([
      { name: "list_projects", result: { count: 1 } },
      { name: "draft_work_item_batch", result: { batchId: "b" } },
    ]);
    expect(t).toMatch(/^I applied 1 action /);
    expect(t).toContain("nothing in the draft was created");
    expect(t).toContain("Open the draft to review it and add the rest there.");
  });
});

// ── The item cap ────────────────────────────────────────────────────────────
// At most ITEM_CREATE_CAP item-creating calls may create an item in one run;
// once that many have counted, every further one is refused before it runs.
describe("runAgentLoop — item cap", () => {
  beforeEach(() => {
    runModelTurn.mockReset(); executeTool.mockReset(); logEgressDecision.mockReset();
    effectiveCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    conservativeCeiling.mockReset().mockResolvedValue("UNCLASSIFIED");
    getRuntimeConfig.mockReset().mockResolvedValue({ enabledConnectors: null, breadthEnabled: true, mcpEnabled: false });
    getAgentPolicy.mockReset().mockResolvedValue(PERMISSIVE);
  });

  const create = (id: string) => ({ id, name: "create_work_item", input: { projectId: "p1", title: id } });
  const promote = (id: string) => ({ id, name: "promote_ceremony_action", input: { projectId: "p1", intervalId: "i1", actionId: id } });
  const turn = (toolUses: unknown[]) => ({ text: "", toolUses, stopReason: "tool_use" });
  const END = { text: "done", toolUses: [], stopReason: "end_turn" };
  const CREATED = { created: true, workItem: { id: "w" } };

  async function run(extra: Record<string, unknown> = {}) {
    const { runAgentLoop } = await import("../agent-loop");
    return runAgentLoop({
      orgId: "o1", userId: "u1", auth: stubAuth("o1", "u1"), tenantClass: "commercial",
      systemPrompt: "sys", initialPrompt: "go", conversationId: "c1", ...extra,
    });
  }
  const errorOf = (r: unknown) => (r as { error?: string }).error;
  const createCalls = () => executeTool.mock.calls.filter((c) => c[0] === "create_work_item").length;

  it("4 creates in one turn: the first 3 run, the 4th is refused with the draft pointer", async () => {
    runModelTurn.mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), create("d")])).mockResolvedValueOnce(END);
    executeTool.mockResolvedValue(CREATED);
    const res = await run();
    expect(createCalls()).toBe(3);
    const { capRefusal } = await import("../item-creating");
    expect(res.toolCalls[3].result).toEqual(capRefusal("create_work_item"));
    expect(errorOf(res.toolCalls[3].result)).toContain("put the remaining items in one draft");
    // The refusal reached the model as the tool result.
    expect(JSON.stringify(runModelTurn.mock.calls[1][0].messages)).toContain("Limit reached");
  });

  it("3 creates, then a promote in the next turn: refused with the promote text", async () => {
    runModelTurn
      .mockResolvedValueOnce(turn([create("a"), create("b"), create("c")]))
      .mockResolvedValueOnce(turn([promote("x")]))
      .mockResolvedValueOnce(END);
    executeTool.mockResolvedValue(CREATED);
    const res = await run();
    expect(executeTool.mock.calls.some((c) => c[0] === "promote_ceremony_action")).toBe(false);
    expect(errorOf(res.toolCalls[3].result)).toContain("Nothing was promoted");
    expect(errorOf(res.toolCalls[3].result)).not.toContain("draft");
  });

  it("an executor refusal does not use a slot", async () => {
    runModelTurn.mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), create("d"), create("e")])).mockResolvedValueOnce(END);
    executeTool.mockResolvedValueOnce({ error: "Insufficient permissions" }).mockResolvedValue(CREATED);
    const res = await run();
    expect(createCalls()).toBe(4);
    expect(errorOf(res.toolCalls[4].result)).toMatch(/^Limit reached/);
  });

  it("an executor that threw (internal failure) DOES use a slot", async () => {
    const { internalFailureRefusal } = await import("../egress/refusal");
    runModelTurn.mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), create("d")])).mockResolvedValueOnce(END);
    executeTool.mockResolvedValueOnce({ error: internalFailureRefusal("create_work_item") }).mockResolvedValue(CREATED);
    const res = await run();
    expect(createCalls()).toBe(3);
    expect(errorOf(res.toolCalls[3].result)).toMatch(/^Limit reached/);
  });

  it("a promote that made nothing (created: false) does not use a slot", async () => {
    runModelTurn
      .mockResolvedValueOnce(turn([promote("x"), create("a"), create("b"), create("c")]))
      .mockResolvedValueOnce(END);
    executeTool.mockResolvedValueOnce({ created: false, workItem: { id: "w0" } }).mockResolvedValue(CREATED);
    const res = await run();
    expect(createCalls()).toBe(3);
    expect(res.toolCalls.every((c) => !String(errorOf(c.result) ?? "").startsWith("Limit"))).toBe(true);
  });

  it("a caller's create_work_item def without the tag is still capped", async () => {
    const { cosmosTools } = await import("../tools");
    const tools = cosmosTools
      .filter((t) => t.name === "create_work_item")
      .map((t) => ({ ...t, createsWorkItems: undefined }));
    runModelTurn.mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), create("d")])).mockResolvedValueOnce(END);
    executeTool.mockResolvedValue(CREATED);
    const res = await run({ tools });
    expect(createCalls()).toBe(3);
    expect(errorOf(res.toolCalls[3].result)).toMatch(/^Limit reached/);
  });

  it("a create refused by the agent policy does not use a slot", async () => {
    getAgentPolicy.mockResolvedValue({ ...PERMISSIVE, deniedTools: ["create_work_item"] });
    runModelTurn.mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), create("d")])).mockResolvedValueOnce(END);
    const res = await run();
    expect(executeTool).not.toHaveBeenCalled();
    expect(res.toolCalls.some((c) => String(errorOf(c.result) ?? "").startsWith("Limit reached"))).toBe(false);
  });

  it("draft and add-action calls never count and are never capped", async () => {
    const draft = (id: string) => ({ id, name: "draft_work_item_batch", input: { projectId: "p1", rows: [] } });
    const add = (id: string) => ({ id, name: "add_ceremony_action", input: { projectId: "p1", intervalId: "i1", text: id } });
    runModelTurn
      .mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), draft("d1"), add("x1"), draft("d2"), add("x2")]))
      .mockResolvedValueOnce(END);
    executeTool.mockResolvedValue(CREATED);
    const res = await run();
    expect(executeTool).toHaveBeenCalledTimes(7);
    expect(res.toolCalls.some((c) => String(errorOf(c.result) ?? "").startsWith("Limit reached"))).toBe(false);
  });

  it("a tagged tool not offered gets the offered refusal, not the cap one", async () => {
    const { cosmosTools } = await import("../tools");
    const tools = cosmosTools.filter((t) => t.name === "create_work_item");
    runModelTurn
      .mockResolvedValueOnce(turn([create("a"), create("b"), create("c"), promote("x")]))
      .mockResolvedValueOnce(END);
    executeTool.mockResolvedValue(CREATED);
    const res = await run({ tools });
    expect(errorOf(res.toolCalls[3].result)).toContain("is not available in this conversation");
  });

  it("a run that ends at the tool-call limit after a create threw tells the user to check the board", async () => {
    const { internalFailureRefusal } = await import("../egress/refusal");
    runModelTurn.mockResolvedValue(turn([create("a")]));
    executeTool.mockResolvedValue({ error: internalFailureRefusal("create_work_item") });
    const res = await run({ maxIterations: 1 });
    expect(res.text).toContain("check the board");
    expect(res.text).not.toMatch(/nothing (was|in the draft was) created/i);
  });

  it("a second run starts at 0", async () => {
    runModelTurn.mockResolvedValueOnce(turn([create("a"), create("b"), create("c")])).mockResolvedValueOnce(END);
    executeTool.mockResolvedValue(CREATED);
    await run();
    runModelTurn.mockResolvedValueOnce(turn([create("d"), create("e"), create("f")])).mockResolvedValueOnce(END);
    const res = await run();
    expect(createCalls()).toBe(6);
    expect(res.toolCalls.some((c) => String(errorOf(c.result) ?? "").startsWith("Limit reached"))).toBe(false);
  });
});

describe("toolLimitReply — refusals and uncertain creates", () => {
  it("a refusal is not counted as applied", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const t = toolLimitReply([
      { name: "create_work_item", result: { created: true } },
      { name: "create_work_item", result: { error: "Limit reached: …" } },
    ]);
    expect(t).toMatch(/^I applied 1 action /);
  });
  it("a draft plus a create that threw: never says nothing was created", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const { internalFailureRefusal } = await import("../egress/refusal");
    const creating = new Set(["create_work_item"]);
    const calls = [
      { name: "create_work_item", result: { error: internalFailureRefusal("create_work_item") } },
      { name: "draft_work_item_batch", result: { batchId: "b" } },
    ];
    const t = toolLimitReply(calls, creating);
    expect(t).not.toMatch(/nothing (was|in the draft was) created/i);
    expect(t).toContain("Some items may have been created; check the board before you add them again.");
    // With a read applied too.
    const t2 = toolLimitReply([{ name: "list_projects", result: {} }, ...calls], creating);
    expect(t2).not.toMatch(/nothing in the draft was created/i);
    expect(t2).toContain("some items may have been created, so check the board");
  });
  it("an applied read plus a create that threw, no draft: says to check the board", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const { internalFailureRefusal } = await import("../egress/refusal");
    const t = toolLimitReply(
      [{ name: "list_projects", result: {} }, { name: "create_work_item", result: { error: internalFailureRefusal("create_work_item") } }],
      new Set(["create_work_item"]),
    );
    expect(t).toMatch(/^I applied 1 action /);
    expect(t).toContain("Some items may have been created; check the board before you add them again.");
  });
  it("nothing applied, a create that threw, no draft: says to check the board", async () => {
    const { toolLimitReply } = await import("../agent-loop");
    const { internalFailureRefusal } = await import("../egress/refusal");
    const t = toolLimitReply([{ name: "create_work_item", result: { error: internalFailureRefusal("create_work_item") } }], new Set(["create_work_item"]));
    expect(t).toMatch(/^I couldn't complete that/);
    expect(t).toContain("check the board");
  });
});
