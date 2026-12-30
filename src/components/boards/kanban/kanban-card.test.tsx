// @vitest-environment jsdom
//
// COSMOS-52 — "hold Ctrl/Cmd to select multiple cards (activates bulk select)".
// The interaction itself already shipped (bulk multi-select 2.73.0, Ctrl/Cmd-click
// entry 2.81.1, shift-click range COSMOS-39/2.186.0) but had NO automated coverage.
// This locks the card-level click routing against regressions, mapping 1:1 to the
// ticket's acceptance criteria:
//   1. Ctrl (Win/Linux) or Cmd (macOS) + click adds the card to the selection
//      (→ onCtrlSelect) without opening it.
//   2/3. In select mode the card is a checkbox toggle with a clear selected
//      indication (aria-pressed + the check glyph + highlight ring).
//   4. A plain click (no modifier, not in select mode) opens the card only — it
//      never silently accretes a hidden selection.
// It also guards the shift-click range path so it keeps taking priority over the
// open/toggle branches whether or not select mode is already on.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { KanbanCard } from "./kanban-card";
import type { WorkItem, OrgMember } from "@/types/models";

// --- base-ui / dnd-kit need these in jsdom (see memory: testing-base-ui-in-jsdom) ---
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// useOrgMutation → useOrgSlug reads the pathname; give it a stable org URL.
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
}));

function makeItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: "w1",
    orgId: "o1",
    projectId: "p1",
    workItemTypeId: "t1",
    title: "Test card",
    description: "",
    columnKey: "todo",
    assigneeId: null,
    priority: "MEDIUM",
    intervalId: null,
    parentId: null,
    ticketNumber: 42,
    storyPoints: null,
    sortOrder: 0,
    dueDate: null,
    startDate: null,
    actualStart: null,
    completedAt: null,
    workCategory: "BUSINESS",
    tags: [],
    customFields: {},
    createdById: "u1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

type CardProps = Parameters<typeof KanbanCard>[0];

function renderCard(props: Partial<CardProps> = {}) {
  const item = props.item ?? makeItem();
  const members: OrgMember[] = props.members ?? [];
  const handlers = {
    onClick: vi.fn(),
    onToggleSelect: vi.fn(),
    onCtrlSelect: vi.fn(),
    onRangeSelect: vi.fn(),
    ...props,
  } as CardProps;

  const qc = new QueryClient();
  render(
    <QueryClientProvider client={qc}>
      <DndContext>
        <SortableContext items={[item.id]}>
          <KanbanCard {...handlers} item={item} members={members} />
        </SortableContext>
      </DndContext>
    </QueryClientProvider>,
  );

  return handlers;
}

// The card is a role=button named by its content, so its name always contains
// the title, in and out of select mode.
const getCard = () => screen.getByRole("button", { name: /Test card/ });

describe("KanbanCard click routing (COSMOS-52)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  it("Ctrl-click (Windows/Linux) adds the card to the selection without opening it", () => {
    const h = renderCard();
    fireEvent.click(getCard(), { ctrlKey: true });

    expect(h.onCtrlSelect).toHaveBeenCalledWith("w1");
    expect(h.onClick).not.toHaveBeenCalled();
    expect(h.onToggleSelect).not.toHaveBeenCalled();
  });

  it("Cmd-click (macOS) adds the card to the selection without opening it", () => {
    const h = renderCard();
    fireEvent.click(getCard(), { metaKey: true });

    expect(h.onCtrlSelect).toHaveBeenCalledWith("w1");
    expect(h.onClick).not.toHaveBeenCalled();
  });

  it("a plain click (no modifier) opens the card and never accretes a selection", () => {
    const h = renderCard();
    fireEvent.click(getCard());

    expect(h.onClick).toHaveBeenCalledTimes(1);
    expect(h.onClick).toHaveBeenCalledWith(expect.objectContaining({ id: "w1" }));
    expect(h.onCtrlSelect).not.toHaveBeenCalled();
    expect(h.onToggleSelect).not.toHaveBeenCalled();
  });

  it("shift-click takes the range path instead of opening the card", () => {
    const h = renderCard();
    fireEvent.click(getCard(), { shiftKey: true });

    expect(h.onRangeSelect).toHaveBeenCalledWith("w1");
    expect(h.onClick).not.toHaveBeenCalled();
  });

  it("in select mode a plain click toggles the card (checkbox behavior), not open", () => {
    const h = renderCard({ selectMode: true });
    fireEvent.click(getCard());

    expect(h.onToggleSelect).toHaveBeenCalledWith("w1");
    expect(h.onClick).not.toHaveBeenCalled();
    expect(h.onCtrlSelect).not.toHaveBeenCalled();
  });

  it("in select mode shift-click still ranges rather than toggling a single card", () => {
    const h = renderCard({ selectMode: true });
    fireEvent.click(getCard(), { shiftKey: true });

    expect(h.onRangeSelect).toHaveBeenCalledWith("w1");
    expect(h.onToggleSelect).not.toHaveBeenCalled();
  });

  it("a selected card shows a clear visual indication (aria-pressed + check glyph)", () => {
    renderCard({ selectMode: true, selected: true });
    const card = getCard();

    expect(card).toHaveAttribute("aria-pressed", "true");
    // The highlight ring marks the selected state visually.
    expect(card.className).toContain("border-primary");
    // The checkbox affordance renders a check glyph only when selected.
    expect(card.querySelector("svg")).not.toBeNull();
  });

  it("an unselected card in select mode is not marked pressed and shows no check", () => {
    renderCard({ selectMode: true, selected: false });
    const card = getCard();

    expect(card).toHaveAttribute("aria-pressed", "false");
    expect(card.querySelector("svg")).toBeNull();
  });

  it("outside select mode the card is a plain button, not a selection toggle", () => {
    renderCard();
    expect(getCard()).not.toHaveAttribute("aria-pressed");
  });
});

