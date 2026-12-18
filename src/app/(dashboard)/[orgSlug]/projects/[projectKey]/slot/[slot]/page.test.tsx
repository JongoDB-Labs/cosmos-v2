// @vitest-environment node
//
// USMCPO-58 1b: the Team layout slot page. Refuses before it reads; not found
// when the switch is off or the slot is unknown; redirects when a visible board
// fills the slot; offers Create only with the create right, BOARD_READ, and the
// board type enabled.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { isValidElement, type ReactElement } from "react";

const { prisma, getAuthContext, redirect, notFound, canReadProject, canReadInProject, loadTeamLayoutInput } = vi.hoisted(() => ({
  prisma: { project: { findFirst: vi.fn() } },
  getAuthContext: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  canReadProject: vi.fn(async () => true),
  canReadInProject: vi.fn(async () => true),
  loadTeamLayoutInput: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("next/navigation", () => ({ redirect, notFound }));
vi.mock("@/lib/rbac/project-access", () => ({ canReadProject }));
vi.mock("@/lib/rbac/require-project-read", () => ({ canReadInProject }));
vi.mock("@/lib/projects/team-layout.server", () => ({ loadTeamLayoutInput }));
vi.mock("./slot-empty-state", () => ({ SlotEmptyState: () => null }));

import { SlotPageContent } from "./slot-page-content";
import { SlotEmptyState } from "./slot-empty-state";
import { FX_BASE, FX_SPRINT_HREF, fxLoad } from "@/lib/projects/__tests__/team-layout-fixture";

const run = (slot: string) => SlotPageContent({ params: Promise.resolve({ orgSlug: "acme", projectKey: "PROJ", slot }) });
function project(settings: Record<string, unknown> = { teamLayout: true }) {
  prisma.project.findFirst.mockResolvedValue({ id: "p", enabledFeatures: [], settings });
}
const withFlags = (canCreateBoards: boolean, over = {}) => {
  const l = fxLoad(over);
  return { ...l, flags: { ...l.flags, canCreateBoards } };
};
type EmptyProps = { canCreate: boolean; slot: string; type: string; base: string };

beforeEach(() => {
  vi.clearAllMocks();
  getAuthContext.mockResolvedValue({ userId: "u", orgId: "o" });
  canReadProject.mockResolvedValue(true);
  canReadInProject.mockResolvedValue(true);
  project();
  loadTeamLayoutInput.mockResolvedValue(withFlags(true, { boards: [] }));
});

describe("slot page", () => {
  it("not found when the viewer may not read the project, before any other read", async () => {
    canReadProject.mockResolvedValueOnce(false);
    await expect(run("sprint")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(loadTeamLayoutInput).not.toHaveBeenCalled();
  });

  it("not found when the switch is off", async () => {
    project({});
    await expect(run("sprint")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(loadTeamLayoutInput).not.toHaveBeenCalled();
  });

  it("not found for an unknown slot", async () => {
    await expect(run("kanban")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("the shared fixture: a visible board fills the slot → redirect to it", async () => {
    loadTeamLayoutInput.mockResolvedValue(fxLoad());
    await expect(run("sprint")).rejects.toThrow(`REDIRECT:${FX_SPRINT_HREF}`);
    expect(loadTeamLayoutInput).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "p" }), FX_BASE);
  });

  it("empty: Create shown with the create right, BOARD_READ and the type enabled", async () => {
    const el = (await run("planning")) as ReactElement<EmptyProps>;
    expect(isValidElement(el) && el.type).toBe(SlotEmptyState);
    expect(el.props).toMatchObject({ canCreate: true, slot: "planning", type: "SPRINT_PLANNING", base: FX_BASE });
    // No board rows or owners reach the client.
    expect(Object.keys(el.props).sort()).toEqual(["base", "canCreate", "orgId", "projectId", "slot", "type"]);
  });

  it("no Create without the create right", async () => {
    loadTeamLayoutInput.mockResolvedValue(withFlags(false, { boards: [] }));
    expect(((await run("planning")) as ReactElement<EmptyProps>).props.canCreate).toBe(false);
  });

  it("no Create without BOARD_READ", async () => {
    canReadInProject.mockResolvedValue(false);
    expect(((await run("planning")) as ReactElement<EmptyProps>).props.canCreate).toBe(false);
    expect(canReadInProject).toHaveBeenCalledWith(expect.anything(), "p", "BOARD_READ");
  });

  it("no Create when the board type is disabled for the project", async () => {
    project({ teamLayout: true, disabledBoardTypes: ["SPRINT_PLANNING"] });
    expect(((await run("planning")) as ReactElement<EmptyProps>).props.canCreate).toBe(false);
  });

  it("encodes the params in the base its links are built on", async () => {
    await SlotPageContent({ params: Promise.resolve({ orgSlug: "/a", projectKey: "b/c", slot: "sprint" }) });
    expect(loadTeamLayoutInput).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), "/%2Fa/projects/b%2Fc");
  });
});
