// @vitest-environment node
//
// USMCPO-58 1b: which header the project layout renders. No DOM render: the
// layout is called directly and its element tree walked, so the props each
// strip gets are compared to a fixture. With the switch off the old strip gets
// exactly today's props, whatever Team layout prefs are lying around; with it
// on, the new header and the picker render and the old strip does not.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { OrgRole } from "@prisma/client";
import { Permission } from "@/lib/rbac/permissions";

const { prisma, getAuthContext, canReadProject, canManageProject, canManageBoardsInProject, teamIdsForActor, canReadInProject } =
  vi.hoisted(() => ({
    prisma: {
      project: { findFirst: vi.fn() },
      organization: { findUnique: vi.fn() },
      userPreferences: { findUnique: vi.fn() },
      board: { findMany: vi.fn() },
      team: { findMany: vi.fn() },
      teamMember: { findMany: vi.fn() },
    },
    getAuthContext: vi.fn(),
    canReadProject: vi.fn(async () => true),
    canManageProject: vi.fn(async () => false),
    canManageBoardsInProject: vi.fn(async () => false),
    teamIdsForActor: vi.fn(async () => [] as string[]),
    canReadInProject: vi.fn(async () => true),
  }));
vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("REDIRECT");
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/lib/rbac/project-access", async (orig) => ({ ...((await orig()) as object), canReadProject }));
vi.mock("@/lib/rbac/scope", () => ({ canManageProject }));
vi.mock("@/lib/rbac/project-role", () => ({ canManageBoardsInProject }));
vi.mock("@/lib/rbac/team-membership", () => ({ teamIdsForActor }));
vi.mock("@/lib/rbac/require-project-read", async (orig) => ({ ...((await orig()) as object), canReadInProject }));
vi.mock("@/components/security/classification-banner", () => ({ ClassificationBanner: () => null }));
vi.mock("@/components/assistant/page-context-registrars", () => ({ ProjectPageContext: () => null }));

import ProjectLayout from "./layout";
import { ProjectBoardTabs } from "./board-tabs";
import { TeamLayoutTabs } from "./team-layout-tabs";
import Link from "next/link";
import { TeamPicker } from "@/components/projects/team-picker";
import { TeamLayoutProvider } from "@/components/projects/team-layout-context";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

function all(node: ReactNode, type: unknown, out: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) node.forEach((n) => all(n, type, out));
  else if (isValidElement(node)) {
    if (node.type === type) out.push(node as ReactElement<Record<string, unknown>>);
    all((node.props as { children?: ReactNode }).children, type, out);
  }
  return out;
}

const boardRows = [
  { id: "b-scrum", name: "Sprint A", type: "SCRUM", slug: "sprint-a", teamId: A, ownerId: USER, sortOrder: 0 },
  { id: "b-backlog", name: "Backlog A", type: "BACKLOG", slug: "backlog-a", teamId: A, ownerId: null, sortOrder: 1 },
  { id: "b-dash", name: "Dash", type: "DASHBOARD", slug: "dash", teamId: B, ownerId: USER, sortOrder: 2 },
  { id: "b-kanban", name: "Kanban", type: "KANBAN", slug: "kanban", teamId: null, ownerId: null, sortOrder: 3 },
];

function seed(settings: Record<string, unknown>) {
  getAuthContext.mockResolvedValue({
    userId: USER,
    orgId: ORG,
    orgRole: OrgRole.MEMBER,
    permissions: Permission.PROJECT_READ | Permission.BOARD_READ,
    basePermissions: Permission.PROJECT_READ | Permission.BOARD_READ,
    abacRules: [],
  });
  prisma.project.findFirst.mockResolvedValue({
    id: PROJECT,
    key: "PROJ",
    name: "Proj",
    enabledFeatures: ["goal"],
    settings,
    // The layout's own include (no sortOrder): the old strip's list.
    boards: boardRows.map((b) => ({ id: b.id, name: b.name, type: b.type, slug: b.slug, teamId: b.teamId, ownerId: b.ownerId })),
  });
  prisma.board.findMany.mockResolvedValue(boardRows);
  prisma.organization.findUnique.mockResolvedValue({ settings: {} });
  // Leftover Team layout prefs, plus old strip prefs.
  prisma.userPreferences.findUnique.mockResolvedValue({
    tabPrefs: {
      [PROJECT]: {
        teamId: A,
        standup: true,
        layoutHiddenIds: ["board:b-kanban"],
        layoutMoreOrder: ["board:b-kanban"],
        tabOrder: ["board:b-kanban"],
        hiddenBoardIds: ["b-dash"],
      },
    },
    defaultBoardId: null,
  });
  prisma.team.findMany.mockResolvedValue([
    { id: A, name: "Alpha" },
    { id: B, name: "Bravo" },
  ]);
  prisma.teamMember.findMany.mockResolvedValue([{ teamId: A, isLead: true }]);
  teamIdsForActor.mockResolvedValue([A]);
  canManageBoardsInProject.mockResolvedValue(true);
}