// WCAG 2.5.3 Label in Name (axe `label-content-name-mismatch`). The card was
// named by an aria-label, "Open #42: Test card", while it SHOWS the key, the
// title, the type chip, the points and the assignee's initial. A name that
// leaves out visible text fails speech input ("click Story" matches nothing)
// and hid everything but the title from a screen reader.
//
// axe itself cannot judge this here: jsdom has no layout, so axe reports the
// rule "incomplete" for the old card and the new one alike. These tests state
// the same containment directly, against the name testing-library computes.
describe("KanbanCard accessible name contains its visible text (WCAG 2.5.3)", () => {
  // jsdom applies no Tailwind, so it treats every span as `display: inline`
  // and joins their words with no space ("5points"). A browser puts a space
  // around each child that is not inline: the flex rows, the inline-flex
  // chips, and the sr-only spans, which are absolutely positioned and so
  // compute to `display: block`. These rules give the test those values.
  let style: HTMLStyleElement;
  beforeEach(() => {
    style = document.createElement("style");
    style.textContent =
      ".inline-flex { display: inline-flex; } .flex { display: flex; } .sr-only { position: absolute; display: block; }";
    document.head.appendChild(style);
  });
  afterEach(() => {
    style.remove();
    cleanup();
  });

  const ADA = {
    id: "m1",
    userId: "u-ada",
    user: { id: "u-ada", displayName: "Ada Lovelace", avatarUrl: null },
  } as unknown as OrgMember;
  const FULL = makeItem({
    title: "Fix the login",
    storyPoints: 5,
    assigneeId: "u-ada",
    workItemType: { name: "Story" },
  } as Partial<WorkItem>);

  /** Letters and digits only, lowercased: spacing and punctuation don't count. */
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

  /**
   * The only parts of the card that may be hidden from its name, because words
   * take their place: the avatar ("assigned to …") and the "+N" chip ("1 more
   * assignee …"). Anything else hidden would drop text the card shows.
   */
  const mayHide = (n: Element) =>
    n.matches('[data-slot="avatar"]') || /^\+\d+$/.test((n.textContent ?? "").trim());

  /** The card's text minus the parts it may hide: what its name must contain. */
  const spokenText = (card: HTMLElement) => {
    const copy = card.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => {
      if (mayHide(n)) n.remove();
    });
    return copy.textContent ?? "";
  };

  /** The card, its computed accessible name, and the text it shows. */
  function nameAndText() {
    let name = "";
    const card = screen.getByRole("button", {
      name: (computed) => {
        if (!computed.includes("Fix the login")) return false;
        name = computed;
        return true;
      },
    });
    return { card, name, text: card.textContent ?? "", spoken: spokenText(card) };
  }

  it("names the card by everything it shows", () => {
    renderCard({ item: FULL, members: [ADA] });
    const { name, text, spoken } = nameAndText();
    // Positive control: the card really shows the extra chips, so this is
    // more than the title being found in itself.
    for (const shown of ["#42", "Fix the login", "Story", "5", "A"]) {
      expect(text).toContain(shown);
    }
    // No aria-label stands in for the content: the name IS the content, less
    // only the avatar, which the words "assigned to Ada Lovelace" replace.
    expect(squash(name)).toContain(squash(spoken));
    expect(spoken).toContain("Fix the login");
    // And directly: the key and the type chip are in the name, not hidden.
    expect(name).toContain("#42");
    expect(name).toContain("Story");
  });

  it("hides nothing that shows text except the avatar and the +N chip", () => {
    renderCard({
      item: { ...FULL, assignees: [{ userId: "u-ada" }, { userId: "u-bob" }] } as WorkItem,
      members: [ADA],
    });
    const { card } = nameAndText();
    const hidden = [...card.querySelectorAll('[aria-hidden="true"]')].filter((n) => (n.textContent ?? "").trim());
    // Positive control: both allowed parts are rendered and hidden.
    expect(hidden.some((n) => n.matches('[data-slot="avatar"]'))).toBe(true);
    expect(hidden.some((n) => (n.textContent ?? "").trim() === "+1")).toBe(true);
    expect(hidden.filter((n) => !mayHide(n)).map((n) => n.textContent)).toEqual([]);
  });

  // The points chip shows a bare number and the avatar shows an initial, so
  // the name used to end "Story 5 A": a screen reader said "five, A" and
  // never what either meant.
  it("says what the number and the avatar mean", () => {
    renderCard({ item: FULL, members: [ADA] });
    const { name } = nameAndText();
    // Positive control: the browser's display values are in force here.
    const srOnly = document.querySelector(".sr-only");
    expect(srOnly && getComputedStyle(srOnly).display).toBe("block");
    expect(name).toMatch(/\b5 points\b/);
    expect(name).toMatch(/assigned to Ada Lovelace/);
    // The initial is a picture of the person, not a word to read out.
    expect(name).not.toMatch(/(^|\s)A(\s|$)/);
    // The words follow the chips they explain, in reading order. A regex, not
    // indexOf: indexOf is -1 for a missing word, which is "less than" anything.
    expect(name).toMatch(/#42 .*Story .*5 points .*assigned to Ada Lovelace/);
  });

  it("says one point, not one points", () => {
    renderCard({ item: { ...FULL, storyPoints: 1 }, members: [ADA] });
    expect(nameAndText().name).toMatch(/\b1 point assigned\b/);
  });

  // The whole avatar is hidden, not just its initial. An avatar with no text of
  // its own (its picture loaded, or only the initial hidden) is named by its
  // tooltip instead, which would say the person's name a second time.
  it("says the assignee's name once", () => {
    renderCard({ item: FULL, members: [ADA] });
    // Positive control: the avatar carries the tooltip that would repeat.
    expect(document.querySelector('[data-slot="avatar"]')).toHaveAttribute("title", "Ada Lovelace");
    expect(nameAndText().name.match(/Ada Lovelace/g)).toHaveLength(1);
  });

  // The "+N" chip beside the avatar was read as "+1": a number with no
  // meaning. Like the avatar, it now says what it means: how many more people
  // are assigned, and who when their names are loaded.
  const ADA_REF = { userId: "u-ada", user: { id: "u-ada", displayName: "Ada Lovelace", avatarUrl: null } };
  const BOB_REF = { userId: "u-bob", user: { id: "u-bob", displayName: "Bob", avatarUrl: null } };
  const CAROL_REF = { userId: "u-carol", user: { id: "u-carol", displayName: "Carol", avatarUrl: null } };

  it("says how many more people are assigned, and who", () => {
    renderCard({ item: { ...FULL, assignees: [ADA_REF, BOB_REF] }, members: [ADA] });
    // Positive control: the chip is there, showing "+1".
    expect(screen.getByText("+1")).toBeTruthy();
    const { name } = nameAndText();
    expect(name).toMatch(/assigned to Ada Lovelace 1 more assignee: Bob\b/);
    expect(name).not.toMatch(/\+1/);
  });

  it("names every other assignee, in the plural", () => {
    renderCard({ item: { ...FULL, assignees: [ADA_REF, BOB_REF, CAROL_REF] }, members: [ADA] });
    expect(nameAndText().name).toMatch(/assigned to Ada Lovelace 2 more assignees: Bob, Carol\b/);
  });

  it("says the count alone when the other names aren't loaded", () => {
    renderCard({ item: { ...FULL, assignees: [ADA_REF, { userId: "u-x" }, { userId: "u-y" }] }, members: [ADA] });
    const { name } = nameAndText();
    expect(name).toMatch(/assigned to Ada Lovelace 2 more assignees\b/);
    expect(name).not.toMatch(/assignees:/);
  });

  it("an unassigned card says nothing about an assignee", () => {
    renderCard({ item: { ...FULL, assigneeId: null }, members: [ADA] });
    expect(nameAndText().name).not.toMatch(/assigned/);
  });

  it("leads with the key and the title, the words a person reads and says", () => {
    renderCard({ item: FULL, members: [ADA] });
    expect(squash(nameAndText().name).startsWith(squash("#42 Fix the login"))).toBe(true);
  });

  it("is named by its content in select mode too, with the state in aria-pressed", () => {
    for (const selected of [false, true]) {
      renderCard({ item: FULL, members: [ADA], selectMode: true, selected });
      const { card, name, spoken } = nameAndText();
      expect(card).not.toHaveAttribute("aria-label");
      expect(card).toHaveAttribute("aria-pressed", String(selected));
      expect(squash(name)).toContain(squash(spoken));
      cleanup();
    }
  });
});

