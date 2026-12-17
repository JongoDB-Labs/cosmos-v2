// @vitest-environment jsdom
//
// USMCPO-58 1c: the By team panels share one value-axis maximum and turn
// animation off. Both props are optional, and an existing caller (no prop)
// must pass recharts nothing new.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

const rec = vi.hoisted(() => ({ props: [] as Array<{ name: string; props: Record<string, unknown> }> }));

vi.mock("@/components/charts/lazy-recharts", () => {
  const part = (name: string) => {
    const Part = ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) => {
      rec.props.push({ name, props });
      return <div data-part={name}>{children}</div>;
    };
    Part.displayName = name;
    return Part;
  };
  return Object.fromEntries(
    ["ResponsiveContainer", "LineChart", "BarChart", "Line", "Bar", "XAxis", "YAxis", "Tooltip", "ReferenceLine"].map(
      (n) => [n, part(n)],
    ),
  );
});

import { BurndownChart } from "./burndown-chart";
import { WorkloadChart } from "./workload-chart";

const of = (name: string) => rec.props.filter((p) => p.name === name).map((p) => p.props);
const BURN = [{ date: "Mar 9", ideal: 3, actual: 3 }];
const LOAD = [{ name: "Uma", items: 2 }];

beforeEach(() => {
  rec.props = [];
});

describe("BurndownChart", () => {
  it("passes no domain and no animation prop without max/animate", () => {
    render(<BurndownChart data={BURN} />);
    expect(of("YAxis")).toHaveLength(1);
    expect(of("YAxis")[0]).not.toHaveProperty("domain");
    expect(of("Line")).toHaveLength(2);
    of("Line").forEach((p) => expect(p).not.toHaveProperty("isAnimationActive"));
  });

  it("puts max on the value axis and turns both lines' animation off", () => {
    render(<BurndownChart data={BURN} max={7} animate={false} />);
    expect(of("YAxis")[0].domain).toEqual([0, 7]);
    expect(of("XAxis")[0]).not.toHaveProperty("domain");
    of("Line").forEach((p) => expect(p.isAnimationActive).toBe(false));
  });
});

describe("WorkloadChart", () => {
  it("passes no domain and no animation prop without max/animate", () => {
    render(<WorkloadChart data={LOAD} />);
    expect(of("XAxis")).toHaveLength(1);
    expect(of("XAxis")[0]).not.toHaveProperty("domain");
    expect(of("Bar")[0]).not.toHaveProperty("isAnimationActive");
  });

  it("puts max on the value axis (X, the chart is vertical) and turns animation off", () => {
    render(<WorkloadChart data={LOAD} max={5} animate={false} />);
    expect(of("XAxis")[0].domain).toEqual([0, 5]);
    expect(of("YAxis")[0]).not.toHaveProperty("domain");
    expect(of("Bar")[0].isAnimationActive).toBe(false);
  });
});