const layout = () => ProjectLayout({ params: Promise.resolve({ orgSlug: "acme", projectKey: "PROJ" }), children: null });

beforeEach(() => vi.clearAllMocks());

describe("project layout with Team layout off (unchanged)", () => {
  it("the old strip gets today's props; no new header, no picker; the provider reports off", async () => {
    seed({ hiddenBoardIds: ["b-backlog"] });
    const tree = await layout();
    const [strip, ...more] = all(tree, ProjectBoardTabs);
    expect(more).toEqual([]);
    expect(strip.props).toEqual({
      orgSlug: "acme",
      projectKey: "PROJ",
      orgId: ORG,
      projectId: PROJECT,
      // narrowBoards: the viewer is on team A only.
      boards: [
        { id: "b-scrum", name: "Sprint A", type: "SCRUM", slug: "sprint-a" },
        { id: "b-backlog", name: "Backlog A", type: "BACKLOG", slug: "backlog-a" },
        { id: "b-kanban", name: "Kanban", type: "KANBAN", slug: "kanban" },
      ],
      enabledFeatures: ["goal", "filters"],
      canManageBoards: false,
      canCreateBoards: true,
      ownedBoardIds: [],
      canSetProjectDefault: false,
      defaultBoardId: null,
      defaultTab: null,
      projectDefaultTab: null,
      hiddenBoardIds: ["b-dash"],
      hiddenFeatureTabs: [],
      tabOrder: ["board:b-kanban"],
      featureTabLabels: {},
    });
    expect(all(tree, TeamLayoutTabs)).toEqual([]);
    expect(all(tree, TeamPicker)).toEqual([]);
    const [provider] = all(tree, TeamLayoutProvider);
    expect(provider.props).toMatchObject({ teamLayout: false, teams: [], initialPrefs: { teamId: null, standup: false, layoutHiddenIds: [], layoutMoreOrder: [] } });
    // None of the loader's own reads ran.
    expect(prisma.board.findMany).not.toHaveBeenCalled();
    expect(prisma.team.findMany).not.toHaveBeenCalled();
  });
});

describe("project layout with Team layout on", () => {
  it("renders the new header and the picker, not the old strip", async () => {
    seed({ teamLayout: true });
    const tree = await layout();
    expect(all(tree, ProjectBoardTabs)).toEqual([]);
    const [tabs, ...moreTabs] = all(tree, TeamLayoutTabs);
    expect(moreTabs).toEqual([]);
    const [picker] = all(tree, TeamPicker);
    expect(picker).toBeDefined();
    const boards = tabs.props.boards as Record<string, unknown>[];
    expect(boards.map((b) => b.id)).toEqual(["b-scrum", "b-backlog", "b-kanban"]);
    for (const b of boards) expect(b).not.toHaveProperty("ownerId");
    expect(picker.props.boards).toEqual(boards);
    expect(tabs.props).toMatchObject({ base: "/acme/projects/PROJ", orgId: ORG, projectId: PROJECT, canCreateBoards: true, canManageBoards: false });
    const [provider] = all(tree, TeamLayoutProvider);
    expect(provider.props).toMatchObject({
      teamLayout: true,
      teams: [
        { id: A, name: "Alpha" },
        { id: B, name: "Bravo" },
      ],
      initialPrefs: { teamId: A, standup: true, layoutHiddenIds: ["board:b-kanban"], layoutMoreOrder: ["board:b-kanban"] },
    });
  });

  it("no picker when the project has no teams", async () => {
    seed({ teamLayout: true });
    prisma.team.findMany.mockResolvedValue([]);
    prisma.teamMember.findMany.mockResolvedValue([]);
    const tree = await layout();
    expect(all(tree, TeamLayoutTabs)).toHaveLength(1);
    expect(all(tree, TeamPicker)).toEqual([]);
  });
});

