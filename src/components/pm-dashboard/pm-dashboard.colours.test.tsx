// @vitest-environment jsdom
//
// USMCPO-110: the PM dashboard's status text uses the readable `-text` inks,
// and its bars keep the base fill tokens.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/components/providers/permissions-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/providers/permissions-provider")>()),
  usePermissions: () => ({ can: () => true }),
}));

import { PmDashboard, type PmDashboardData } from "./pm-dashboard";

afterEach(cleanup);

const scope = { kind: "org" as const, orgId: "o1", orgName: "Acme" };
const data: PmDashboardData = {
  milestones: [],
  kpis: [],
  goals: [{ id: "g1", title: "Ship the thing", status: "AT_RISK", progress: 40 }],
  risks: [
    { id: "r1", code: "R-1", title: "Supplier slips", level: "HIGH", status: "OPEN", score: 16, escalate: false },
    { id: "r2", code: "R-2", title: "Key person leaves", level: "MEDIUM", status: "OPEN", score: 9, escalate: false },
  ],
  deliverables: [],
  blockers: [],
  changes: [{ id: "c1", code: "CR-1", title: "Add a report", type: null, status: "UNDER_REVIEW", scheduleDaysImpact: null }],
  clins: [79, 80, 100, 101].map((p) => ({ id: `cl${p}`, code: `CLIN-${p}`, title: `at ${p}`, value: 100, burned: p, percentConsumed: p })),
};

function pill(text: string): HTMLElement {
  return screen.getByText(text, { selector: "span.rounded-full" });
}

describe("PM dashboard colours (USMCPO-110)", () => {
  it("an elevated StatCard value reads in the amber text ink", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const card = screen.getByText("Open risks").parentElement as HTMLElement;
    expect((card.querySelector(".text-2xl") as HTMLElement).style.color).toBe("var(--status-blocked-text)");
  });

  it("'At risk' is amber text on a tint of the amber fill (USMCPO-114), and its goal bar stays the amber fill", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const p = pill("At risk");
    expect(p.style.color).toBe("var(--status-blocked-text)");
    expect(p.style.backgroundColor).toBe("color-mix(in srgb, var(--status-blocked) 14%, transparent)");
    const goal = screen.getByText("Ship the thing").parentElement?.parentElement as HTMLElement;
    const bar = goal.querySelector(".h-full.rounded-full") as HTMLElement;
    expect(bar.style.backgroundColor).toBe("var(--status-blocked)");
  });

  it("a Medium risk and an Under review change read in the amber text ink", () => {
    render(<PmDashboard scope={scope} data={data} />);
    expect(pill("Medium").style.color).toBe("var(--status-blocked-text)");
    expect(pill("Medium").style.backgroundColor).toBe("color-mix(in srgb, var(--status-blocked) 14%, transparent)");
    expect(pill("Under review").style.color).toBe("var(--status-blocked-text)");
    expect(pill("Under review").style.backgroundColor).toBe("color-mix(in srgb, var(--status-blocked) 14%, transparent)");
  });

  it("CLIN burn bars: green under 80%, amber from 80%, red over 100%", () => {
    render(<PmDashboard scope={scope} data={data} />);
    const bar = (p: number) => {
      const li = screen.getByText(`CLIN-${p}`).closest("li") as HTMLElement;
      return (li.querySelector(".h-full.rounded-full") as HTMLElement).style.backgroundColor;
    };
    expect([79, 80, 100, 101].map(bar)).toEqual([
      "var(--status-done)",
      "var(--status-blocked)",
      "var(--status-blocked)",
      "var(--status-critical)",
    ]);
  });
});
