// @vitest-environment jsdom
//
// The Sprint board with Team layout on.
//   USMCPO-109 B3: the strip is ONE button naming the shown interval (in an
//        <h2>) that opens a popover with the pills, All items and Manage; then
//        status, dates and the goal icon; for an ACTIVE interval, the bar,
//        "Day X of Y" (the Portfolio rule) and, for a sprint, "N of M pts"
//        from a report the Kanban sends for THIS board, sprint and team.
//   USMCPO-58 §14: the picker lists one Program Increment at a time, with ‹ ›
//        and a "No PI" group. It opens on the PI of `?interval=`, else the
//        current PI, else the latest; the auto-picked sprint does not choose it.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { EffectiveTeam } from "@/lib/projects/team-layout";
import type { Interval } from "@/types/models";
import type { PointsReport } from "@/components/boards/kanban/kanban-board";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const h = vi.hoisted(() => ({
  on: false,
  eff: { active: false } as EffectiveTeam,
  report: null as null | ((c: PointsReport) => void),
  search: "",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("@/components/boards/kanban/kanban-board", () => ({
  KanbanBoard: (props: { onPointsChange?: (c: PointsReport) => void }) => {
    h.report = props.onPointsChange ?? null;
    return <div data-testid="kanban" />;
  },
}));
vi.mock("@/components/intervals/intervals-workspace", () => ({ IntervalsWorkspace: () => null }));
vi.mock("@/components/projects/team-layout-context", () => ({
  useTeamLayout: () => ({ teamLayout: h.on, standup: false, setStandup: vi.fn(), writeTabPrefs: vi.fn() }),
  useEffectiveTeam: () => h.eff,
}));

import { SprintBoard, SprintPicker } from "./sprint-board";

/** SprintBoard reads its sprint list through React Query. A `wrapper`, so a
 *  rerender keeps the same client. */
function queryWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

function iv(p: Partial<Interval> & Pick<Interval, "id" | "name" | "number">): Interval {
  return {
    orgId: "o1",
    projectId: "p1",
    intervalKind: "SPRINT",
    goal: "",
    startDate: "2026-01-01T00:00:00.000Z",
    endDate: "2026-01-14T00:00:00.000Z",
    status: "PLANNED",
    parentId: null,
    report: null,
    ...p,
  };
}

// ── B3 strip and points ─────────────────────────────────────────────────────

const ACTIVE_SPRINT = { ...iv({ id: "s2", name: "Sprint 2", number: 2, status: "ACTIVE", goal: "Ship the importer" }), _count: { workItems: 9 } };

function renderBoard(list: unknown[] = [ACTIVE_SPRINT]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(list), { status: 200 })),
  );
  return render(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />, { wrapper: queryWrapper() });
}
const report = (c: Partial<Extract<PointsReport, { notReady?: undefined }>> | { notReady: true; teamId?: string | null }) =>
  act(() => h.report?.({ boardId: "b1", intervalId: "s2", teamId: null, done: 5, total: 13, estimated: true, ...c } as PointsReport));
/** The strip's sprint button, inside its <h2>. */
const sprintButton = () => within(screen.getByRole("heading", { level: 2 })).getByRole("button");
const pointsText = () => screen.queryByText(/ pts$/);

beforeEach(() => {
  h.on = false;
  h.eff = { active: false };
  h.report = null;
  h.search = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SprintBoard Team layout strip: day and bar (Portfolio rule)", () => {
  const pin = (iso: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  };
  it("Day 5 of 14 on 2026-01-05; Day 1 of 14 on the first day; the bar is timePct", async () => {
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    pin("2026-01-05T00:00:00.000Z");
    renderBoard();
    expect(await screen.findByText("Day 5 of 14")).toBeTruthy();
    const fill = screen.getByTestId("sprint-progress").querySelector("[style]") as HTMLElement;
    expect(fill.style.width).toBe("29%");
    cleanup();
    pin("2026-01-01T00:00:00.000Z");
    renderBoard();
    expect(await screen.findByText("Day 1 of 14")).toBeTruthy();
  });

  it("no item count and no 'days left' in Team layout", async () => {
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    pin("2026-01-05T00:00:00.000Z");
    renderBoard();
    await screen.findByText("Day 5 of 14");
    expect(screen.queryByText(/\d+ items?$/)).toBeNull();
    expect(screen.queryByText(/days? left/)).toBeNull();
    expect(screen.queryByText(/\d+\/\d+d$/)).toBeNull();
  });

  it("ACTIVE before its start: no Day text, no NaN or null; points still shown with no leading ' · '", async () => {
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    pin("2025-12-20T00:00:00.000Z");
    renderBoard();
    await screen.findByTestId("kanban");
    report({});
    expect(screen.queryByText(/Day /)).toBeNull();
    expect(screen.getByTestId("sprint-progress").textContent).toBe("5 of 13 pts");
    expect(document.body.textContent).not.toMatch(/NaN|null/);
  });

  it("end before start: no Day text and no bar", async () => {
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    pin("2026-01-05T00:00:00.000Z");
    renderBoard([{ ...ACTIVE_SPRINT, startDate: "2026-01-14T00:00:00.000Z", endDate: "2026-01-01T00:00:00.000Z" }]);
    await screen.findByTestId("kanban");
    expect(screen.queryByText(/Day /)).toBeNull();
    expect(screen.queryByTestId("sprint-progress")).toBeNull();
  });
});

