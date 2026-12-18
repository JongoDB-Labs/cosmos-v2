// @vitest-environment node
//
// An access rule that names one project, through a real route and database: the
// rule and the query must agree on which project the request is about.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { Permission } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { GET } from "./route";

const stamp = Math.random().toString(16).slice(2, 8).padEnd(6, "0");
// Letters in the id, so each spelling is a different text.
const projectId = `ab12cd34-5e6f-4a7b-8c9d-000000${stamp}`;
const noHyphens = projectId.replaceAll("-", "");
let orgId = "", userId = "";

const open = async (typed: string, ruleValue?: string) => {
  h.ctx = {
    userId, orgId, orgRole: "MEMBER",
    permissions: Permission.ANALYTICS_READ, basePermissions: Permission.ANALYTICS_READ,
    abacRules: ruleValue === undefined
      ? []
      : [{ effect: "deny", actions: ["ANALYTICS_READ"], conditions: [{ attr: "projectId", op: "eq", value: ruleValue }] }],
  } satisfies AuthContext;
  const res = await GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ orgId, projectId: typed }) });
  return res.status;
};

beforeAll(async () => {
  userId = (await prisma.user.create({ data: { email: `rules-${stamp}@rules.test`, displayName: "reader" } })).id;
  orgId = (await prisma.organization.create({ data: { name: `rules ${stamp}`, slug: `rules-${stamp}` } })).id;
  await prisma.orgMember.create({ data: { orgId, userId, role: "MEMBER", permissions: "0" } });
  await prisma.project.create({ data: { id: projectId, orgId, name: "Ruled", key: `RU${stamp.slice(0, 3).toUpperCase()}` } });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: userId } }).catch(() => undefined);
});

describe("GET risks under a rule on the project", () => {
  it("opens without a rule, in either spelling (guard)", async () => {
    expect(await open(projectId)).toBe(200);
    expect(await open(noHyphens)).toBe(200);
  });
  it("is refused when both are in the normal spelling (guard)", async () => {
    expect(await open(projectId, projectId)).toBe(403);
  });
  it("is refused when the request's id is in another spelling", async () => {
    expect(await open(noHyphens, projectId)).toBe(403);
  });
  it("is refused when the stored rule's id is in another spelling", async () => {
    expect(await open(projectId, noHyphens)).toBe(403);
  });
});