// A card's title sits one level below its column's (axe heading-order): h3 on a
// flat board's h2 column, h4 in a swimlane, whose columns are h3.
describe("KanbanCard title heading level", () => {
  afterEach(() => {
    cleanup();
  });

  it("is an h3 by default and an h4 when its column is nested in a swimlane", () => {
    renderCard();
    expect(screen.getByRole("heading", { level: 3, name: "Test card" })).toBeTruthy();
    cleanup();
    renderCard({ headingLevel: 4 });
    expect(screen.getByRole("heading", { level: 4, name: "Test card" })).toBeTruthy();
  });
});

// USMCPO-58 1d — stand-up markers on a card.
describe("KanbanCard stand-up markers", () => {
  afterEach(() => {
    cleanup();
  });
  const entry = { id: "w1", changes: [] as ("status" | "assignee" | "sprint")[], inProgress: false, movedToDone: false, newComments: 0 as number | null, blocked: false };

  it("no chips without a summary entry", () => {
    renderCard();
    expect(screen.queryByTestId("standup-markers")).toBeNull();
  });

  it("one text chip per change, done, comments and blocked", () => {
    renderCard({
      standup: { ...entry, changes: ["status", "assignee", "sprint"], movedToDone: true, newComments: 3, blocked: true },
      standupDay: "Fri",
    });
    for (const t of ["Status moved", "Reassigned", "Sprint changed", "Done since Fri", "3 new comments", "Blocked"]) {
      expect(screen.getByText(t)).toBeTruthy();
    }
  });

  it("no chip for false, zero or null; null comments show no comment chip", () => {
    renderCard({ standup: { ...entry, newComments: null }, standupDay: "Fri" });
    expect(screen.queryByTestId("standup-markers")).toBeNull();
    cleanup();
    renderCard({ standup: { ...entry, newComments: 0, blocked: true }, standupDay: "Fri" });
    expect(screen.queryByText(/new comment/)).toBeNull();
    expect(screen.getByText("Blocked")).toBeTruthy();
  });
});

