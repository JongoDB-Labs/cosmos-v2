// @vitest-environment jsdom
//
// USMCPO-96: a long team name (80 characters, no spaces) in the drawer's Team
// picker. The closed value is cut with the full name in its tooltip; the list
// opens below, wider than the picker, and the name wraps. Uses the REAL shared
// Select (card-detail-sheet.team.test.tsx mocks it and cannot see these parts).
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/providers/permissions-provider", () => ({
  usePermissions: () => ({ can: () => true }),
}));
vi.mock("@/components/chat/mention-typeahead", () => ({
  useOrgMembers: () => ({ data: [] }),
}));
vi.mock("@/components/mentions/entity-mention-picker", () => ({
  EntityMentionPicker: () => null,
}));
vi.mock("@/components/mentions/hooks", () => ({ useRefResolver: () => new Map() }));
vi.mock("@/components/notes/editor/rich-text-editor", () => ({
  NoteRichTextEditor: () => null,
}));
vi.mock("@/components/chat/markdown-content", () => ({
  MarkdownContent: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("@/components/mentions/mentioned-in", () => ({ MentionedIn: () => null }));
vi.mock("@/components/work-items/links-section", () => ({
  WorkItemLinksSection: () => null,
}));
vi.mock("@/components/roadmap/roadmap-description-field", () => ({
  RoadmapDescriptionField: () => null,
}));
vi.mock("@/components/files/work-item-document-source", () => ({
  WorkItemDocumentSource: () => null,
}));
// Stubbed for the same reason as the source chip above: it is a react-query
// consumer, and this suite renders the sheet without a QueryClientProvider.
vi.mock("@/components/files/work-item-attachments", () => ({
  WorkItemAttachments: () => null,
}));

vi.mock("@/hooks/use-work-item-types", () => ({
  selectableTypes: <T,>(types: T[]) => types,
  useWorkItemTypes: () => ({
    types: [
      { id: "wt", key: "software.story", name: "Story" },
      { id: "wt2", key: "software.bug", name: "Bug" },
    ],
  }),
}));
vi.mock("@/hooks/use-custom-fields", () => ({
  useCustomFields: () => ({ fields: [] }),
  fieldAppliesToType: () => false,
}));
// The workflow's transitions: unknown here, so every status is offered.
vi.mock("@/hooks/use-item-transitions", () => ({ useItemTransitions: () => null }));
// A react-query consumer too (the marks on assignees who can't see the
// project), and this suite renders the sheet without a QueryClientProvider.
vi.mock("@/hooks/use-project-member-visibility", () => ({ useMembersWhoCantSeeProject: () => null }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

import { CardDetailSheet } from "@/components/work-items/card-detail-sheet";
import type { WorkItem } from "@/types/models";

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView =
    Element.prototype.scrollIntoView || (() => {});
  for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
    // @ts-expect-error no-op pointer-capture stubs for jsdom
    if (!Element.prototype[m]) Element.prototype[m] = () => {};
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function itemFixture(over: Partial<WorkItem> = {}): WorkItem {
  return {
    id: "W1",
    ticketNumber: 1,
    title: "Original title",
    description: "saved description",
    columnKey: "todo",
    priority: "MEDIUM",
    workCategory: "BUSINESS",
    parentId: null,
    children: [],
    storyPoints: null,
    startDate: null,
    dueDate: null,
    intervalId: null,
    assigneeId: null,
    assignees: [],
    workItemTypeId: "wt",
    workItemType: {
      id: "wt",
      key: "software.story",
      name: "Story",
      icon: null,
      color: null,
    },
    customFields: {},
    ...over,
  } as unknown as WorkItem;
}

const SHEET_PROPS = {
  open: true as const,
  onOpenChange: () => {},
  orgId: "org",
  projectId: "proj",
  members: [],
  intervals: [],
  columns: [{ key: "todo", name: "To Do" } as never],
  onUpdate: () => {},
};

const LONG = "W".repeat(80);
const TEAMS = [
  { id: "team-al", name: "Alpha" },
  { id: "team-long", name: LONG },
];
const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);
const trigger = () => screen.getByRole("combobox", { name: "Team" });

describe("the Team field with a long name (USMCPO-96)", () => {
  it("the closed picker shows the name with the full name in its tooltip", () => {
    global.fetch = vi.fn(async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;
    render(<CardDetailSheet {...SHEET_PROPS} teams={TEAMS} item={itemFixture({ teamId: "team-long" })} />);
    expect(trigger()).toHaveTextContent(LONG);
    const value = trigger().querySelector("span[title]");
    expect(value).toHaveAttribute("title", LONG);
    expect(cls(value)).toContain("truncate");
  });

  it("an unknown team id reads Unknown team", () => {
    global.fetch = vi.fn(async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;
    render(<CardDetailSheet {...SHEET_PROPS} teams={TEAMS} item={itemFixture({ teamId: "team-gone" })} />);
    expect(trigger()).toHaveTextContent("Unknown team");
  });

  it("the list opens below, wider than the picker, and the name wraps", async () => {
    global.fetch = vi.fn(async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;
    render(<CardDetailSheet {...SHEET_PROPS} teams={TEAMS} item={itemFixture({ teamId: "team-al" })} />);
    await userEvent.setup().click(trigger());
    const option = await screen.findByRole("option", { name: LONG });
    const popup = option.closest("[data-slot=select-content]");
    expect(popup).toHaveAttribute("data-align-trigger", "false");
    expect(cls(popup)).toEqual(expect.arrayContaining(["w-max", "min-w-(--anchor-width)", "max-w-[min(20rem,calc(100vw-2rem))]"]));
    expect(cls(popup)).not.toContain("w-(--anchor-width)");
    expect(cls(popup)).not.toContain("min-w-36");
    const text = option.querySelector("span.whitespace-normal");
    expect(cls(text)).toEqual(expect.arrayContaining(["min-w-0", "whitespace-normal", "[overflow-wrap:anywhere]"]));
  });
});
