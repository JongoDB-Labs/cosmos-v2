// @vitest-environment jsdom
//
// What these panels must never do is state a number without stating what it is
// a number OF. The maths is tested in lib/dashboard/delivery-metrics.test.ts;
// what is tested here is that the disclosure reaches the screen — because a
// median cycle time over 3 of 96 finished items renders identically to one over
// all 96, and the coverage line is the only thing distinguishing them.
import { describe, it, expect, vi, afterAll, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import {
  CarryoverPanel,
  CycleTimePanel,
  ImpedimentsPanel,
  PiObjectivesPanel,
  ScopeChangePanel,
  ThroughputPanel,
  WorkTypeMixPanel,
} from "./delivery-panels";
import type { DeliveryItemLike } from "@/lib/dashboard/delivery-metrics";
import type { WorkItemLinkLike } from "@/lib/dashboard/impediments";
import type { Interval } from "@/types/models";

// The snapshots below hold no dates, but pin the zone anyway so nothing in
// this file can depend on the machine.
const tz = vi.hoisted(() => {
  const was = process.env.TZ;
  process.env.TZ = "UTC";
  return was;
});
afterAll(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

function item(over: Partial<DeliveryItemLike> = {}): DeliveryItemLike {
  return {
    id: Math.random().toString(36).slice(2),
    intervalId: "s1",
    storyPoints: null,
    actualStart: null,
    completedAt: null,
    done: false,
    typeKey: "story",
    typeName: "Story",
    typeColor: "#3b82f6",
    workCategory: "BUSINESS",
    ...over,
  };
}

function tookDays(days: number, over: Partial<DeliveryItemLike> = {}): DeliveryItemLike {
  const end = new Date("2026-03-10T12:00:00Z");
  return item({
    done: true,
    actualStart: new Date(end.getTime() - days * 86_400_000),
    completedAt: end,
    ...over,
  });
}

const interval = (over: Partial<Interval>): Interval =>
  ({
    id: "s1",
    number: 1,
    name: "Sprint 1",
    status: "COMPLETED",
    intervalKind: "SPRINT",
    parentId: null,
    startDate: "2026-01-01T00:00:00Z",
    endDate: "2026-01-14T00:00:00Z",
    report: null,
    ...over,
  }) as Interval;

describe("cycle time discloses its coverage", () => {
  it("says how much of the finished work the median actually describes", () => {
    render(
      <CycleTimePanel
        items={[
          tookDays(2),
          tookDays(4),
          tookDays(6),
          ...Array.from({ length: 7 }, () => item({ done: true })),
        ]}
      />,
    );

    expect(screen.getByTestId("cycle-median")).toHaveTextContent("4.0d");
    // The load-bearing assertion: without this line the 4.0d reads as the
    // team's cycle time rather than three items' worth of it.
    expect(screen.getByText(/Measured over 3 of 10 finished items \(30%\)/)).toBeInTheDocument();
  });

  it("shows no number at all when nothing can be timed, and says why", () => {
    // "0d" here would be a lie about a team that ships. The panel must refuse
    // to produce a figure and explain what is missing instead.
    render(<CycleTimePanel items={Array.from({ length: 4 }, () => item({ done: true }))} />);

    expect(screen.queryByTestId("cycle-median")).not.toBeInTheDocument();
    expect(screen.getByText(/4 finished items, none carrying both a start/)).toBeInTheDocument();
  });

  it("distinguishes 'nothing finished' from 'nothing measurable'", () => {
    // Different problems with different fixes; one message for both teaches
    // neither team anything.
    render(<CycleTimePanel items={[item({ done: false })]} />);
    expect(screen.getByText(/Nothing here has finished yet/)).toBeInTheDocument();
  });

  it("surfaces items excluded for finishing before they started", () => {
    const broken = item({
      done: true,
      actualStart: new Date("2026-03-10T12:00:00Z"),
      completedAt: new Date("2026-03-01T12:00:00Z"),
    });
    render(<CycleTimePanel items={[tookDays(3), broken]} />);
    expect(screen.getByText(/1 excluded for finishing before they started/)).toBeInTheDocument();
  });

  it("reports sub-day work in hours rather than rounding it to zero days", () => {
    render(<CycleTimePanel items={[tookDays(0.25)]} />);
    expect(screen.getByTestId("cycle-median")).toHaveTextContent("6h");
    expect(screen.getByTestId("cycle-median")).not.toHaveTextContent("0d");
  });
});

describe("throughput does not present a partial sprint as a result", () => {
  const intervals = [
    interval({ id: "s1", number: 1, name: "Sprint 1", status: "COMPLETED" }),
    interval({ id: "s2", number: 2, name: "Sprint 2", status: "COMPLETED" }),
    interval({ id: "s3", number: 3, name: "Sprint 3", status: "ACTIVE" }),
  ];

  it("averages only the closed sprints and says how many", () => {
    render(
      <ThroughputPanel
        intervals={intervals}
        items={[
          ...Array.from({ length: 8 }, () => item({ intervalId: "s1", done: true })),
          ...Array.from({ length: 8 }, () => item({ intervalId: "s2", done: true })),
          item({ intervalId: "s3", done: true }),
        ]}
      />,
    );

    // 17 items across 3 sprints would average 5.7 if the running one counted.
    expect(screen.getByText(/Average 8\.0 items across 2 closed sprints/)).toBeInTheDocument();
  });

  it("does not print a spread from one closed sprint", () => {
    // The exact string production showed: "Average 34.0 items across 1 closed
    // sprint (±0% variation)". Arithmetically right, and it reads as a team that
    // never varies. Only one closed sprint here.
    render(
      <ThroughputPanel
        intervals={[intervals[0], intervals[2]]}
        items={[
          ...Array.from({ length: 34 }, () => item({ intervalId: "s1", done: true })),
          item({ intervalId: "s3", done: true }),
        ]}
      />,
    );

    expect(screen.queryByText(/±\s*0\s*%/)).not.toBeInTheDocument();
    expect(screen.getByText(/too few to show variation yet, which needs 3/)).toBeInTheDocument();
    // The mean is still a fact about that sprint and must survive.
    expect(screen.getByText(/Average 34\.0 items across 1 closed sprint/)).toBeInTheDocument();
  });

  it("omits the average rather than computing one from a single partial sprint", () => {
    render(
      <ThroughputPanel
        intervals={[intervals[2]]}
        items={[item({ intervalId: "s3", done: true })]}
      />,
    );
    expect(screen.getByText(/No sprint has closed yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Average/)).not.toBeInTheDocument();
  });

  it("excludes the Program Increment from the sprint comparison", () => {
    // A PI holds no work items of its own, so charting it draws a zero bar
    // beside real sprints and reads as an increment that delivered nothing.
    render(
      <ThroughputPanel
        intervals={[
          interval({ id: "pi1", number: 100, name: "PI-002", status: "ACTIVE", intervalKind: "PROGRAM_INCREMENT" }),
          intervals[0],
        ]}
        items={[item({ intervalId: "s1", done: true })]}
      />,
    );
    expect(screen.getByText(/Average 1\.0 items across 1 closed sprint/)).toBeInTheDocument();
  });

  it("says so when the project has no sprints, instead of drawing an empty axis", () => {
    render(<ThroughputPanel intervals={[]} items={[]} />);
    expect(screen.getByText(/no sprints yet/)).toBeInTheDocument();
  });
});

describe("work type mix reports both cuts and its estimate coverage", () => {
  it("shows the business/enabler split as a ratio", () => {
    render(
      <WorkTypeMixPanel
        items={[
          item({ workCategory: "BUSINESS" }),
          item({ workCategory: "BUSINESS" }),
          item({ workCategory: "BUSINESS" }),
          item({ typeKey: "spike", typeName: "Spike", workCategory: "ENABLER" }),
        ]}
      />,
    );
    expect(screen.getByText(/3 business · 1 enabler \(75% \/ 25%\)/)).toBeInTheDocument();
  });

  it("lists each type with its finished count", () => {
    render(
      <WorkTypeMixPanel
        items={[
          item({ typeKey: "bug", typeName: "Bug", done: true }),
          item({ typeKey: "bug", typeName: "Bug" }),
        ]}
      />,
    );
    expect(screen.getByTestId("work-type-bug")).toHaveTextContent("2 · 100% (1 done)");
  });

  it("does not fade the finished count (USMCPO-117 B)", () => {
    // It sits in grey text already; opacity-70 on top took it under 4.5:1.
    render(
      <WorkTypeMixPanel
        items={[
          item({ typeKey: "bug", typeName: "Bug", done: true }),
          item({ typeKey: "bug", typeName: "Bug" }),
        ]}
      />,
    );
    const done = screen.getByText("(1 done)");
    expect(done.tagName).toBe("SPAN");
    // The span and the grey line it sits in: no opacity, no faded text colour.
    for (const el of [done, done.parentElement!]) {
      expect(el.className.split(/\s+/).filter((c) => /(^|:)opacity-|\/\d+$/.test(c))).toEqual([]);
    }
    expect(done.parentElement!.className).toContain("text-[var(--text-muted)]");
  });

  it("qualifies the points figure when most items are unestimated", () => {
    render(
      <WorkTypeMixPanel
        items={[item({ storyPoints: 5 }), item(), item(), item()]}
      />,
    );
    expect(
      screen.getByText(/1 of 4 items are estimated, so counts are the reliable measure/),
    ).toBeInTheDocument();
  });
});

// USMCPO-58 1c: the scope tag. Without `scope` these panels must render
// exactly as before 1c; the snapshots were written against the 1c base.
describe("scope tag on the team-blind panels", () => {
  const sprints = [
    interval({ id: "c", number: 1, name: "Sprint C", status: "COMPLETED", startDate: "2026-02-02T00:00:00Z", endDate: "2026-02-13T00:00:00Z" }),
    interval({ id: "v", number: 2, name: "Sprint V", status: "COMPLETED", parentId: "pi", startDate: "2026-02-23T00:00:00Z", endDate: "2026-03-06T00:00:00Z" }),
    interval({ id: "s", number: 3, name: "Sprint S", status: "ACTIVE", parentId: "pi", startDate: "2026-03-09T00:00:00Z", endDate: "2026-03-20T00:00:00Z" }),
  ];
  const pis = [
    interval({ id: "pi", number: 0, name: "PI One", intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE", startDate: "2026-02-01T00:00:00Z", endDate: "2026-04-30T00:00:00Z" }),
    ...sprints,
  ];
  const items = [
    item({ id: "a", intervalId: "c", done: true }),
    item({ id: "b", intervalId: "s" }),
    item({ id: "d", intervalId: "s", done: true }),
  ];
  const changes = [
    { workItemId: "x", from: "v", to: "s", at: "2026-03-09T10:00:00Z" },
    { workItemId: "b", from: null, to: "s", at: "2026-03-10T10:00:00Z" },
  ];
  const objectives = [{ id: "o", title: "Ship it", status: "IN_PROGRESS", progress: 40, intervalId: "pi", committed: true }];

  const cases: Array<[string, (scope?: string) => React.ReactElement]> = [
    ["scope change", (scope) => <ScopeChangePanel items={items} intervals={sprints} changes={changes} scope={scope} />],
    ["scope change, loading", (scope) => <ScopeChangePanel items={[]} intervals={sprints} changes={[]} loading scope={scope} />],
    ["scope change, no sprints", (scope) => <ScopeChangePanel items={[]} intervals={[]} changes={[]} scope={scope} />],
    ["carry-over", (scope) => <CarryoverPanel items={items} intervals={sprints} changes={changes} scope={scope} />],
    ["carry-over, loading", (scope) => <CarryoverPanel items={[]} intervals={sprints} changes={[]} loading scope={scope} />],
    ["PI objectives", (scope) => <PiObjectivesPanel intervals={pis} objectives={objectives} scope={scope} />],
    ["PI objectives, loading", (scope) => <PiObjectivesPanel intervals={pis} objectives={[]} loading scope={scope} />],
    ["PI objectives, no PI", (scope) => <PiObjectivesPanel intervals={sprints} objectives={[]} scope={scope} />],
  ];

  const headings: Record<string, string> = {
    "scope change": "Commitment and scope change",
    "carry-over": "Carryover and predictability",
    "PI objectives": "PI One objectives",
  };

  for (const [name, el] of cases) {
    it(`${name}: no scope renders as before`, () => {
      const { container } = render(el());
      expect(screen.queryByTestId("scope-tag")).toBeNull();
      expect(container.innerHTML).toMatchSnapshot();
    });

    it(`${name}: with scope, one tag and the heading name unchanged`, () => {
      render(el("All teams"));
      const tags = screen.getAllByTestId("scope-tag");
      expect(tags).toHaveLength(1);
      expect(tags[0]).toHaveTextContent("All teams");
      const heading = headings[name.split(",")[0]];
      if (heading && !name.includes(",")) {
        expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: heading }).textContent).toBe(heading);
      }
    });
  }
});

// USMCPO-87: a block's age is whole days counted from the time of day it was
// recorded, so on a page left open it must move on its own, not at the next
// re-render.
describe("Blocked Work ages while the page sits open", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const block = (victim: string, createdAt: string): WorkItemLinkLike => ({
    id: `l-${victim}`,
    type: "BLOCKS",
    sourceItemId: "blocker",
    targetItemId: victim,
    sourceTicketNumber: 1,
    sourceTitle: "Blocker",
    targetTicketNumber: victim === "vA" ? 2 : 3,
    targetTitle: `Victim ${victim}`,
    createdAt,
  });
  const links = [block("vA", "2026-03-10T09:00:00.000Z"), block("vB", "2026-03-10T09:01:00.000Z")];
  const items = [item({ id: "blocker" }), item({ id: "vA" }), item({ id: "vB" })];
  const age = (victim: string) => screen.getByTestId(`blocked-${victim}`).textContent;
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  it("re-reads the clock once a minute with no re-render from outside, and stops on unmount", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-03-12T08:59:30.000Z"));
    const { unmount } = render(<ImpedimentsPanel items={items} links={links} />);
    expect([age("vA"), age("vB")]).toEqual([expect.stringContaining("1 day"), expect.stringContaining("1 day")]);
    // Not before the minute is up (A is two days old from 09:00:00).
    advance(59_999);
    expect(age("vA")).toContain("1 day");
    advance(1);
    expect(age("vA")).toContain("2 days");
    expect(age("vB")).toContain("1 day");
    advance(60_000);
    expect([age("vA"), age("vB")]).toEqual([expect.stringContaining("2 days"), expect.stringContaining("2 days")]);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a blocked item's age reads in the amber text ink (USMCPO-110)", () => {
    render(<ImpedimentsPanel items={items} links={links} />);
    const span = [...screen.getByTestId("blocked-vA").querySelectorAll("span")].find((e) => /day/.test(e.textContent ?? "")) as HTMLElement;
    expect(span.className.split(/\s+/)).toContain("text-[var(--status-blocked-text)]");
  });

  it("with `now` given: no timer and a fixed age", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-03-12T08:59:30.000Z"));
    render(<ImpedimentsPanel items={items} links={links} now={new Date("2026-03-12T08:59:30.000Z")} />);
    expect(vi.getTimerCount()).toBe(0);
    advance(120_000);
    expect(age("vA")).toContain("1 day");
  });
});