// USMCPO-117 B: an archived card is not faded (opacity took its text under
// 4.5:1). It says so with a neutral "Archived item" badge, the first item of
// the card's wrapping metadata row, so it never squeezes the title in the
// key/title row, which does not wrap. No strike-through: archived is not
// settled (an open item can be archived), and resolved-strikethrough.arch
// allows line-through only through isWorkItemResolved.
describe("KanbanCard archived item (USMCPO-117)", () => {
  afterEach(cleanup);
  const classes = (el: Element) => el.className.split(/\s+/);

  it("an archived, unresolved card is not faded and leads its metadata row with the badge", () => {
    renderCard({ item: makeItem({ archivedAt: "2026-02-01T00:00:00Z" } as Partial<WorkItem>) });
    const card = getCard();
    expect(card.getAttribute("data-archived")).toBe("true");
    expect(classes(card).filter((c) => /(^|:)opacity-/.test(c))).toEqual([]);
    const badge = screen.getByText("Archived item");
    const metaRow = badge.parentElement!;
    expect(classes(metaRow)).toContain("flex-wrap");
    expect(metaRow.firstElementChild).toBe(badge);
    // The key/title row holds only the key and the title.
    const title = screen.getByRole("heading", { name: "Test card" });
    expect(title.parentElement!.children.length).toBe(2);
    expect(title.parentElement!.contains(badge)).toBe(false);
    expect(classes(title)).not.toContain("line-through");
  });

  it("CONTROL: a live card has no badge", () => {
    renderCard();
    expect(getCard().hasAttribute("data-archived")).toBe(false);
    expect(screen.queryByText("Archived item")).toBeNull();
  });
});
