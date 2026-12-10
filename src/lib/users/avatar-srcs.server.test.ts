import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "@/lib/rbac/check";

const { findMany, scopedRosterUserIds } = vi.hoisted(() => ({
  findMany: vi.fn(),
  scopedRosterUserIds: vi.fn<(ctx: unknown) => Promise<string[] | null>>(),
}));
vi.mock("@/lib/db/client", () => ({ prismaUnfiltered: { orgMember: { findMany } } }));
vi.mock("@/lib/members/scoped-roster.server", () => ({ scopedRosterUserIds }));

import { avatarSrcs, avatarSrcsForPages, withAvatar } from "./avatar-srcs.server";
import { avatarSrc } from "./avatar-url.server";

const ORG = "11111111-1111-1111-1111-111111111111";
const MEMBER = "22222222-2222-2222-2222-222222222222";
const GONE = "33333333-3333-3333-3333-333333333333";
const PNG = `data:image/png;base64,${Buffer.from("PNG").toString("base64")}`;
const SVG = `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`;

const session: AuthContext = {
  userId: MEMBER, orgId: ORG, orgRole: "MEMBER", abacRules: [], basePermissions: 0n, permissions: 0n,
};
const key = (scopes: string[], projectScope?: string[]): AuthContext => ({
  ...session, isApiKey: true, scopes, ...(projectScope ? { projectScope } : {}),
});

beforeEach(() => {
  findMany.mockReset();
  scopedRosterUserIds.mockReset();
  // The real rule: no narrowing for a session or an org-wide key.
  scopedRosterUserIds.mockImplementation(async (ctx) =>
    (ctx as AuthContext).isApiKey && (ctx as AuthContext).projectScope?.length ? [MEMBER] : null,
  );
});

describe("avatarSrcs", () => {
  it("does not query when no avatar is servable", async () => {
    const out = await avatarSrcs(session, ORG, [
      { id: MEMBER, avatarUrl: null },
      { id: GONE, avatarUrl: SVG },
      { id: GONE, avatarUrl: "https://cdn.example.com/a.png" },
    ]);
    expect(out.size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
    expect(scopedRosterUserIds).not.toHaveBeenCalled();
  });

  it("maps a member's servable avatar to the same URL avatarSrc gives", async () => {
    findMany.mockResolvedValue([{ userId: MEMBER }]);
    const out = await avatarSrcs(session, ORG, [{ id: MEMBER, avatarUrl: PNG }]);
    expect(out.get(MEMBER)).toBe(avatarSrc(ORG, MEMBER, PNG));
    expect(out.get(MEMBER)).toMatch(new RegExp(`^/api/v1/orgs/${ORG}/users/${MEMBER}/avatar\\?v=`));
  });

  it("leaves out a user with no membership row in this org, so they keep their stored value", async () => {
    findMany.mockResolvedValue([{ userId: MEMBER }]);
    const out = await avatarSrcs(session, ORG, [{ id: MEMBER, avatarUrl: PNG }, { id: GONE, avatarUrl: PNG }]);
    expect(out.has(GONE)).toBe(false);
    expect(out.has(MEMBER)).toBe(true);
  });

  it("asks once, scoped to this org, with each user once however many rows name them", async () => {
    findMany.mockResolvedValue([{ userId: MEMBER }]);
    await avatarSrcs(session, ORG, Array.from({ length: 50 }, () => ({ id: MEMBER, avatarUrl: PNG })));
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toEqual({ orgId: ORG, userId: { in: [MEMBER] } });
  });

  describe("only hands out a URL the same caller can fetch", () => {
    it("converts for an org-wide key holding `read`", async () => {
      findMany.mockResolvedValue([{ userId: MEMBER }]);
      const out = await avatarSrcs(key(["read"]), ORG, [{ id: MEMBER, avatarUrl: PNG }]);
      expect(out.has(MEMBER)).toBe(true);
    });

    it("converts for a key whose scopes imply `read` (items:write)", async () => {
      findMany.mockResolvedValue([{ userId: MEMBER }]);
      const out = await avatarSrcs(key(["items:write"]), ORG, [{ id: MEMBER, avatarUrl: PNG }]);
      expect(out.has(MEMBER)).toBe(true);
    });

    it("converts nobody for a key without `read` (the endpoint would 403 it)", async () => {
      findMany.mockResolvedValue([{ userId: MEMBER }]);
      const out = await avatarSrcs(key(["time:read"]), ORG, [{ id: MEMBER, avatarUrl: PNG }]);
      expect(out.size).toBe(0);
      expect(findMany).not.toHaveBeenCalled();
    });

    it("converts only roster users for a project-scoped key", async () => {
      findMany.mockImplementation(async ({ where }) => where.userId.in.map((userId: string) => ({ userId })));
      const out = await avatarSrcs(key(["read"], ["p1"]), ORG, [
        { id: MEMBER, avatarUrl: PNG },
        { id: GONE, avatarUrl: PNG },
      ]);
      expect([...out.keys()]).toEqual([MEMBER]);
      // The off-roster user is not even looked up.
      expect(findMany.mock.calls[0][0].where.userId.in).toEqual([MEMBER]);
    });

    it("uses a roster the route already computed instead of computing it again", async () => {
      findMany.mockImplementation(async ({ where }) => where.userId.in.map((userId: string) => ({ userId })));
      const out = await avatarSrcs(key(["read"], ["p1"]), ORG, [
        { id: MEMBER, avatarUrl: PNG },
        { id: GONE, avatarUrl: PNG },
      ], { roster: [GONE] });
      expect([...out.keys()]).toEqual([GONE]);
      expect(scopedRosterUserIds).not.toHaveBeenCalled();
    });
  });

  describe("never throws", () => {
    it("keeps every stored value when the membership lookup fails", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      findMany.mockRejectedValue(new Error("pool exhausted"));
      await expect(avatarSrcs(session, ORG, [{ id: MEMBER, avatarUrl: PNG }])).resolves.toEqual(new Map());
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it("keeps every stored value when the roster lookup fails", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      scopedRosterUserIds.mockRejectedValue(new Error("boom"));
      await expect(avatarSrcs(key(["read"], ["p1"]), ORG, [{ id: MEMBER, avatarUrl: PNG }])).resolves.toEqual(new Map());
      warn.mockRestore();
    });
  });
});

describe("avatarSrcsForPages", () => {
  it("converts members without a caller, and never throws", async () => {
    findMany.mockResolvedValue([{ userId: MEMBER }]);
    const out = await avatarSrcsForPages(ORG, [{ id: MEMBER, avatarUrl: PNG }, { id: GONE, avatarUrl: PNG }]);
    expect(out.get(MEMBER)).toBe(avatarSrc(ORG, MEMBER, PNG));
    expect(out.has(GONE)).toBe(false);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    findMany.mockRejectedValue(new Error("down"));
    await expect(avatarSrcsForPages(ORG, [{ id: MEMBER, avatarUrl: PNG }])).resolves.toEqual(new Map());
    warn.mockRestore();
  });
});

describe("withAvatar", () => {
  it("swaps a mapped user and leaves anyone else as stored", () => {
    const avatars = new Map([[MEMBER, "/u"]]);
    expect(withAvatar({ id: MEMBER, avatarUrl: PNG, displayName: "M" }, avatars)).toEqual({ id: MEMBER, avatarUrl: "/u", displayName: "M" });
    expect(withAvatar({ id: GONE, avatarUrl: PNG }, avatars)).toEqual({ id: GONE, avatarUrl: PNG });
  });
});
