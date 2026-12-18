// @vitest-environment node
//
// USMCPO-58 1b: the project root with Team layout on lands on the user's
// default, the project's, else the Sprint slot, through the shared resolver.
// The switch-off cases are page.test.tsx, unchanged.
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prisma, getAuthContext, redirect, notFound, canReadProject, loadTeamLayoutInput } = vi.hoisted(() => ({
  prisma: { project: { findFirst: vi.fn() }, userPreferences: { findUnique: vi.fn() } },
  getAuthContext: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
  canReadProject: vi.fn(async () => true),
  loadTeamLayoutInput: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("next/navigation", () => ({ redirect, notFound }));
vi.mock("@/lib/rbac/project-access", () => ({ canReadProject }));
vi.mock("@/lib/projects/team-layout.server", () => ({ loadTeamLayoutInput }));
vi.mock("@/components/ui/page-shell", () => ({ PageShell: () => null }));

import ProjectPage from "./page";
import { FX_BASE, FX_BOARDS, FX_SPRINT_HREF, fxLoad } from "@/lib/projects/__tests__/team-layout-fixture";

const params = Promise.resolve({ orgSlug: "acme", projectKey: "PROJ" });
const NONE = { userDefaultTab: null, userDefaultBoardId: null, projectDefaultTab: null, projectDefaultBoardId: null };

async function landUrl(): Promise<string | null> {
  try {
    await ProjectPage({ params });
  } catch {
    // redirect()/notFound() throw by design.
  }
  const call = redirect.mock.calls.at(-1);
  return call ? (call[0] as string) : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  getAuthContext.mockResolvedValue({ userId: "u", orgId: "o" });
  canReadProject.mockResolvedValue(true);
  prisma.project.findFirst.mockResolvedValue({
    id: "p",
    settings: { teamLayout: true, defaultTab: "board:ignored-by-the-old-path" },
    enabledFeatures: [],
    boards: [{ id: "old-path-board" }],
  });
  loadTeamLayoutInput.mockResolvedValue(fxLoad());
});

describe("ProjectPage with Team layout on", () => {
  it("the shared fixture: no defaults → the Sprint slot's board for the header team", async () => {
    expect(await landUrl()).toBe(FX_SPRINT_HREF);
    expect(loadTeamLayoutInput).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "p" }), FX_BASE);
    // The old path's own reads do not run.
    expect(prisma.userPreferences.findUnique).not.toHaveBeenCalled();
  });

  it("default order: the user's default wins over the project's", async () => {
    loadTeamLayoutInput.mockResolvedValue(
      fxLoad({ defaults: { ...NONE, userDefaultTab: `board:${FX_BOARDS.kanban.id}`, projectDefaultTab: "feature:goal" } }),
    );
    expect(await landUrl()).toBe(`${FX_BASE}/boards/kanban`);
    loadTeamLayoutInput.mockResolvedValue(fxLoad({ defaults: { ...NONE, projectDefaultTab: "feature:goal" } }));
    expect(await landUrl()).toBe(`${FX_BASE}/goals`);
  });

  it("a slot-type default opens that slot's board for the header team, not the saved board", async () => {
    loadTeamLayoutInput.mockResolvedValue(fxLoad({ defaults: { ...NONE, userDefaultTab: `board:${FX_BOARDS.sprintA.id}` } }));
    expect(await landUrl()).toBe(FX_SPRINT_HREF);
  });

  it("no boards (no BOARD_READ) → /slot/sprint", async () => {
    loadTeamLayoutInput.mockResolvedValue(fxLoad({ boards: [] }));
    expect(await landUrl()).toBe(`${FX_BASE}/slot/sprint`);
  });

  it("someone who may not read the project gets not-found before the loader runs", async () => {
    canReadProject.mockResolvedValue(false);
    expect(await landUrl()).toBeNull();
    expect(notFound).toHaveBeenCalled();
    expect(loadTeamLayoutInput).not.toHaveBeenCalled();
  });

  it("encodes the params in the base its tab links are built on", async () => {
    await ProjectPage({ params: Promise.resolve({ orgSlug: "/a", projectKey: "b/c" }) }).catch(() => {});
    expect(loadTeamLayoutInput).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), "/%2Fa/projects/b%2Fc");
  });
});
