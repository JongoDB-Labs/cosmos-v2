// @vitest-environment jsdom
//
// USMCPO-114: every status pill in the PM dashboard and its trackers renders
// a readable label ink on a tint of a (different) fill, and the plain labels
// that were written to be red (`var(--status-blocked, #dc2626)`, which showed
// amber) are red. Expected values are literal strings, not read from
// status-tone.ts, so a wrong tone table cannot pass here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("@/components/providers/permissions-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/providers/permissions-provider")>()),
  usePermissions: () => ({ can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/pm-dashboard",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

import { PmDashboard, type PmDashboardData } from "./pm-dashboard";
import { RISK_COLUMNS, RiskDialog, type RiskForm } from "./risk-tracker";
import { CHANGE_COLUMNS } from "./change-tracker";
import { BLOCKER_COLUMNS } from "./blocker-tracker";
import { MILESTONE_COLUMNS } from "./schedule-tracker";
import { DELIVERABLE_COLUMNS } from "./deliverable-tracker";

const NOW = new Date("2026-03-01T12:00:00Z");

beforeEach(() => {
  // Date only, so Testing Library's async waits still run.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scope = { kind: "project" as const, orgId: "o1", projectId: "p1", projectKey: "P1", projectName: "Apollo" };
const data: PmDashboardData = {
  milestones: [{ id: "m1", title: "Design review", status: "MISSED", dueDate: "2026-02-01T00:00:00Z", actualDate: null }],
  kpis: [
    { id: "k1", name: "Defect rate", unit: "", targetValue: 5, currentValue: 9, direction: "DOWN_GOOD" },
    { id: "k2", name: "Uptime", unit: "%", targetValue: 99, currentValue: 99.5, direction: "UP_GOOD" },
  ],
  goals: [
    { id: "g1", title: "Goal at risk", status: "AT_RISK", progress: 40 },
    { id: "g2", title: "Goal off track", status: "OFF_TRACK", progress: 20 },
  ],
  risks: [
    { id: "r1", code: "R-1", title: "Supplier fails", level: "CRITICAL", status: "OPEN", score: 25, escalate: true },
    { id: "r2", code: "R-2", title: "Key person leaves", level: "HIGH", status: "OPEN", score: 16, escalate: false },
  ],
  deliverables: [{ id: "d1", code: "CDRL-1", title: "Test plan", status: "IN_GOVT_REVIEW", clin: null, baselineDue: null }],
  blockers: [
    { id: "b1", code: "B-1", title: "Parts held", type: "EXTERNAL_VENDOR", status: "OPEN", whatUnblocks: null, escalate: true, customerNotified: false },
  ],
  changes: [{ id: "c1", code: "CR-1", title: "Add a report", type: null, status: "SUBMITTED", scheduleDaysImpact: null }],
  clins: [],
};

const tint = (fill: string) => `color-mix(in srgb, ${fill} 14%, transparent)`;
const RED = ["var(--danger)", tint("var(--status-critical)")];
// jsdom writes the literal #ea580c back as rgb().
const ORANGE = ["var(--danger)", tint("rgb(234, 88, 12)")];
const AMBER = ["var(--status-blocked-text)", tint("var(--status-blocked)")];
const BLUE = ["var(--status-progress-text)", tint("var(--status-progress)")];
const GREEN = ["var(--status-done-text)", tint("var(--status-done)")];
const PURPLE = ["var(--status-discovery-text)", tint("var(--status-discovery)")];
const NEUTRAL = ["var(--status-neutral-text)", tint("var(--text-muted)")];

/** The pill's colours, after checking it carries no colour class of its own. */
function colours(el: HTMLElement): string[] {
  expect(el.className).not.toMatch(/(^|\s)bg-/);
  expect(el.className).not.toMatch(/(^|\s)text-(?!xs|sm|\[10px\])[\w[(-]/);
  return [el.style.color, el.style.backgroundColor];
}

function pillIn(row: HTMLElement, text: string): HTMLElement {
  return within(row).getByText(text, { selector: "span.rounded-full" });
}

/** The register row (or goal block) whose title is `title`; not the Decisions Required card that repeats it. */
function rowOf(title: string): HTMLElement {
  const rows = screen
    .getAllByText(title)
    .map((t) => (t.closest("li") ?? t.parentElement?.parentElement) as HTMLElement)
    .filter((r) => !r.textContent?.includes("Needs:"));
  expect(rows, title).toHaveLength(1);
  return rows[0];
}

describe("PM dashboard pills (USMCPO-114)", () => {
  it("consumer coverage: each panel's pill and the four decision chips", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const cases: Array<[string, HTMLElement, string[]]> = [
      ["milestone Missed", pillIn(rowOf("Design review"), "Missed"), RED],
      ["risk Critical", pillIn(rowOf("Supplier fails"), "Critical"), RED],
      ["risk High", pillIn(rowOf("Key person leaves"), "High"), ORANGE],
      ["deliverable In govt review", pillIn(rowOf("Test plan"), "In govt review"), AMBER],
      ["blocker Vendor", pillIn(rowOf("Parts held"), "Vendor"), PURPLE],
      ["change Submitted", pillIn(rowOf("Add a report"), "Submitted"), BLUE],
      ["goal At risk", pillIn(rowOf("Goal at risk"), "At risk"), AMBER],
      ["goal Off track", pillIn(rowOf("Goal off track"), "Off track"), RED],
      ["decision Blocker", screen.getByText("Blocker", { selector: "span.rounded-full" }), RED],
      ["decision Change", screen.getByText("Change", { selector: "span.rounded-full" }), BLUE],
      ["decision Risk", screen.getByText("Risk", { selector: "span.rounded-full" }), AMBER],
      ["decision Deliverable", screen.getByText("Deliverable", { selector: "span.rounded-full" }), PURPLE],
    ];
    for (const [name, el, want] of cases) expect(colours(el), name).toEqual(want);
  });

  it("each goal's bar: Off track is the red fill, At risk the amber fill", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const bar = (title: string) => (rowOf(title).querySelector(".h-full.rounded-full") as HTMLElement).style.backgroundColor;
    expect(bar("Goal off track")).toBe("var(--status-critical)");
    expect(bar("Goal at risk")).toBe("var(--status-blocked)");
  });

  it("plain labels: the slip and both Escalated labels are text-danger", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const slip = within(rowOf("Design review")).getByText(/^\+\d+d$/);
    expect(slip.className).toMatch(/(^|\s)text-danger(\s|$)/);
    const escalated = screen.getAllByText("Escalated");
    expect(escalated).toHaveLength(2);
    for (const e of escalated) expect(e.className).toMatch(/(^|\s)text-danger(\s|$)/);
  });

  it("KPI deltas: off target red, on target green", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const delta = (name: string) => (rowOf(name).querySelector("span[style]") as HTMLElement).style.color;
    expect(delta("Defect rate")).toBe("var(--danger)");
    expect(delta("Uptime")).toBe("var(--status-done-text)");
  });

  it("the Open blockers stat reads red when one is escalated", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const card = screen.getByText("Open blockers").parentElement as HTMLElement;
    expect((card.querySelector(".text-2xl") as HTMLElement).style.color).toBe("var(--danger)");
  });

  it("Mirror failed reads red", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(<PmDashboard scope={scope} data={data} />);
    fireEvent.click(screen.getByText("Mirror to SharePoint"));
    const btn = (await screen.findByText("Mirror failed")).closest("button") as HTMLElement;
    expect(btn.style.color).toBe("var(--danger)");
  });
});