// USMCPO-98: the header changes are Team layout only. Classic gets today's markup.
describe("project header markup, classic vs Team layout", () => {
  const ROW = "flex items-center gap-3 border-b px-4 py-1.5";
  const IDENTITY = "flex shrink-0 items-center gap-3";
  const parts = (tree: ReactNode) => {
    const divs = all(tree, "div");
    const links = all(tree, Link);
    const text = (el: ReactElement<Record<string, unknown>>) =>
      ([] as unknown[]).concat(el.props.children as unknown).filter((c) => typeof c === "string").join("");
    const linkTo = (suffix: string) => links.find((l) => String(l.props.href).endsWith(suffix))!;
    return {
      row: divs.find((d) => String(d.props.className).includes("border-b"))!,
      identity: divs.find((d) => String(d.props.className).includes("items-center gap-3") && !String(d.props.className).includes("border-b"))!,
      block: divs.find((d) => String(d.props.className).includes("flex-wrap")),
      actions: divs.find((d) => String(d.props.className).startsWith("flex shrink-0 items-center gap-1"))!,
      h1: all(tree, "h1")[0],
      intervals: linkTo("/intervals"),
      importLink: linkTo("/import"),
      text,
    };
  };
  it("classic: today's row, identity group, h1 (no title) and labelled Intervals and Import", async () => {
    seed({});
    const current = await prisma.project.findFirst();
    prisma.project.findFirst.mockResolvedValue({ ...current, enabledFeatures: ["goal", "interval"] });
    const p = parts(await layout());
    expect(p.row.props.className).toBe(ROW);
    expect(p.identity.props.className).toBe(IDENTITY);
    expect(p.block).toBeUndefined();
    expect(p.actions.props.className).toBe("flex shrink-0 items-center gap-1");
    expect(p.h1.props.className).toBe("text-lg font-semibold");
    expect(p.h1.props.title).toBeUndefined();
    expect(p.text(p.intervals)).toBe("Intervals");
    expect(p.intervals.props["aria-label"]).toBeUndefined();
    expect(p.text(p.importLink)).toBe("Import");
    expect(p.importLink.props["aria-label"]).toBeUndefined();
  });

  it("Team layout: identity and tabs share a wrapping block, actions stay one line tall, the name is capped with its full text on hover, Intervals and Import are icon buttons", async () => {
    seed({ teamLayout: true });
    const current = await prisma.project.findFirst();
    prisma.project.findFirst.mockResolvedValue({ ...current, enabledFeatures: ["goal", "interval"] });
    const p = parts(await layout());
    const cls = (el: ReactElement<Record<string, unknown>>) => String(el.props.className).split(" ");
    expect(cls(p.row)).toEqual(expect.arrayContaining(["border-b", "items-start"]));
    expect(cls(p.row)).not.toContain("flex-wrap");
    expect(cls(p.block!)).toEqual(expect.arrayContaining(["flex-wrap", "flex-1", "min-w-0"]));
    // Identity and the tabs are inside the block; the actions are not.
    expect(all(p.block!, "div")).toContain(p.identity);
    expect(all(p.block!, TeamLayoutTabs)).toHaveLength(1);
    expect(all(p.block!, "div")).not.toContain(p.actions);
    expect(cls(p.identity)).toEqual(expect.arrayContaining(["min-h-9", "min-w-0", "shrink", "flex-wrap"]));
    expect(cls(p.actions)).toContain("h-9");
    expect(String(p.h1.props.className).split(" ")).toEqual(expect.arrayContaining(["truncate", "max-w-32"]));
    expect(p.h1.props.title).toBe("Proj");
    expect(p.intervals.props["aria-label"]).toBe("Intervals");
    expect(p.intervals.props.title).toBe("Intervals");
    expect(p.text(p.intervals)).toBe("");
    expect(p.importLink.props["aria-label"]).toBe("Import");
    expect(p.importLink.props.title).toBe("Import");
    expect(p.text(p.importLink)).toBe("");
  });
});

// USMCPO-109 B1: under a Team layout Dashboard board the project content box is
// what scrolls, so it carries the keyboard room for the Claude button.
describe("project content box, classic vs Team layout", () => {
  const box = (tree: ReactNode) =>
    all(tree, "div").find((d) => String(d.props.className).includes("overflow-y-auto overflow-x-hidden"))!;
  it("classic: today's classes, no board-scroll-room", async () => {
    seed({});
    expect(box(await layout()).props.className).toBe("flex-1 min-h-0 overflow-y-auto overflow-x-hidden");
  });
  it("Team layout: board-scroll-room added", async () => {
    seed({ teamLayout: true });
    expect(String(box(await layout()).props.className).split(" ")).toContain("board-scroll-room");
  });
});
