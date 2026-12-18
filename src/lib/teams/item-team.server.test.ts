// COSMOS-204, server side: the create and update APIs ask teamProjectError
// before writing an item's team, so no request can file work under a team
// from another project.
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prisma } = vi.hoisted(() => ({
  prisma: { team: { findFirst: vi.fn() } },
}));
vi.mock("@/lib/db/client", () => ({ prisma }));

import { teamItemScope, teamProjectError, TEAM_NOT_IN_PROJECT_MESSAGE } from "./item-team.server";

beforeEach(() => vi.clearAllMocks());

describe("teamProjectError", () => {
  it("accepts a team from the item's own project", async () => {
    prisma.team.findFirst.mockResolvedValue({ id: "t1" });
    expect(await teamProjectError({ projectId: "p1", teamId: "t1" })).toBeNull();
    expect(prisma.team.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "t1", projectId: "p1" } }),
    );
  });

  it("rejects a team that isn't in the project", async () => {
    prisma.team.findFirst.mockResolvedValue(null);
    expect(await teamProjectError({ projectId: "p1", teamId: "elsewhere" })).toBe(
      TEAM_NOT_IN_PROJECT_MESSAGE,
    );
  });

  it("lets a team be left out or cleared without a lookup", async () => {
    expect(await teamProjectError({ projectId: "p1", teamId: null })).toBeNull();
    expect(await teamProjectError({ projectId: "p1", teamId: undefined })).toBeNull();
    expect(prisma.team.findFirst).not.toHaveBeenCalled();
  });
});

// USMCPO-65: Planning and Review count a team's work by the board's team rule.
describe("teamItemScope", () => {
  const T1 = "11111111-1111-4111-8111-111111111111";
  const ELSEWHERE = "22222222-2222-4222-8222-222222222222";
  const member = (userId: string) => ({ projectMember: { orgMember: { userId } } });

  it("is null for All teams, without a lookup", async () => {
    expect(await teamItemScope(prisma as never, "p1", null)).toBeNull();
    expect(await teamItemScope(prisma as never, "p1", "")).toBeNull();
    expect(prisma.team.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a malformed id with a 400, without a lookup", async () => {
    await expect(teamItemScope(prisma as never, "p1", "not-a-uuid")).rejects.toMatchObject({
      status: 400,
      code: "invalid_request",
    });
    expect(prisma.team.findFirst).not.toHaveBeenCalled();
  });

  it("matches nothing for a team not in this project", async () => {
    prisma.team.findFirst.mockResolvedValue(null);
    expect(await teamItemScope(prisma as never, "p1", ELSEWHERE)).toEqual({
      memberUserIds: [],
      where: { id: { in: [] } },
    });
  });

  it("is the team's own items plus team-less items assigned to its members", async () => {
    prisma.team.findFirst.mockResolvedValue({ members: [member("u1"), member("u2")] });
    expect(await teamItemScope(prisma as never, "p1", T1)).toEqual({
      memberUserIds: ["u1", "u2"],
      where: { OR: [{ teamId: T1 }, { teamId: null, assigneeId: { in: ["u1", "u2"] } }] },
    });
  });

  it("still matches items naming a team that has no current members", async () => {
    prisma.team.findFirst.mockResolvedValue({ members: [] });
    expect(await teamItemScope(prisma as never, "p1", T1)).toEqual({
      memberUserIds: [],
      where: { teamId: T1 },
    });
  });

  it("reads the team within the project, current members only", async () => {
    prisma.team.findFirst.mockResolvedValue({ members: [] });
    await teamItemScope(prisma as never, "p1", T1);
    expect(prisma.team.findFirst).toHaveBeenCalledWith({
      where: { id: T1, projectId: "p1" },
      select: {
        members: {
          where: { projectMember: { orgMember: { removedAt: null } } },
          select: { projectMember: { select: { orgMember: { select: { userId: true } } } } },
        },
      },
    });
  });
  // The mock cannot tell an unknown team from another project's team; the DB
  // test (ceremony-team-rule.db.test.ts) proves that case.
});
