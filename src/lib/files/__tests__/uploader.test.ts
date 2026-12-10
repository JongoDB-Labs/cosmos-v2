import { describe, it, expect, vi, beforeEach } from "vitest";

const { prisma, avatars } = vi.hoisted(() => ({
  prisma: { user: { findMany: vi.fn() } },
  avatars: { map: new Map<string, string>(), calls: [] as unknown[][] },
}));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/users/avatar-srcs.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/users/avatar-srcs.server")>()),
  avatarSrcs: async (...args: unknown[]) => {
    avatars.calls.push(args);
    return avatars.map;
  },
}));

import type { AuthContext } from "@/lib/rbac/check";
import { uploadersByIds, withUploaders, FORMER_MEMBER } from "../uploader";

const ctx = { userId: "viewer", orgId: "org-1" } as AuthContext;
const ORG = "org-1";

const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

beforeEach(() => {
  vi.clearAllMocks();
  prisma.user.findMany.mockResolvedValue([]);
  avatars.map = new Map();
  avatars.calls = [];
});

/**
 * `Document.uploadedById` has no foreign key on purpose — a file has to outlive the
 * account that uploaded it — so a name is resolved here rather than joined. These are
 * about doing that once per page, and about the gone-account case being a label
 * rather than a crash or a dropped row.
 */
describe("uploadersByIds", () => {
  it("asks for each id once, however many rows carried it", async () => {
    prisma.user.findMany.mockResolvedValue([{ id: A, displayName: "A", avatarUrl: null }]);
    await uploadersByIds(ctx, ORG, [A, A, A, B, A]);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.findMany.mock.calls[0][0].where.id.in).toEqual([A, B]);
  });

  it("swaps a stored avatar for the URL this caller can fetch, for this org", async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: A, displayName: "A", avatarUrl: "data:image/png;base64,AAAA" },
      { id: B, displayName: "B", avatarUrl: "data:image/png;base64,BBBB" },
    ]);
    avatars.map = new Map([[A, "/api/v1/orgs/org-1/users/a/avatar?v=1"]]);
    const out = await uploadersByIds(ctx, ORG, [A, B]);
    expect(out.get(A)?.avatarUrl).toBe("/api/v1/orgs/org-1/users/a/avatar?v=1");
    // Not in the map (not a member here, or not fetchable by this caller): as stored.
    expect(out.get(B)?.avatarUrl).toBe("data:image/png;base64,BBBB");
    expect(avatars.calls).toHaveLength(1);
    expect(avatars.calls[0][0]).toBe(ctx);
    expect(avatars.calls[0][1]).toBe(ORG);
  });

  it("does not go to the database at all for an empty page", async () => {
    expect((await uploadersByIds(ctx, ORG, [])).size).toBe(0);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});

describe("withUploaders", () => {
  it("replaces the uuid with the person and removes the raw column", async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: A, displayName: "Maggie", avatarUrl: "/m.png" },
    ]);
    const [row] = await withUploaders(ctx, ORG, [{ id: "d1", uploadedById: A }]);
    expect(row.uploadedBy).toEqual({ id: A, displayName: "Maggie", avatarUrl: "/m.png" });
    // A list of user uuids is a roster. The id stays on the uploader object, where
    // it belongs to a row the caller can already see a name for.
    expect(row).not.toHaveProperty("uploadedById");
  });

  it("keeps the row when the account is gone, and says so", async () => {
    prisma.user.findMany.mockResolvedValue([]);
    const [row] = await withUploaders(ctx, ORG, [{ id: "d1", uploadedById: A }]);
    // Dropping the row would hide a file; saying "Unknown" would imply the id is
    // not known, and it is. The person is what is missing.
    expect(row.uploadedBy).toEqual({ id: A, ...FORMER_MEMBER });
    expect(FORMER_MEMBER.displayName).toBe("Former member");
  });

  it("resolves a mixed page without letting one gone account affect the others", async () => {
    prisma.user.findMany.mockResolvedValue([{ id: B, displayName: "Rachel", avatarUrl: null }]);
    const rows = await withUploaders(ctx, ORG, [
      { id: "d1", uploadedById: A },
      { id: "d2", uploadedById: B },
    ]);
    expect(rows.map((r) => r.uploadedBy.displayName)).toEqual(["Former member", "Rachel"]);
  });

  it("carries every other field through untouched", async () => {
    prisma.user.findMany.mockResolvedValue([{ id: A, displayName: "A", avatarUrl: null }]);
    const [row] = await withUploaders(ctx, ORG, [
      { id: "d1", uploadedById: A, filename: "a.pdf", size: 9, nested: { k: 1 } },
    ]);
    expect(row).toMatchObject({ id: "d1", filename: "a.pdf", size: 9, nested: { k: 1 } });
  });
});
