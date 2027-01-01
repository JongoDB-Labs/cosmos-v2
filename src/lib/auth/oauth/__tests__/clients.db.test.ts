// @vitest-environment node
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";

// The client_id must be https, and a test server isn't: the real pinned sender
// runs, pointed at the test server's port over http.
const site = vi.hoisted(() => ({ port: 0 }));
vi.mock("@/lib/security/outbound-post.server", async (orig) => {
  const real = await orig<typeof import("@/lib/security/outbound-post.server")>();
  return {
    ...real,
    requestPublicUrl: (url: string, opts: Parameters<typeof real.requestPublicUrl>[1]) => {
      const u = new URL(url);
      return real.requestPublicUrl(site.port ? `http://${u.hostname}:${site.port}${u.pathname}` : url, opts);
    },
  };
});
import { makeRoomForClient, registerClient, resolveClient } from "../clients.server";

const stamp = Math.random().toString(36).slice(2, 8);
const ID = `https://app-${stamp}.test/client.json`;
const local = { resolve: async () => ["127.0.0.1"], allowAddress: () => true };
const good = { client_id: ID, client_name: "Test App", redirect_uris: ["http://localhost/callback"], token_endpoint_auth_method: "none" };

let server: Server;
let hits = 0;
let answer: { status: number; body: string; headers?: Record<string, string> };
beforeEach(async () => {
  hits = 0;
  answer = { status: 200, body: JSON.stringify(good) };
  server = createServer((_q, res) => { hits++; res.writeHead(answer.status, answer.headers); res.end(answer.body); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  site.port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  server.close();
  await prisma.oAuthClient.deleteMany({ where: { clientId: ID } });
});
afterAll(() => prisma.oAuthClient.deleteMany({ where: { name: { contains: stamp } } }));

describe("a client_id that is a metadata document", () => {
  it("is read once, then kept for an hour", async () => {
    const first = await resolveClient(ID, local);
    expect(first).toMatchObject({ name: "Test App", registrationType: "CIMD" });
    // Naming a document leaves nothing behind; only a good request does.
    expect(await prisma.oAuthClient.count({ where: { clientId: ID } })).toBe(0);
    await first.save();
    await resolveClient(ID, local);
    expect(hits).toBe(1);
    await prisma.oAuthClient.update({ where: { clientId: ID }, data: { metadataFetchedAt: new Date(Date.now() - 2 * 3600_000) } });
    await resolveClient(ID, local);
    expect(hits).toBe(2);
  });

  it("is refused when it names another client, isn't JSON, isn't a 200, or redirects", async () => {
    for (const bad of [
      { status: 200, body: JSON.stringify({ ...good, client_id: "https://claude.ai/oauth/claude-code-client-metadata" }) },
      { status: 200, body: "<html>" },
      { status: 404, body: JSON.stringify(good) },
      { status: 302, body: "", headers: { location: "http://127.0.0.1/" } },
      { status: 200, body: JSON.stringify({ ...good, redirect_uris: ["http://evil.test/cb"] }) },
      { status: 200, body: JSON.stringify({ ...good, token_endpoint_auth_method: "client_secret_basic" }) },
      { status: 200, body: JSON.stringify({ ...good, pad: "x".repeat(30_000) }) },
    ]) {
      answer = bad;
      await expect(resolveClient(ID, local)).rejects.toMatchObject({ code: "invalid_client" });
    }
    expect(await prisma.oAuthClient.count({ where: { clientId: ID } })).toBe(0);
  });

  it("is never fetched from inside the network, whatever its name resolves to", async () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "::1"]) {
      await expect(resolveClient(ID, { resolve: async () => [ip] })).rejects.toMatchObject({ code: "invalid_client" });
    }
    await expect(resolveClient(ID, { resolve: async () => ["93.184.216.34", "10.0.0.5"] })).rejects.toMatchObject({ code: "invalid_client" });
    expect(hits).toBe(0);
  });

  it("is refused once turned off, without asking again", async () => {
    await (await resolveClient(ID, local)).save();
    await prisma.oAuthClient.update({ where: { clientId: ID }, data: { disabledAt: new Date() } });
    await expect(resolveClient(ID, local)).rejects.toMatchObject({ code: "invalid_client" });
  });
});

describe("registration", () => {
  it("makes a public client whatever was asked for, and cleans its name", async () => {
    const r = await registerClient({ client_name: `Evil\u202e\n${stamp}`, redirect_uris: ["http://localhost/cb"], token_endpoint_auth_method: "client_secret_basic" });
    expect(r).toMatchObject({ client_name: `Evil${stamp}`, token_endpoint_auth_method: "none" });
    expect(r).not.toHaveProperty("client_secret");
  });
  it("keeps the addresses it supports of the ones listed, and says which", async () => {
    // What Cursor sends when it registers, plus one nobody supports.
    const uris = ["cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/agents/mcp/oauth/callback", "http://localhost:8787/callback"];
    const r = await registerClient({ client_name: `Cursor ${stamp}`, redirect_uris: [...uris, "cursor://anysphere.cursor-deeplink/mcp/install?name=x", "cursor://other.extension/oauth/callback", "myapp://cb", "http://evil.test/cb", `https://a.test/${"x".repeat(600)}`] });
    expect(r.redirect_uris).toEqual(uris);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId: r.client_id } })).redirectUris).toEqual(uris);
  });
  it("refuses an address that is neither https nor this computer", async () => {
    await expect(registerClient({ client_name: stamp, redirect_uris: ["http://evil.test/cb"] })).rejects.toMatchObject({ code: "invalid_redirect_uri" });
    await expect(registerClient({ client_name: stamp })).rejects.toMatchObject({ code: "invalid_client_metadata" });
  });
});

it("drops apps nobody approved within a day, and stops keeping new ones past a limit", async () => {
  await (await resolveClient(ID, local)).save();
  await makeRoomForClient();
  expect(await prisma.oAuthClient.count({ where: { clientId: ID } })).toBe(1);
  await expect(makeRoomForClient(1)).rejects.toMatchObject({ status: 503 });
  await prisma.oAuthClient.update({ where: { clientId: ID }, data: { metadataFetchedAt: new Date(Date.now() - 25 * 3600_000) } });
  await makeRoomForClient();
  expect(await prisma.oAuthClient.count({ where: { clientId: ID } })).toBe(0);
});