describe("SprintBoard Team layout strip: points", () => {
  beforeEach(() => {
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-05T00:00:00.000Z"));
  });

  it("no points until a matching report, then 'Day X of Y · N of M pts'", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    expect(pointsText()).toBeNull();
    report({});
    expect(screen.getByTestId("sprint-progress").textContent).toBe("Day 5 of 14 · 5 of 13 pts");
  });

  it("ignores a report for another board, sprint or team, a not-ready one and one with no estimate", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    renderBoard();
    await screen.findByTestId("kanban");
    for (const other of [{ boardId: "b9" }, { intervalId: "s9" }, { teamId: null }, { teamId: "tB" }, { estimated: false }]) {
      report({ teamId: "tA", ...other });
      expect(pointsText()).toBeNull();
    }
    report({ notReady: true, teamId: "tA" });
    expect(pointsText()).toBeNull();
    report({ teamId: "tA" });
    expect(pointsText()).toBeTruthy();
  });

  it("no points on a PI, a phase or a release, nor on a PLANNED or COMPLETED sprint", async () => {
    for (const shape of [
      { intervalKind: "PROGRAM_INCREMENT" },
      { intervalKind: "PHASE" },
      { intervalKind: "RELEASE" },
      { status: "PLANNED" as const },
      { status: "COMPLETED" as const },
    ]) {
      renderBoard([{ ...ACTIVE_SPRINT, ...shape }]);
      await screen.findByTestId("kanban");
      report({});
      expect(pointsText()).toBeNull();
      cleanup();
    }
  });

  it("classic: the board is not asked for points", async () => {
    h.on = false;
    h.eff = { active: false };
    renderBoard();
    await screen.findByTestId("kanban");
    expect(h.report).toBeNull();
  });

  it("the switch going off drops the stored report", async () => {
    const r = renderBoard();
    await screen.findByTestId("kanban");
    report({});
    expect(pointsText()).toBeTruthy();
    h.on = false;
    h.eff = { active: false };
    r.rerender(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />);
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    r.rerender(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />);
    expect(pointsText()).toBeNull();
  });
});

