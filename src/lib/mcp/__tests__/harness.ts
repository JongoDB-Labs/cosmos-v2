/** Specs only: an org with connected apps on, people, projects and real tokens, and the official client. */
import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { OrgRole } from "@prisma/client";
import { mintApiKey } from "@/lib/auth/api-key";
import { mintToken } from "@/lib/auth/oauth/tokens";
import { prisma } from "@/lib/db/client";
import { seedBoardColumns } from "@/lib/workflow/provision.server";
import { DEFAULT_COLUMNS } from "@/lib/boards/default-columns";

export const ORIGIN = "https://cosmos.test";
export const RESOURCE = `${ORIGIN}/api/mcp`;
export const ALL = ["mcp", "read", "items:write", "projects:create", "planning:write", "time:read", "time:write", "members:read", "notes:read", "notes:write", "program:read", "program:write", "destructive:ask", "access:ask"];

export async function world() {
  const stamp = Math.random().toString(36).slice(2, 8);
  const org = await prisma.organization.create({
    data: { name: `Mcp ${stamp}`, slug: `mcp-${stamp}`, tenantClass: "COMMERCIAL", settings: { cql: { enabled: true } } },
  });
  await prisma.orgApiAccessSettings.create({ data: { orgId: org.id, mcpServerEnabled: true } });
  const client = await prisma.oAuthClient.create({
    data: { clientId: randomUUID(), registrationType: "DCR", name: `Test app ${stamp}`, redirectUris: ["http://localhost/cb"] },
  });
  const userIds: string[] = [];
  const person = async (role: OrgRole) => {
    const u = await prisma.user.create({ data: { email: `${role.toLowerCase()}-${stamp}-${userIds.length}@mcp.test`, displayName: `${role} ${stamp}` } });
    userIds.push(u.id);
    await prisma.orgMember.create({ data: { orgId: org.id, userId: u.id, role } });
    return u;
  };
  const project = async (key: string, teamScopedAccess = false) => {
    const p = await prisma.project.create({ data: { orgId: org.id, name: `Project ${key}`, key, teamScopedAccess } });
    await seedBoardColumns(prisma, await prisma.board.create({ data: { orgId: org.id, projectId: p.id, name: "Board", type: "KANBAN" } }), DEFAULT_COLUMNS);
    return p;
  };
  const token = async (userId: string, scopes: string[] = ALL, projectIds: string[] = [], resource = RESOURCE) => {
    const grant = await prisma.oAuthGrant.create({
      data: { orgId: org.id, userId, clientId: client.id, scopes, projectIds, resource, expiresAt: new Date(Date.now() + 3600_000) },
    });
    return { grantId: grant.id, token: await mintToken(prisma, { grantId: grant.id, kind: "ACCESS", expiresAt: new Date(Date.now() + 3600_000) }) };
  };
  const key = async (userId: string, scopes: string[]) => (await mintApiKey({ orgId: org.id, name: "job", scopes, createdById: userId })).token;
  const cleanup = async () => {
    await prisma.oAuthClient.delete({ where: { id: client.id } });
    await prisma.organization.delete({ where: { id: org.id } }).catch(() => undefined);
  };
  return { org, client, person, project, token, key, cleanup, settings: (data: object) => prisma.orgApiAccessSettings.update({ where: { orgId: org.id }, data }) };
}

export type Route = (r: Request) => Promise<Response>;
const edge = { "x-forwarded-host": "cosmos.test", "x-forwarded-proto": "https" };

export const post = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
  route(new Request("http://localhost:3000/api/mcp", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...edge, ...headers },
  }));

/** The official client, its HTTP handed straight to the route. */
export async function connect(route: Route, token: string, pin?: "2026-07-28") {
  const client = new Client({ name: "spec", version: "1" }, pin ? { versionNegotiation: { mode: { pin } } } : {});
  await client.connect(new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { authorization: `Bearer ${token}`, ...edge } },
    fetch: async (url, init) => {
      if ((init?.method ?? "GET") !== "POST") return new Response(null, { status: 405 });
      return route(new Request(url, init));
    },
  }));
  return client;
}