/** Render one column's cell for one row, the way the shared table does. */
function cell(columns: readonly unknown[], id: string, original: unknown): HTMLElement {
  const col = (columns as Array<{ id?: string; accessorKey?: string; cell: (ctx: unknown) => ReactNode }>).find(
    (c) => (c.id ?? c.accessorKey) === id,
  );
  if (!col) throw new Error(`no column ${id}`);
  const { container } = render(<div>{col.cell({ row: { original } })}</div>);
  return container.firstElementChild as HTMLElement;
}

describe("tracker cells (USMCPO-114)", () => {
  it("the risk register's Level pill", () => {
    const el = cell(RISK_COLUMNS, "level", { level: "CRITICAL" });
    expect(colours(within(el).getByText("Critical"))).toEqual(RED);
    cleanup();
    expect(colours(within(cell(RISK_COLUMNS, "level", { level: "LOW" })).getByText("Low"))).toEqual(NEUTRAL);
  });

  it("the change register's Status pill", () => {
    expect(colours(within(cell(CHANGE_COLUMNS, "status", { status: "REJECTED" })).getByText("Rejected"))).toEqual(RED);
    cleanup();
    expect(colours(within(cell(CHANGE_COLUMNS, "status", { status: "IMPLEMENTED" })).getByText("Implemented"))).toEqual(BLUE);
  });

  it("the three Esc. \"Yes\" labels are text-danger", () => {
    const yes = [
      cell(RISK_COLUMNS, "escalate", { escalate: true }),
      cell(BLOCKER_COLUMNS, "escalate", { escalate: true }),
      cell(MILESTONE_COLUMNS, "escalate", { scheduleEscalate: true }),
    ].map((el) => within(el).getByText("Yes"));
    for (const y of yes) expect(y.className).toMatch(/(^|\s)text-danger(\s|$)/);
  });

  it("the schedule register: the Variance \"On track\" pill is green, and an on-time Actual End is the green text ink", () => {
    const onTime = { dueDate: "2026-02-10T00:00:00Z", actualDate: "2026-02-05T00:00:00Z" };
    expect(colours(within(cell(MILESTONE_COLUMNS, "variance", onTime)).getByText("On track"))).toEqual(GREEN);
    cleanup();
    const date = cell(MILESTONE_COLUMNS, "actualDate", onTime).querySelector("span.tabular-nums") as HTMLElement;
    expect(date.className).toMatch(/(^|\s)text-\[var\(--status-done-text\)\](\s|$)/);
    expect(date.className).not.toMatch(/(^|\s)(?:dark:)?text-green-\d+/);
  });

  it("\"Nd overdue\" is text-danger", () => {
    const el = cell(DELIVERABLE_COLUMNS, "earlyLate", { baselineDue: "2026-02-20T00:00:00Z", actualSubmission: null });
    const late = within(el).getByText(/overdue$/);
    expect(late.className).toMatch(/(^|\s)text-danger(\s|$)/);
  });
});

describe("risk editor preview (USMCPO-114)", () => {
  it("likelihood 5 × impact 4 previews a red Critical pill", () => {
    const form = {
      title: "x", description: "", category: "Technical", likelihood: 5, impact: 4, owner: "", mitigation: "",
      contingency: "", status: "OPEN", trend: "→ Stable", escalate: false, targetDate: "", dateIdentified: "",
    } as RiskForm;
    render(
      <RiskDialog open onOpenChange={() => {}} title="New risk" form={form} setForm={() => {}} memberNames={[]} pending={false} onSubmit={() => {}} submitLabel="Save" />,
    );
    const label = screen.getByText("Level");
    const pill = within(label.parentElement as HTMLElement).getByText("Critical");
    expect(colours(pill)).toEqual(RED);
  });
});
