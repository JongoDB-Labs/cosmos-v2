// @vitest-environment jsdom
//
// USMCPO-58 1b-ii — the Sprint board with Team layout on.
//   §13: with a team picked, "N items" is the team's count reported by the
//        Kanban for THIS board, sprint and team; otherwise no count. Never the
//        whole-sprint count while a team is picked.
//   §14: the sprint picker lists one Program Increment at a time, with ‹ › and
//        a "No PI" group. It opens on the PI of `?interval=`, else the current
//        PI, else the latest; the auto-picked sprint does not choose it.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { EffectiveTeam } from "@/lib/projects/team-layout";
import type { Interval } from "@/types/models";
import type { TeamCountReport } from "@/components/boards/kanban/kanban-board";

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
  report: null as null | ((c: TeamCountReport) => void),
  search: "",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("@/components/boards/kanban/kanban-board", () => ({
  KanbanBoard: (props: { onTeamCount?: (c: TeamCountReport) => void }) => {
    h.report = props.onTeamCount ?? null;
    return <div data-testid="kanban" />;
  },
}));
vi.mock("@/components/intervals/intervals-workspace", () => ({ IntervalsWorkspace: () => null }));
vi.mock("@/components/projects/team-layout-context", () => ({
  useTeamLayout: () => ({ teamLayout: h.on, standup: false, setStandup: vi.fn(), writeTabPrefs: vi.fn() }),
  useEffectiveTeam: () => h.eff,
}));

import { SprintBoard, SprintPicker } from "./sprint-board";

/** SprintBoard reads its sprint list through React Query. */
function withQuery(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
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

// ── §13 count ───────────────────────────────────────────────────────────────

const ACTIVE_SPRINT = { ...iv({ id: "s2", name: "Sprint 2", number: 2, status: "ACTIVE" }), _count: { workItems: 9 } };

function renderBoard() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify([ACTIVE_SPRINT]), { status: 200 })),
  );
  return render(withQuery(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />));
}
const report = (c: Partial<TeamCountReport>) =>
  act(() => h.report?.({ boardId: "b1", intervalId: "s2", teamId: "tA", count: 3, ...c }));

beforeEach(() => {
  h.on = false;
  h.eff = { active: false };
  h.report = null;
  h.search = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SprintBoard — team count (§13)", () => {
  it("CONTROL: inactive shows the sprint's own count", async () => {
    renderBoard();
    expect(await screen.findByText("9 items")).toBeTruthy();
  });

  it("All teams shows the sprint's own count and ignores reports", async () => {
    h.eff = { active: true, teamId: null, locked: false };
    renderBoard();
    expect(await screen.findByText("9 items")).toBeTruthy();
  });

  it("with a team: no count until a matching report, then the team's count", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    renderBoard();
    await screen.findByTestId("kanban");
    expect(screen.queryByText(/\d+ items?$/)).toBeNull();
    report({});
    expect(screen.getByText("3 items")).toBeTruthy();
    report({ count: null });
    expect(screen.queryByText(/\d+ items?$/)).toBeNull();
  });

  it("ignores a report for another board, sprint or team (never the whole-sprint count)", async () => {
    h.eff = { active: true, teamId: "tA", locked: false };
    renderBoard();
    await screen.findByTestId("kanban");
    for (const other of [{ boardId: "b9" }, { intervalId: "s9" }, { teamId: "tB" }]) {
      report(other);
      expect(screen.queryByText(/\d+ items?$/)).toBeNull();
    }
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
    return render(withQuery(<SprintBoard orgId="o1" projectId="p1" projectKey="FSC" boardId="b1" />));
  };

  it("switch on: one PI at a time", async () => {
    h.on = true;
    renderWithPis();
    expect(await screen.findByRole("button", { name: "Next Program Increment" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sprint A" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sprint B" })).toBeNull();
  });

  it("opens on the PI of the router's ?interval=, not the browser URL (an in-app move commits it later)", async () => {
    h.on = true;
    h.search = "interval=sb";
    // The browser URL still holds the previous page, as during an in-app move.
    window.history.replaceState(null, "", "/acme/projects/FSC/boards/old?interval=sa");
    try {
      renderWithPis();
      expect(await screen.findByRole("button", { name: "Sprint B" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sprint A" })).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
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

function renderPicker(p: Partial<Parameters<typeof SprintPicker>[0]> = {}) {
  const onSelect = vi.fn();
  const props = {
    intervals: ALL,
    shownId: "s4" as string | null,
    onSelect,
    onManage: () => {},
    now: NOW,
    perPi: true,
    urlIntervalId: null as string | null,
    ...p,
  };
  const r = render(<SprintPicker {...props} />);
  return { ...r, onSelect, props };
}
const listed = () =>
  ["Sprint 1", "Sprint 2", "Sprint 3", "Sprint 4", "Loose sprint"].filter((n) => screen.queryByRole("button", { name: n }));
const next = () => screen.getByRole("button", { name: "Next Program Increment" });
const prev = () => screen.getByRole("button", { name: "Previous Program Increment" });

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
    expect(screen.getByText("No PI")).toBeTruthy();
    expect((next() as HTMLButtonElement).disabled).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Manage stays first; All items stays; no expand chevrons", () => {
    const { container } = renderPicker();
    const buttons = within(container).getAllByRole("button");
    expect(buttons[0].textContent).toContain("Manage");
    expect(screen.getByRole("button", { name: /All items/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(Expand|Collapse) / })).toBeNull();
  });

  it("follows a pick in another PI; All items keeps the group", () => {
    const r = renderPicker();
    r.rerender(<SprintPicker {...r.props} shownId="s1" />);
    expect(listed()).toEqual(["Sprint 1"]);
    r.rerender(<SprintPicker {...r.props} shownId={null} />);
    expect(listed()).toEqual(["Sprint 1"]);
  });

  it("turned on while mounted: opens on the PI of the shown sprint", () => {
    const r = renderPicker({ perPi: false, shownId: "s1" });
    expect(screen.queryByRole("button", { name: "Next Program Increment" })).toBeNull();
    r.rerender(<SprintPicker {...r.props} perPi />);
    expect(listed()).toEqual(["Sprint 1"]);
  });

  it("no PIs: today's flat list", () => {
    renderPicker({ intervals: [S5, iv({ id: "s6", name: "Sprint 6", number: 9 })], shownId: null });
    expect(screen.queryByRole("button", { name: "Next Program Increment" })).toBeNull();
    expect(screen.getByRole("button", { name: "Loose sprint" })).toBeTruthy();
  });
});
