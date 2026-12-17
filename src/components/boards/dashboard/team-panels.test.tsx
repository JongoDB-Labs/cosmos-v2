// USMCPO-58 1c — the By team panel's memo comparator. Every check in
// `samePanelProps` has a case here that changes only that input and must
// re-render; deleting the check makes that case fail.
import { describe, it, expect } from "vitest";
import type { Interval } from "@/types/models";
import { samePanelProps } from "./team-panels";

type Props = Parameters<typeof samePanelProps>[0];

const onDrill: Props["onDrill"] = () => {};
const categories = new Map([["done", "DONE"]]);

const sprint = (over: Partial<Interval> = {}) =>
  ({
    id: "s1",
    startDate: "2026-03-01T00:00:00.000Z",
    endDate: "2026-03-14T00:00:00.000Z",
    status: "ACTIVE",
    ...over,
  }) as Interval;

/** Fresh objects every call, so `true` means equal by value, not by identity. */
function props(): Props {
  return {
    panel: {
      key: "team:tA",
      name: "Alpha",
      items: [],
      metrics: { total: 6, completed: 2, inProgress: 1, overdue: 1 } as Props["panel"]["metrics"],
      rows: {} as Props["panel"]["rows"],
      sprintItems: [],
      sprintSig: "i1:DONE:2026-03-05",
      workload: [
        { name: "Ann", items: 3 },
        { name: "Ugo", items: 1 },
      ],
    },
    max: { workload: 3, burndown: 4 },
    onDrill,
    active: sprint(),
    categories,
    now: new Date("2026-03-10T09:00:00.000Z"),
  };
}

type Change = (p: Props) => void;
const changes: Array<[string, Change]> = [
  ["panel.key", (p) => (p.panel.key = "team:tB")],
  ["panel.name", (p) => (p.panel.name = "Alpha 2")],
  ["metrics.total", (p) => (p.panel.metrics.total = 7)],
  ["metrics.completed", (p) => (p.panel.metrics.completed = 3)],
  ["metrics.inProgress", (p) => (p.panel.metrics.inProgress = 2)],
  ["metrics.overdue", (p) => (p.panel.metrics.overdue = 0)],
  ["max.workload", (p) => (p.max.workload = 5)],
  ["max.burndown", (p) => (p.max.burndown = 9)],
  ["sprintSig", (p) => (p.panel.sprintSig = "i1:DONE:2026-03-06")],
  ["active: a sprint vs none", (p) => (p.active = null)],
  ["active.id", (p) => (p.active = sprint({ id: "s2" }))],
  ["active.startDate", (p) => (p.active = sprint({ startDate: "2026-03-02T00:00:00.000Z" }))],
  ["active.endDate", (p) => (p.active = sprint({ endDate: "2026-03-15T00:00:00.000Z" }))],
  ["active.status", (p) => (p.active = sprint({ status: "COMPLETED" } as Partial<Interval>))],
  ["categories (a new map)", (p) => (p.categories = new Map(categories))],
  ["now: the next day", (p) => (p.now = new Date("2026-03-11T09:00:00.000Z"))],
  ["onDrill", (p) => (p.onDrill = () => {})],
  ["workload length", (p) => p.panel.workload.push({ name: "Zed", items: 1 })],
  ["workload name", (p) => (p.panel.workload[1] = { name: "Ugo Renamed", items: 1 })],
  ["workload items", (p) => (p.panel.workload[1] = { name: "Ugo", items: 2 })],
];

describe("samePanelProps", () => {
  it("equal by value: no re-render (same day, later time; no sprint on either side)", () => {
    expect(samePanelProps(props(), props())).toBe(true);
    const later = props();
    later.now = new Date("2026-03-10T23:00:00.000Z");
    expect(samePanelProps(props(), later)).toBe(true);
    const a = props();
    const b = props();
    a.active = null;
    b.active = null;
    expect(samePanelProps(a, b)).toBe(true);
  });

  it("rows are not compared (read at drill time, not rendered)", () => {
    const b = props();
    b.panel.rows = { all: [] } as unknown as Props["panel"]["rows"];
    expect(samePanelProps(props(), b)).toBe(true);
  });

  it.each(changes)("a change to %s re-renders", (_label, change) => {
    const b = props();
    change(b);
    expect(samePanelProps(props(), b)).toBe(false);
    expect(samePanelProps(b, props())).toBe(false);
  });
});
