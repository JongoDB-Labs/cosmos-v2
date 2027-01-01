// @vitest-environment node
//
// What someone left unticked is not granted: a scope to change something never
// brings the reading with it unsaid, for a connected app or for an API key.
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestSession } from "@/lib/testing/sessions";

const h = vi.hoisted(() => ({ cookie: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(h.cookie ? { cookie: `session=${h.cookie}` } : {}),
  cookies: async () => ({ get: (name: string) => (name === "session" && h.cookie ? { name, value: h.cookie } : undefined) }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

import { POST } from "@/app/api/mcp/route";
import { POST as READONLY } from "@/app/api/mcp/readonly/route";
import { POST as mint } from "@/app/api/v1/orgs/[orgId]/api-keys/route";
import { missingSee, withScope } from "@/lib/auth/scope-pairs";
import { MCP_TOOLS } from "../catalog";
import { connect, world } from "./harness";

let w: Awaited<ReturnType<typeof world>>;
let me: { id: string };
beforeAll(async () => {
  w = await world();
  me = await w.person("OWNER");
  h.cookie = await createTestSession({ userId: me.id });
});
afterAll(() => w.cleanup());

const names = async (token: string, route: typeof POST = POST) => (await (await connect(route, token)).listTools()).tools.map((t) => t.name);
const PAIRS = [["notes:write", "notes:read"], ["program:write", "program:read"], ["time:write", "time:read"]] as const;
const readers = (scope: string) => MCP_TOOLS.filter((t) => !t.write && t.scope === scope).map((t) => t.name);
const writers = (scope: string) => MCP_TOOLS.filter((t) => t.write && t.scope === scope).map((t) => t.name);

it.each(PAIRS)("%s alone offers what changes, and nothing that only reads under %s", async (change, see) => {
  expect(readers(see).length).toBeGreaterThan(0);
  const scopes = ["mcp", "read", change];
  for (const token of [(await w.token(me.id, scopes)).token, await w.key(me.id, scopes)]) {
    const offered = await names(token);
    for (const n of writers(change)) expect(offered, n).toContain(n);
    for (const n of readers(see)) expect(offered, n).not.toContain(n);
    // Nor by the read-only address, which strips what changes.
    const readonly = await names(token, READONLY);
    for (const n of [...readers(see), ...writers(change)]) expect(readonly, n).not.toContain(n);
  }
  const both = await names((await w.token(me.id, [...scopes, see])).token);
  for (const n of [...readers(see), ...writers(change)]) expect(both, n).toContain(n);
});

it("turning changes off for the whole org doesn't turn a declined reading on", async () => {
  await w.settings({ mcpWritesEnabled: false });
  try {
    for (const [change, see] of PAIRS) {
      // A key is narrowed in its own way (auth.server.ts readOnly), an app's token in another (grants.server.ts).
      for (const token of [(await w.token(me.id, ["mcp", "read", change])).token, await w.key(me.id, ["mcp", "read", change])]) {
        const offered = await names(token);
        expect(offered).toContain("list_work_items");
        for (const n of [...readers(see), ...writers(change)]) expect(offered, n).not.toContain(n);
      }
    }
    expect(await names(await w.key(me.id, ["mcp", "items:write"]))).toContain("list_work_items");
  } finally { await w.settings({ mcpWritesEnabled: true }); }
});

it("plain reading still comes with items:write, as it does for every key", async () => {
  const offered = await names(await w.key(me.id, ["mcp", "items:write"]));
  expect(offered).toContain("list_work_items");
  expect(await names(await w.key(me.id, ["mcp", "items:write"]), READONLY)).toContain("list_work_items");
});

it("an API key can't be made with half a pair", async () => {
  const make = async (scopes: string[]) => {
    const res = await mint(
      new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ name: "k", scopes }), headers: { "Content-Type": "application/json", cookie: `session=${h.cookie}` } }),
      { params: Promise.resolve({ orgId: w.org.id }) },
    );
    return { status: res.status, text: await res.text() };
  };
  for (const [change, see] of [["notes:write", "notes:read"], ["program:write", "program:read"]]) {
    const half = await make(["mcp", "read", change]);
    expect(half.status, change).toBe(400);
    expect(half.text).toContain(`${change} needs ${see} too`);
    expect((await make(["mcp", "read", change, see])).status, change).toBe(201);
  }
  // Keys like this were made before the pairs were, and still can be.
  expect((await make(["read", "time:write"])).status).toBe(201);
});

it("the forms' rule: ticking change ticks see; unticking see unticks change; the other ways touch nothing", () => {
  const S = (x: Iterable<string>) => [...x].sort();
  for (const [change, see] of PAIRS) {
    expect(S(withScope(["read"], change, true))).toEqual(S(["read", change, see]));
    expect(S(withScope(["read", change, see], see, false))).toEqual(["read"]);
    expect(S(withScope(["read", change, see], change, false))).toEqual(S(["read", see]));
    expect(S(withScope(["read"], see, true))).toEqual(S(["read", see]));
    expect(missingSee(["read", change])).toEqual({ change, see });
    expect(missingSee(["read", change, see])).toBeNull();
  }
  expect(S(withScope(["read"], "items:write", true))).toEqual(["items:write", "read"]);
});
