// @vitest-environment node
//
// USMCPO-58 1b: the Team layout keys of the caller's own tab prefs. `teamId`
// must be a team of THIS project (or All teams, or null), checked before
// anything is written; the More lists are bounded; every other key is kept.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { prisma, getAuthContext, requireProjectRead } = vi.hoisted(() => ({
  prisma: {
    organization: { findFirst: vi.fn() },
    project: { findFirst: vi.fn() },
    team: { findFirst: vi.fn() },
    userPreferences: { findUnique: vi.fn(), upsert: vi.fn() },
  },
  getAuthContext: vi.fn(),
  requireProjectRead: vi.fn(async () => undefined),
}));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("@/lib/rbac/require-project-read", () => ({ requireProjectRead }));

import { PUT } from "./route";
import { ALL_TEAMS } from "@/lib/teams/ceremony-team-scope";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const TEAM_HERE = "55555555-5555-4555-8555-555555555555";
const TEAM_ELSEWHERE = "66666666-6666-4666-8666-666666666666";

const put = (body: unknown) =>
  PUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ orgId: ORG, projectId: PROJECT }),
  });

/** What the upsert wrote for this project, or null when nothing was written. */
const written = () => {
  const call = prisma.userPreferences.upsert.mock.calls.at(-1) as unknown as [{ update: { tabPrefs: Record<string, unknown> } }] | undefined;
  return call ? (call[0].update.tabPrefs as Record<string, Record<string, unknown>>) : null;
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.organization.findFirst.mockResolvedValue({ id: ORG, slug: "acme" });
  getAuthContext.mockResolvedValue({ userId: USER, orgId: ORG });
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT });
  prisma.userPreferences.findUnique.mockResolvedValue({
    tabPrefs: {
      [PROJECT]: { tabOrder: ["board:x"], hiddenBoardIds: ["y"], defaultTab: "feature:goal" },
      [OTHER_PROJECT]: { tabOrder: ["board:z"] },
    },
  });
  prisma.userPreferences.upsert.mockResolvedValue({});
  // Only TEAM_HERE is a team of this project in this org.
  prisma.team.findFirst.mockImplementation(async ({ where }: { where: { id: string; projectId: string; orgId: string } }) =>
    where.id === TEAM_HERE && where.projectId === PROJECT && where.orgId === ORG ? { id: TEAM_HERE } : null,
  );
});

describe("PUT tab-prefs: Team layout keys", () => {
  it("saves each new key, and keeps this project's other keys and other projects' entries", async () => {
    const res = await put({
      teamId: TEAM_HERE,
      standup: true,
      layoutHiddenIds: ["board:a", "feature:kpi"],
      layoutMoreOrder: ["feature:kpi", "board:a"],
    });
    expect(res.status).toBe(200);
    const prefs = written()!;
    expect(prefs[PROJECT]).toEqual({
      tabOrder: ["board:x"],
      hiddenBoardIds: ["y"],
      defaultTab: "feature:goal",
      teamId: TEAM_HERE,
      standup: true,
      layoutHiddenIds: ["board:a", "feature:kpi"],
      layoutMoreOrder: ["feature:kpi", "board:a"],
    });
    expect(prefs[OTHER_PROJECT]).toEqual({ tabOrder: ["board:z"] });
    expect(await res.json()).toEqual(prefs[PROJECT]);
  });

  it("a team of another project is a 400 and nothing is written", async () => {
    const res = await put({ teamId: TEAM_ELSEWHERE, layoutHiddenIds: ["board:a"] });
    expect(res.status).toBe(400);
    expect(prisma.userPreferences.upsert).not.toHaveBeenCalled();
    // Looked up inside this project and this org.
    expect(prisma.team.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: TEAM_ELSEWHERE, projectId: PROJECT, orgId: ORG } }),
    );
  });

  it("accepts All teams and null (back to the default) without a team lookup", async () => {
    expect((await put({ teamId: ALL_TEAMS })).status).toBe(200);
    expect(written()![PROJECT].teamId).toBe(ALL_TEAMS);
    expect((await put({ teamId: null })).status).toBe(200);
    expect(written()![PROJECT].teamId).toBeNull();
    expect(prisma.team.findFirst).not.toHaveBeenCalled();
  });

  it("a teamId that is neither a uuid nor All teams is a 400", async () => {
    expect((await put({ teamId: "not-a-team" })).status).toBe(400);
    expect(prisma.userPreferences.upsert).not.toHaveBeenCalled();
  });

  it.each([["layoutHiddenIds"], ["layoutMoreOrder"]])("%s of 2001 entries is a 400", async (key) => {
    const res = await put({ [key]: Array.from({ length: 2001 }, (_, i) => `board:${i}`) });
    expect(res.status).toBe(400);
    expect(prisma.userPreferences.upsert).not.toHaveBeenCalled();
  });

  it("2000 entries are accepted", async () => {
    expect((await put({ layoutMoreOrder: Array.from({ length: 2000 }, (_, i) => `board:${i}`) })).status).toBe(200);
  });

  it('standup: "yes" is a 400', async () => {
    expect((await put({ standup: "yes" })).status).toBe(400);
    expect(prisma.userPreferences.upsert).not.toHaveBeenCalled();
  });

  it("a PUT without the new keys writes none of them", async () => {
    expect((await put({ tabOrder: ["board:q"] })).status).toBe(200);
    const p = written()![PROJECT];
    expect(Object.keys(p).sort()).toEqual(["defaultTab", "hiddenBoardIds", "tabOrder"]);
  });
});
