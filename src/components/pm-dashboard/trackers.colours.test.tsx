// @vitest-environment jsdom
//
// USMCPO-110: the PM trackers' status text uses the readable `-text` inks and
// `--danger`; their bars keep the base fill tokens. Before, they named tokens
// no stylesheet defines (`--success`, `--warning`, `--status-warn`), so only
// the hex fallbacks ever showed, and one colour served as both bar and text.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/pm-dashboard",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/providers/permissions-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/providers/permissions-provider")>()),
  usePermissions: () => ({ can: () => true }),
}));

import { VendorTracker } from "./vendor-tracker";
import { ClinBurnTracker } from "./clin-burn-tracker";
import { RiskTracker } from "./risk-tracker";
import { ChangeTracker } from "./change-tracker";
import { StaffingTracker } from "./staffing-tracker";
import { ClinEvmPanel } from "./clin-evm-panel";
import { AllocationPanel } from "./allocation-panel";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const BASE = "/api/v1/orgs/o1/projects/p1";
let routes: Record<string, unknown>;
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

beforeEach(() => {
  routes = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => json(routes[String(input)] ?? [])),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const vendor = (id: string, pct: number | null, ndaOnFile = false) => ({
  id,
  partnerId: null,
  partner: { id: `p-${id}`, name: `Partner ${id}`, type: "SUB", status: "ACTIVE", socioEconomic: null, cageCode: null, perfRating: null, ndaOnFile, ndaExpiry: null, pocName: null, pocEmail: null },
  title: `Vendor ${id}`,
  value: 100,
  fundedValue: 100,
  invoicedValue: pct,
  remainingFunded: null,
  pctBurnedFunded: pct,
  paymentTerms: null,
  agmtType: null,
  agmtNumber: null,
  currency: "USD",
  status: "active",
  startDate: null,
  endDate: null,
});

const clin = (pct: number | null) => ({
  id: `c${pct}`,
  code: `CLIN-${pct ?? "none"}`,
  title: `at ${pct}`,
  value: 100,
  fundedValue: 100,
  popStart: null,
  popEnd: null,
  status: "ACTIVE",
  laborCost: 0,
  expenseCost: 0,
  burned: pct ?? 0,
  remaining: 0,
  percentConsumed: pct,
});

/** The bar and the % text in one burn cell, found by its % label. */
async function burnCell(label: string) {
  const text = await screen.findByText(label);
  const cell = text.parentElement as HTMLElement;
  const bar = cell.querySelector("[style*='width']") as HTMLElement;
  return { bar: bar.style.backgroundColor || bar.style.background, text: text.style.color };
}

describe("vendor tracker (USMCPO-110)", () => {
  it("% burned: green under 85%, amber from 85%, red over 100%, bar and text each with its own token", async () => {
    routes[`${BASE}/vendors`] = [vendor("a", 84), vendor("b", 85), vendor("c", 100), vendor("d", 101), vendor("e", null)];
    mount(<VendorTracker orgId="o1" projectId="p1" partners={[]} />);
    const cells = await Promise.all(["84%", "85%", "100%", "101%"].map(burnCell));
    expect(cells).toEqual([
      { bar: "var(--status-done)", text: "var(--status-done-text)" },
      { bar: "var(--status-blocked)", text: "var(--status-blocked-text)" },
      { bar: "var(--status-blocked)", text: "var(--status-blocked-text)" },
      { bar: "var(--status-critical)", text: "var(--danger)" },
    ]);
  });

  it("an NDA on file reads in the green text ink", async () => {
    routes[`${BASE}/vendors`] = [vendor("a", 10, true)];
    mount(<VendorTracker orgId="o1" projectId="p1" partners={[]} />);
    expect((await screen.findByText("On file")).style.color).toBe("var(--status-done-text)");
  });
});

describe("CLIN burn tracker (USMCPO-110)", () => {
  it("% consumed: green under 80%, amber from 80%, red over 100%; no data is a muted dash", async () => {
    routes[`${BASE}/clins`] = [clin(79), clin(80), clin(100), clin(101), clin(null)];
    mount(<ClinBurnTracker orgId="o1" projectId="p1" />);
    const cells = await Promise.all(["79.0%", "80.0%", "100.0%", "101.0%"].map(burnCell));
    expect(cells).toEqual([
      { bar: "var(--status-done)", text: "var(--status-done-text)" },
      { bar: "var(--status-blocked)", text: "var(--status-blocked-text)" },
      { bar: "var(--status-blocked)", text: "var(--status-blocked-text)" },
      { bar: "var(--status-critical)", text: "var(--danger)" },
    ]);
    const row = (await screen.findByText("CLIN-none")).closest("tr") as HTMLElement;
    const dash = [...row.querySelectorAll("span")].filter((s) => s.textContent === "—");
    expect(dash.some((s) => s.className.includes("text-[var(--text-muted)]"))).toBe(true);
  });
});

describe("risk and change trackers (USMCPO-110)", () => {
  it("a Medium risk pill reads in the amber text ink", async () => {
    routes[`${BASE}/risks`] = [
      { id: "r1", code: "R-1", title: "Supplier slips", description: null, category: null, likelihood: 3, impact: 3, score: 9, level: "MEDIUM", owner: null, mitigation: null, contingency: null, status: "OPEN", trend: null, escalate: false, targetDate: null, dateIdentified: null },
    ];
    mount(<RiskTracker orgId="o1" projectId="p1" />);
    const medium = await screen.findByText("Medium", { selector: "span[style]" });
    expect([medium.style.color, medium.style.backgroundColor]).toEqual(["var(--status-blocked-text)", "color-mix(in srgb, var(--status-blocked) 14%, transparent)"]);
  });

  it("an Under review change pill reads in the amber text ink", async () => {
    routes[`${BASE}/changes`] = [
      { id: "c1", code: "CR-1", title: "Add a report", description: null, type: null, initiatedBy: null, decisionAuthority: null, approvedBy: null, costImpact: null, scheduleDaysImpact: null, modRequired: false, modNumber: null, implDate: null, relatedRiskCode: null, status: "UNDER_REVIEW", submittedDate: null, scopeImpact: null, notes: null },
    ];
    mount(<ChangeTracker orgId="o1" projectId="p1" />);
    const review = await screen.findByText(/^under review$/i, { selector: "span[style]" });
    expect([review.style.color, review.style.backgroundColor]).toEqual(["var(--status-blocked-text)", "color-mix(in srgb, var(--status-blocked) 14%, transparent)"]);
  });
});

const person = (id: string, over: Record<string, unknown>) => ({
  id: `pm-${id}`,
  orgMemberId: `om-${id}`,
  userId: `u-${id}`,
  name: id,
  role: "MEMBER",
  allocationPercent: null,
  laborCategory: null,
  clearance: null,
  employmentType: null,
  costRate: null,
  onContract: true,
  cacStatus: null,
  cacExpiry: null,
  trainingStatus: null,
  accessStatus: null,
  ndaStatus: null,
  complianceNotes: null,
  compliant: false,
  ...over,
});

describe("staffing tracker (USMCPO-110)", () => {
  beforeEach(() => {
    routes[`${BASE}/staffing`] = {
      data: [
        person("Ann", { cacStatus: "active", trainingStatus: "complete", accessStatus: "granted", ndaStatus: "executed", compliant: true }),
        person("Ben", { cacStatus: "pending" }),
        person("Cat", { cacStatus: "expired" }),
      ],
    };
  });
  const setup = () => mount(<StaffingTracker orgId="o1" projectId="p1" canEdit={false} canSetRole={false} />);

  it("CAC pills: green ok, amber pending, red expired", async () => {
    setup();
    expect((await screen.findByText("Active")).style.color).toBe("var(--status-done-text)");
    expect(screen.getByText("Expired").style.color).toBe("var(--danger, #dc2626)");
    const pending = screen.getAllByText("Pending").map((e) => e.style.color);
    expect(pending).toContain("var(--status-blocked-text)");
  });

  it("the Compliant pill is green text on its own green tint and border; Pending is the neutral ink", async () => {
    setup();
    const ok = await screen.findByText("Compliant");
    expect([ok.style.color, ok.style.background, ok.style.border]).toEqual([
      "var(--status-done-text)",
      "color-mix(in srgb, var(--status-done-text) 12%, transparent)",
      "1px solid color-mix(in srgb, var(--status-done-text) 30%, transparent)",
    ]);
    const overall = screen.getAllByText("Pending").filter((e) => e.style.borderRadius === "9999px");
    expect(overall.map((e) => [e.style.color, e.style.background])).toEqual([
      ["var(--status-neutral-text)", "color-mix(in srgb, var(--text-muted) 10%, transparent)"],
      ["var(--status-neutral-text)", "color-mix(in srgb, var(--text-muted) 10%, transparent)"],
    ]);
  });

  it("a summary count above zero reads in the amber text ink", async () => {
    setup();
    const label = await screen.findByText("CAC issues");
    const count = label.previousElementSibling as HTMLElement;
    expect([count.textContent, count.style.color]).toEqual(["2", "var(--status-blocked-text)"]);
  });
});

describe("CLIN EVM panel (USMCPO-110)", () => {
  it("over the ceiling, the forecast card's line is --danger; its top border keeps the chart red", async () => {
    routes[`${BASE}/clins/evm`] = { ceiling: 100, funded: 80, burnedToDate: 50, eac: 120, eacVsCeiling: 20, percentFunded: 62, series: [] };
    mount(<ClinEvmPanel orgId="o1" projectId="p1" />);
    const line = await screen.findByText(/over ceiling/);
    expect(line.style.color).toBe("var(--danger)");
    expect((line.parentElement as HTMLElement).style.borderTop).toBe("3px solid rgb(220, 38, 38)"); // #dc2626
  });

  // USMCPO-117 F: the tone hexes are 3:1 line colours (2.35-2.63 as text), so
  // each sub-line reads in its tone's `-text` ink; the top borders keep the hex.
  const subLines = async () => {
    await screen.findByText(/unfunded/);
    return [/unfunded/, /% of ceiling/, /% of funded/, /(under|over) ceiling/].map((re) => {
      const line = screen.getByText(re);
      return [line.textContent, line.style.color, (line.parentElement as HTMLElement).style.borderTop];
    });
  };

  it("under the ceiling, every card's sub-line is its tone's text ink; the borders keep the hex", async () => {
    routes[`${BASE}/clins/evm`] = { ceiling: 100, funded: 80, burnedToDate: 50, eac: 90, eacVsCeiling: -10, percentFunded: 62, series: [] };
    mount(<ClinEvmPanel orgId="o1" projectId="p1" />);
    expect(await subLines()).toEqual([
      ["$20 unfunded", "var(--status-progress-text)", "3px solid rgb(37, 99, 235)"], // #2563eb
      ["80% of ceiling", "var(--status-blocked-text)", "3px solid rgb(217, 119, 6)"], // #d97706
      ["62% of funded", "var(--status-done-text)", "3px solid rgb(22, 163, 74)"], // #16a34a
      ["$10 under ceiling", "var(--status-done-text)", "3px solid rgb(22, 163, 74)"],
    ]);
  });

  it("over the ceiling, the other three cards keep their tone's text ink", async () => {
    routes[`${BASE}/clins/evm`] = { ceiling: 100, funded: 80, burnedToDate: 50, eac: 120, eacVsCeiling: 20, percentFunded: 62, series: [] };
    mount(<ClinEvmPanel orgId="o1" projectId="p1" />);
    expect(await subLines()).toEqual([
      ["$20 unfunded", "var(--status-progress-text)", "3px solid rgb(37, 99, 235)"],
      ["80% of ceiling", "var(--status-blocked-text)", "3px solid rgb(217, 119, 6)"],
      ["62% of funded", "var(--status-done-text)", "3px solid rgb(22, 163, 74)"],
      ["$20 over ceiling", "var(--danger)", "3px solid rgb(220, 38, 38)"],
    ]);
  });
});

describe("allocation panel (USMCPO-110)", () => {
  it("the team-split warning reads in the amber text ink", () => {
    render(
      <AllocationPanel
        orgSlug="acme"
        userId="u1"
        loaded
        thisProjectPercent={40}
        canEdit={false}
        saveTeam={async () => {}}
        total={{
          orgMemberId: "om1",
          projectMemberId: "pm1",
          total: 40,
          anySet: true,
          projects: [{ projectId: "p1", name: "Apollo", key: "APO", percent: 40, isThisProject: true }],
          other: 0,
          teams: [{ teamId: "t1", name: "Falcon", percent: 60 }],
          teamSum: 60,
        }}
      />,
    );
    expect(screen.getByText(/Team split 60% is more than/).className).toMatch(/(^|\s)text-\[var\(--status-blocked-text\)\](\s|$)/);
  });
});
