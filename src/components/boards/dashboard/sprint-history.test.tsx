// @vitest-environment jsdom
//
// USMCPO-58 1c: the scope tag on the two Across time views that read only
// sprint reports ("Whole project"). Without `scope` they must render exactly
// as before 1c; the snapshots were written against the 1c base.
import { describe, it, expect, vi, afterAll } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { SprintTrendView, PiRollupView } from "./sprint-history";
import type { TrendIntervalLike } from "@/lib/intervals/sprint-trend";

const tz = vi.hoisted(() => {
  const was = process.env.TZ;
  process.env.TZ = "UTC";
  return was;
});
afterAll(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

const iv = (over: Record<string, unknown>) =>
  ({
    status: "COMPLETED",
    intervalKind: "SPRINT",
    parentId: null,
    report: null,
    ...over,
  }) as unknown as TrendIntervalLike;

const INTERVALS = [
  iv({ id: "pi", number: 0, name: "PI One", intervalKind: "PROGRAM_INCREMENT", status: "ACTIVE", startDate: "2026-02-01T00:00:00Z", endDate: "2026-04-30T00:00:00Z" }),
  iv({ id: "v", number: 1, name: "Sprint V", parentId: "pi", startDate: "2026-02-23T00:00:00Z", endDate: "2026-03-06T00:00:00Z", report: { velocity: 8, completedItems: 2, totalItems: 3 } }),
  iv({ id: "s", number: 2, name: "Sprint S", status: "ACTIVE", parentId: "pi", startDate: "2026-03-09T00:00:00Z", endDate: "2026-03-20T00:00:00Z" }),
];

const cases: Array<[string, (scope?: string) => React.ReactElement]> = [
  ["sprint trend", (scope) => <SprintTrendView intervals={INTERVALS} scope={scope} />],
  ["sprint trend, empty", (scope) => <SprintTrendView intervals={[]} scope={scope} />],
  ["PI rollup", (scope) => <PiRollupView intervals={INTERVALS} scope={scope} />],
  ["PI rollup, empty", (scope) => <PiRollupView intervals={INTERVALS.slice(1)} scope={scope} />],
];

describe("sprint history views", () => {
  for (const [name, el] of cases) {
    it(`${name}: no scope renders as before`, () => {
      const { container } = render(el());
      expect(screen.queryByTestId("scope-tag")).toBeNull();
      expect(container.innerHTML).toMatchSnapshot();
    });

    it(`${name}: with scope, one tag and heading names unchanged`, () => {
      render(el("Whole project"));
      const tags = screen.getAllByTestId("scope-tag");
      expect(tags).toHaveLength(1);
      expect(tags[0]).toHaveTextContent("Whole project");
      if (name === "PI rollup") expect(screen.getByRole("heading", { name: "PI One" }).textContent).toBe("PI One");
      if (name === "sprint trend") {
        expect(screen.getByRole("heading", { name: "Velocity by sprint" }).textContent).toBe("Velocity by sprint");
      }
    });
  }
});

// USMCPO-76: each PI is its own section with its own figures, so each gets
// its own tag, in the row of its own heading.
describe("PI rollup with two PIs", () => {
  it("one tag per PI, each beside its PI's heading", () => {
    const two = [
      ...INTERVALS,
      iv({ id: "pi2", number: 3, name: "PI Two", intervalKind: "PROGRAM_INCREMENT", status: "PLANNED", startDate: "2026-05-01T00:00:00Z", endDate: "2026-07-31T00:00:00Z" }),
      iv({ id: "w", number: 4, name: "Sprint W", status: "PLANNED", parentId: "pi2", startDate: "2026-05-04T00:00:00Z", endDate: "2026-05-15T00:00:00Z" }),
    ];
    render(<PiRollupView intervals={two} scope="Whole project" />);
    expect(screen.getAllByTestId("scope-tag")).toHaveLength(2);
    for (const name of ["PI One", "PI Two"]) {
      const row = screen.getByRole("heading", { name }).parentElement!;
      expect(within(row).getByTestId("scope-tag"), name).toHaveTextContent("Whole project");
    }
  });
});
