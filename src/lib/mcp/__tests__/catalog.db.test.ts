// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isConfirmClass } from "@/lib/ai/confirm-class";
import { connectorToolNames } from "@/lib/ai/connectors";
import { entityTypeForTool } from "@/lib/ai/egress/projection";
import { executeTool } from "@/lib/ai/tool-executor";
import { cosmosTools } from "@/lib/ai/tools";
import { delegatedContext } from "@/lib/auth/api-key";
import { GRANTABLE_SCOPES } from "@/lib/auth/oauth/scopes";
import { loadEffectivePermissions } from "@/lib/rbac/effective-permissions";
import { MCP_TOOLS } from "../catalog";
import { world } from "./harness";

const def = (name: string) => cosmosTools.find((t) => t.name === name)!;

describe("the catalog", () => {
  it("names real tools once each, none that needs a person's yes, none of a connector's", () => {
    const connectors = connectorToolNames();
    expect(new Set(MCP_TOOLS.map((t) => t.name)).size).toBe(MCP_TOOLS.length);
    for (const t of MCP_TOOLS) {
      expect(def(t.name), t.name).toBeDefined();
      expect(isConfirmClass(def(t.name)), t.name).toBe(false);
      expect(connectors.has(t.name), t.name).toBe(false);
      expect(GRANTABLE_SCOPES as readonly string[], t.name).toContain(t.scope);
    }
  });

  it("calls a tool a write when its name does", () => {
    for (const t of MCP_TOOLS) {
      expect(t.write, t.name).toBe(!/^(list|get|search|query|describe)_/.test(t.name));
    }
  });

  it("can still be used by id where text is withheld", () => {
    const withheldWhole = MCP_TOOLS.filter((t) => !entityTypeForTool(t.name)).map((t) => t.name);
    expect(withheldWhole).toEqual(["describe_cql"]);
  });
});

describe("every tool works with the scope it asks for", () => {
  let w: Awaited<ReturnType<typeof world>>, userId: string, projectId: string;
  beforeAll(async () => {
    w = await world();
    userId = (await w.person("OWNER")).id;
    projectId = (await w.project("CAT")).id;
  });
  afterAll(() => w.cleanup());

  it.each(MCP_TOOLS.map((t) => [t.name, t] as const))("%s", async (_name, tool) => {
    const eff = (await loadEffectivePermissions(w.org.id, userId, { forApiKey: true }))!;
    const auth = delegatedContext(w.org.id, userId, eff, { scopes: ["mcp", "read", tool.scope], projectIds: [] });
    const schema = def(tool.name).input_schema as { properties?: Record<string, { type?: string; enum?: string[] }>; required?: string[] };
    const input = Object.fromEntries((schema.required ?? []).map((k) => {
      const p = schema.properties?.[k];
      const value = k === "projectId" ? projectId : p?.enum ? p.enum[0] : /Id$/.test(k) ? "00000000-0000-4000-8000-000000000000"
        : /date|Due/i.test(k) ? "2027-01-02" : p?.type === "number" ? 1 : k === "key" ? "ZZP" : "probe";
      return [k, value];
    }));
    const out = (await executeTool(tool.name, input, { orgId: w.org.id, userId, auth, tenantClass: "commercial" })) as { error?: string };
    // "Not found" is fine: the id is made up. Being refused is not.
    expect(out?.error ?? "", tool.name).not.toMatch(/permission|denied|forbidden|access/i);
  });
});