describe("SprintBoard Team layout strip: button, popover, goal", () => {
  beforeEach(() => {
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
  });

  it("the <h2> is one button naming the shown sprint; the popover holds Manage, the pills and All items", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    expect(sprintButton().textContent).toBe("Sprint 2");
    expect(sprintButton().getAttribute("title")).toBe("Sprint 2");
    expect(screen.queryByRole("button", { name: /Manage/ })).toBeNull();
    fireEvent.click(sprintButton());
    const pop = await screen.findByRole("dialog", { name: "Sprints" });
    expect(within(pop).getByRole("button", { name: /Manage/ })).toBeTruthy();
    expect(within(pop).getByRole("button", { name: "Sprint 2" })).toBeTruthy();
    expect(within(pop).getByRole("button", { name: /All items/ })).toBeTruthy();
  });

  it("a pick closes it and focus returns to the button; All items names the button and hides 'No active sprint'", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    fireEvent.click(sprintButton());
    const pop = await screen.findByRole("dialog", { name: "Sprints" });
    fireEvent.click(within(pop).getByRole("button", { name: /All items/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull());
    expect(sprintButton().textContent).toBe("All items");
    await waitFor(() => expect(document.activeElement).toBe(sprintButton()));
    expect(screen.queryByText(/No active sprint/)).toBeNull();
    expect(screen.queryByRole("link", { name: /New sprint/ })).toBeNull();
  });

  it("Escape closes it and focus returns to the button", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    fireEvent.click(sprintButton());
    const pop = await screen.findByRole("dialog", { name: "Sprints" });
    fireEvent.keyDown(within(pop).getByRole("button", { name: "Sprint 2" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(sprintButton()));
    // keepMounted: the closed popup stays in the page (hidden), so its pills
    // are not rebuilt on the next open.
    expect(document.querySelector('[aria-label="Sprints"]')).not.toBeNull();
  });

  it("Manage closes the popover and opens its sheet; closing the sheet returns focus to the sprint button", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    fireEvent.click(sprintButton());
    const pop = await screen.findByRole("dialog", { name: "Sprints" });
    fireEvent.click(within(pop).getByRole("button", { name: /Manage/ }));
    const sheet = await screen.findByRole("dialog", { name: "Manage sprints" });
    expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull();
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Manage sprints" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(sprintButton()));
    // The popover stays closed once the sheet is gone.
    expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull();
  });

  it("the goal is an icon button that opens its text", async () => {
    renderBoard();
    await screen.findByTestId("kanban");
    expect(screen.queryByText("Ship the importer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sprint goal: Ship the importer" }));
    expect(await screen.findByText("Ship the importer")).toBeTruthy();
    // Its title is a plain line, not a second <h2> next to the sprint's.
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
  });

  it("no intervals at all: no button; today's line and New sprint stay", async () => {
    renderBoard([]);
    expect(await screen.findByText(/No active sprint/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /New sprint/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });

  it("an unnamed PI is 'PI <n>' on the button", async () => {
    renderBoard([{ ...iv({ id: "p9", name: "", number: 9, intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE" }), _count: { workItems: 0 } }]);
    await screen.findByTestId("kanban");
    expect(sprintButton().textContent).toBe("PI 9");
  });
});

// ── §14 picker wiring: SprintBoard turns per-PI on with the switch ──────────

describe("SprintBoard — picker per PI follows the switch (§14)", () => {
  const PIa = iv({ id: "pa", name: "PI A", number: 1, intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE" });
  const PIb = iv({ id: "pb", name: "PI B", number: 2, intervalKind: "PROGRAM_INCREMENT", status: "PLANNED" });
  const SA = { ...iv({ id: "sa", name: "Sprint A", number: 3, parentId: "pa", status: "ACTIVE" }), _count: { workItems: 1 } };
  const SB = { ...iv({ id: "sb", name: "Sprint B", number: 4, parentId: "pb" }), _count: { workItems: 0 } };
  const renderWithPis = () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([PIa, PIb, SA, SB]), { status: 200 })),
    );
    return render(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />, { wrapper: queryWrapper() });
  };

  /** Team layout: open the strip's popover and return it. */
  const openStrip = async () => {
    await screen.findByTestId("kanban");
    fireEvent.click(within(screen.getByRole("heading", { level: 2 })).getByRole("button"));
    return screen.findByRole("dialog", { name: "Sprints" });
  };

  it("switch on: one PI at a time, inside the popover", async () => {
    h.on = true;
    renderWithPis();
    const pop = await openStrip();
    expect(within(pop).getByRole("button", { name: "Next Program Increment" })).toBeTruthy();
    expect(within(pop).getByRole("button", { name: "Sprint A" })).toBeTruthy();
    expect(within(pop).queryByRole("button", { name: "Sprint B" })).toBeNull();
  });

  it("opens on the PI of the router's ?interval=, not the browser URL (an in-app move commits it later)", async () => {
    h.on = true;
    h.search = "interval=sb";
    // The browser URL still holds the previous page, as during an in-app move.
    window.history.replaceState(null, "", "/acme/projects/FSC/boards/old?interval=sa");
    try {
      renderWithPis();
      const pop = await openStrip();
      expect(within(pop).getByRole("button", { name: "Sprint B" })).toBeTruthy();
      expect(within(pop).queryByRole("button", { name: "Sprint A" })).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("a pick in another PI, then close and reopen: the popover shows that PI", async () => {
    h.on = true;
    renderWithPis();
    let pop = await openStrip();
    fireEvent.click(within(pop).getByRole("button", { name: "Next Program Increment" }));
    fireEvent.click(within(pop).getByRole("button", { name: "Sprint B" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull());
    pop = await openStrip();
    expect(within(pop).getByRole("button", { name: "Sprint B" })).toBeTruthy();
    expect(within(pop).queryByRole("button", { name: "Sprint A" })).toBeNull();
  });

  // The active sprint sits in a PLANNED PI; the ACTIVE PI holds no active sprint.
  const SA2 = { ...SA, status: "PLANNED" as const };
  const SB2 = { ...SB, status: "ACTIVE" as const };

  it("intervals arriving late, a clean URL, the active sprint in another PI: the popup opens on the current PI", async () => {
    h.on = true;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await held;
        return new Response(JSON.stringify([PIa, PIb, SA2, SB2]), { status: 200 });
      }),
    );
    render(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />, { wrapper: queryWrapper() });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("kanban")).toBeNull();
    await act(async () => release());
    const pop = await openStrip();
    expect(within(screen.getByRole("heading", { level: 2 })).getByRole("button").textContent).toBe("Sprint B");
    expect(within(pop).getByRole("button", { name: "Sprint A" })).toBeTruthy();
    expect(within(pop).queryByRole("button", { name: "Sprint B" })).toBeNull();
  });

  it("Team layout turned on while mounted, the shown sprint in another PI: the popup opens on the shown sprint's PI", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([PIa, PIb, SA2, SB2]), { status: 200 })));
    const r = render(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />, { wrapper: queryWrapper() });
    await screen.findByRole("group", { name: "PI B" });
    h.on = true;
    h.eff = { active: true, teamId: null, locked: false };
    r.rerender(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />);
    const pop = await openStrip();
    expect(within(pop).getByRole("button", { name: "Sprint B" })).toBeTruthy();
    expect(within(pop).queryByRole("button", { name: "Sprint A" })).toBeNull();
  });

  it("CONTROL: switch off: today's list, every PI at once", async () => {
    renderWithPis();
    expect(await screen.findByRole("group", { name: "PI A" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "PI B" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^(Expand|Collapse) PI B$/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next Program Increment" })).toBeNull();
  });
});

// ── §14 picker per PI ───────────────────────────────────────────────────────

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const PI1 = iv({ id: "pi1", name: "PI 1", number: 1, intervalKind: "PROGRAM_INCREMENT", status: "COMPLETED", startDate: "2026-01-01T00:00:00.000Z", endDate: "2026-03-31T00:00:00.000Z" });
const PI2 = iv({ id: "pi2", name: "PI 2", number: 2, intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE", startDate: "2026-04-01T00:00:00.000Z", endDate: "2026-07-31T00:00:00.000Z" });
const PI3 = iv({ id: "pi3", name: "PI 3", number: 3, intervalKind: "PROGRAM_INCREMENT", status: "PLANNED", startDate: "2026-08-01T00:00:00.000Z", endDate: "2026-10-31T00:00:00.000Z" });
const S1 = iv({ id: "s1", name: "Sprint 1", number: 4, parentId: "pi1" });
const S2 = iv({ id: "s2", name: "Sprint 2", number: 5, parentId: "pi2" });
const S3 = iv({ id: "s3", name: "Sprint 3", number: 6, parentId: "pi2" });
const S4 = iv({ id: "s4", name: "Sprint 4", number: 7, parentId: "pi3", status: "ACTIVE" });
const S5 = iv({ id: "s5", name: "Loose sprint", number: 8 });
const ALL = [PI1, PI2, PI3, S1, S2, S3, S4, S5];

/** Team layout's picker: the strip, with its popover opened. The popup is in a
 *  portal, so the helpers look inside it, never in the render container; the
 *  trigger has the same name as the selected pill and is asserted on its own. */
function renderPicker(p: Partial<Parameters<typeof SprintPicker>[0]> = {}) {
  const onSelect = vi.fn();
  const props = {
    intervals: ALL,
    shownId: "s4" as string | null,
    onSelect,
    onManage: () => {},
    now: NOW,
    perPi: true,
    strip: true,
    urlIntervalId: null as string | null,
    ...p,
  };
  const r = render(<SprintPicker {...props} />);
  if (props.strip) openPopup();
  return { ...r, onSelect, props };
}
const popup = () => screen.getByRole("dialog", { name: "Sprints" });
function openPopup() {
  if (screen.queryByRole("dialog", { name: "Sprints" })) return;
  fireEvent.click(within(screen.getByRole("heading", { level: 2 })).getByRole("button"));
}
const listed = () =>
  ["Sprint 1", "Sprint 2", "Sprint 3", "Sprint 4", "Loose sprint"].filter((n) => within(popup()).queryByRole("button", { name: n }));
const next = () => within(popup()).getByRole("button", { name: "Next Program Increment" });
const prev = () => within(popup()).getByRole("button", { name: "Previous Program Increment" });

describe("SprintPicker perPi (§14)", () => {
  it("clean URL: opens on the current PI even when the auto-picked sprint is in another PI", () => {
    renderPicker();
    expect(listed()).toEqual(["Sprint 2", "Sprint 3"]);
  });

  it("opens on the PI of ?interval= (a sprint, or the PI itself)", () => {
    renderPicker({ urlIntervalId: "s1" });
    expect(listed()).toEqual(["Sprint 1"]);
    cleanup();
    renderPicker({ urlIntervalId: "pi3" });
    expect(listed()).toEqual(["Sprint 4"]);
  });

  it("an ACTIVE PI wins over the PI whose dates hold today", () => {
    // Today falls inside PI 3's dates, but PI 2 is still ACTIVE.
    renderPicker({ now: Date.parse("2026-09-01T00:00:00.000Z"), shownId: null });
    expect(listed()).toEqual(["Sprint 2", "Sprint 3"]);
  });

  it("no active or current PI: opens on the latest PI", () => {
    const later = Date.parse("2027-06-01T00:00:00.000Z");
    const noActive = ALL.map((i) => (i.id === "pi2" ? { ...i, status: "COMPLETED" as const } : i));
    renderPicker({ intervals: noActive, now: later, shownId: null });
    expect(listed()).toEqual(["Sprint 4"]);
  });

  it("arrows change only the listed group, are disabled at the ends, and end on No PI", () => {
    const { onSelect } = renderPicker({ urlIntervalId: "s1" });
    expect((prev() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(next());
    expect(listed()).toEqual(["Sprint 2", "Sprint 3"]);
    fireEvent.click(next());
    fireEvent.click(next());
    expect(listed()).toEqual(["Loose sprint"]);
    expect(within(popup()).getByText("No PI")).toBeTruthy();
    expect((next() as HTMLButtonElement).disabled).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Manage stays first; All items stays; no expand chevrons", () => {
    renderPicker();
    const buttons = within(popup()).getAllByRole("button");
    expect(buttons[0].textContent).toContain("Manage");
    expect(within(popup()).getByRole("button", { name: /All items/ })).toBeTruthy();
    expect(within(popup()).queryByRole("button", { name: /^(Expand|Collapse) / })).toBeNull();
  });

  it("the trigger names the shown sprint", () => {
    renderPicker();
    expect(within(screen.getByRole("heading", { level: 2 })).getByRole("button").textContent).toBe("Sprint 4");
  });

  it("follows a pick in another PI; All items keeps the group", () => {
    const r = renderPicker();
    r.rerender(<SprintPicker {...r.props} shownId="s1" />);
    expect(listed()).toEqual(["Sprint 1"]);
    r.rerender(<SprintPicker {...r.props} shownId={null} />);
    expect(listed()).toEqual(["Sprint 1"]);
  });

  it("turned on while mounted: opens on the PI of the shown sprint", () => {
    const r = renderPicker({ perPi: false, strip: false, shownId: "s1" });
    expect(screen.queryByRole("button", { name: "Next Program Increment" })).toBeNull();
    r.rerender(<SprintPicker {...r.props} perPi strip />);
    openPopup();
    expect(listed()).toEqual(["Sprint 1"]);
  });

  it("no PIs: today's flat list", () => {
    renderPicker({ intervals: [S5, iv({ id: "s6", name: "Sprint 6", number: 9 })], shownId: null });
    expect(within(popup()).queryByRole("button", { name: "Next Program Increment" })).toBeNull();
    expect(within(popup()).getByRole("button", { name: "Loose sprint" })).toBeTruthy();
  });

  it("a past PI keeps its warning with the popover closed", () => {
    renderPicker({ shownId: "s1", urlIntervalId: "s1" });
    fireEvent.keyDown(popup(), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Sprints" })).toBeNull();
    expect(screen.getByText(/a past\s+Program Increment/)).toBeTruthy();
  });
});
