// @vitest-environment node
//
// Portfolio (was Program Management) is linked from the sidebar, so it must (a) enforce the
// permission its nav entry declares, (b) roll up only the projects the viewer
// may see -- a team-restricted project they aren't on stays out of every
// register and total -- and (c) keep contract money behind its own permission,
// which is new here and is the reason most of this file exists.
//
// The ?project= scope is tested against an UNREADABLE key as well as a valid
// one. Scoping by a key from the URL is a read of someone else's data if the
// key is honoured without checking it first, and the check is one `.find` on a
// list that is easy to build from the wrong array.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { Permission } from "@/lib/rbac/permissions";
import type { AbacRule } from "@/lib/abac/engine";

const { prisma, getAuthContext, requestHeaders, getVisibleProjectIds, loaders } = vi.hoisted(() => {
  const rows = () => ({ findMany: vi.fn(async () => []) });
  return {
    prisma: {
      organization: { findUnique: vi.fn(async () => ({ name: "Acme" })) },
      project: {
        findFirst: vi.fn(async ({ where }: { where: { key: string } }) =>
          ({ OPEN: { id: "p-open" }, OTHER: { id: "p-other" }, SECRET: { id: "p-restricted" } } as Record<string, { id: string }>)[
            where.key
          ] ?? null,
        ),
        findMany: vi.fn(async () => [
          { id: "p-open", key: "OPEN", name: "Open project" },
          { id: "p-other", key: "OTHER", name: "Other project" },
          { id: "p-restricted", key: "SECRET", name: "Restricted project" },
        ]),
      },
      goal: rows(),
      risk: rows(),
      deliverable: rows(),
      blocker: rows(),
      changeRequest: rows(),
      // financeScope's lookup for FINANCE_READ_PROJECT: which projects the
      // viewer is a member of.
      projectMember: rows(),
      team: rows(),
      orgMember: rows(),
    },
    getAuthContext: vi.fn(),
    // The request's host, as the reverse proxy forwards it. Same site as the
    // tests' dashboard (pm.example.com) unless a test says otherwise.
    requestHeaders: { value: new Headers({ "x-forwarded-host": "cosmos.example.com", "x-forwarded-proto": "https" }) },
    // TWO visible: with one, a page that ignored ?project= entirely would
    // produce the same ids as one that narrowed correctly.
    getVisibleProjectIds: vi.fn(async () => new Set(["p-open", "p-other"])),
    loaders: {
      milestones: vi.fn(async () => []),
      kpis: vi.fn(async () => []),
      clins: vi.fn(async () => []),
    },
  };
});

vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext }));
// Partial: getReadableProjectIds (the per-project allow/deny rules) runs for real
// against the mocked project rows, and needs the module's other exports.
vi.mock("@/lib/rbac/project-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rbac/project-access")>()),
  getVisibleProjectIds,
}));
vi.mock("@/lib/pm/schedule", () => ({ loadMilestonesWithDerived: loaders.milestones }));
vi.mock("@/lib/pm/kpi-derive", () => ({ loadKpisWithDerived: loaders.kpis }));
vi.mock("@/lib/pm/burn", () => ({ loadClinsWithBurn: loaders.clins }));
// Not one of `loaders`: those all take the visible project ids, and the
// viewer's Outlook status is about the viewer, not about any project.
const outlookStatus = vi.hoisted(() => vi.fn(async (): Promise<string> => "not_connected"));
vi.mock("@/lib/program-calendar/outlook.server", () => ({ outlookOverlayStatus: outlookStatus }));
// The server's attach rule reads the database; here it answers what each test
// says, so the page's own job is what is tested: asking it, about the picked
// project, and handing on the answer.
const canAttach = vi.hoisted(() => vi.fn(async (): Promise<boolean> => true));
vi.mock("@/lib/program-calendar/visibility", () => ({ canAttachToProject: canAttach }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders.value }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("redirect");
  }),
  notFound: vi.fn(() => {
    throw new Error("notFound");
  }),
}));
vi.mock("@/components/pm-dashboard/pm-dashboard", () => ({ PmDashboard: () => null }));
vi.mock("@/components/ui/page-shell", () => ({ PageShell: () => null }));
vi.mock("@/components/ui/no-page-access", () => ({ NoPageAccess: () => null }));
vi.mock("./project-picker", () => ({ ProjectPicker: () => null }));
vi.mock("./embedded-dashboard", () => ({ EmbeddedDashboard: () => null }));
vi.mock("./program-views", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./program-views")>()),
  PortfolioViews: () => null,
}));
// Projects and People read through their own loaders (tested in
// portfolio.server.db.test.ts); here they answer fixed data, so this file tests
// the page's routing between views.
const portfolio = vi.hoisted(() => ({
  scope: vi.fn(async (_ctx: unknown, key: string | null) => {
    const nameable = [
      { id: "p-open", key: "OPEN", name: "Open project" },
      { id: "p-other", key: "OTHER", name: "Other project" },
    ];
    const selected = nameable.find((p) => p.key === key) ?? null;
    return {
      nameable,
      nameableIds: new Set(nameable.map((p) => p.id)),
      sprintReadable: new Set(["p-open"]),
      selected,
      scopeIds: selected ? [selected.id] : nameable.map((p) => p.id),
    };
  }),
  people: vi.fn(async () => ({ people: [], teams: [] })),
  cards: vi.fn(async () => []),
}));
vi.mock("@/lib/pm/portfolio.server", () => ({
  portfolioScope: portfolio.scope,
  loadPortfolioPeople: portfolio.people,
  loadProjectCards: portfolio.cards,
}));
// The outside dashboard's view switch keeps a picked project only when the
// reader may name it: OPEN and OTHER yes, SECRET no.
const nameable = vi.hoisted(() =>
  vi.fn(async (_ctx: unknown, ids: string[]) => new Set(ids.filter((id) => id !== "p-restricted"))),
);
vi.mock("@/lib/pm/allocation-totals.server", () => ({ nameableProjectIds: nameable }));
vi.mock("@/components/portfolio/project-cards", () => ({ ProjectCards: () => null }));
vi.mock("@/components/portfolio/people-view", () => ({ PeopleView: () => null }));
vi.mock("@/components/program-calendar/program-calendar", () => ({ ProgramCalendar: () => null }));

import { PortfolioContent } from "./page";
import { PageShell } from "@/components/ui/page-shell";
import { redirect } from "next/navigation";

const params = Promise.resolve({ orgSlug: "acme" });
// Overview, named: since USMCPO-60 a bare /portfolio opens Projects, and the
// cases below are about the Overview's registers and the outside dashboard.
const noQuery = Promise.resolve({ view: "overview" });

/** Everything the page needs EXCEPT the money permission: goals are OKR_READ's. */
const PROGRAM_ONLY = Permission.ANALYTICS_READ | Permission.PROJECT_READ | Permission.OKR_READ;

function signedInWith(permissions: bigint, abacRules: AbacRule[] = []) {
  getAuthContext.mockResolvedValue({
    orgId: "o1", userId: "u1", orgRole: "MEMBER", permissions, basePermissions: permissions, abacRules,
  });
}

/** The `projectId.in` list one model was queried with. */
function idsFor(model: "goal" | "risk"): unknown {
  const call = prisma[model].findMany.mock.calls[0] as unknown as [{ where: { projectId: { in: string[] } } }];
  return call[0].where.projectId.in;
}

/** A member or work-role rule denying `action` on one project. */
const denyOn = (action: AbacRule["actions"][number], projectId: string): AbacRule => ({
  effect: "deny",
  actions: [action],
  conditions: [{ attr: "projectId", op: "eq", value: projectId }],
});

/** The `projectId.in` list every register was queried with. */
function scopedIds(): unknown {
  const call = prisma.risk.findMany.mock.calls[0] as unknown as [
    { where: { projectId: { in: string[] } } },
  ];
  return call[0].where.projectId.in;
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PROGRAM_MANAGEMENT_EMBED_URL;
  delete process.env.PROGRAM_MANAGEMENT_SIGN_IN_URL;
  delete process.env.COSMOS_SITE_ADDRESS;
  requestHeaders.value = new Headers({ "x-forwarded-host": "cosmos.example.com", "x-forwarded-proto": "https" });
});

afterEach(() => {
  delete process.env.PROGRAM_MANAGEMENT_EMBED_URL;
  delete process.env.PROGRAM_MANAGEMENT_SIGN_IN_URL;
  delete process.env.COSMOS_SITE_ADDRESS;
});

describe("Portfolio — scope", () => {
  it("rolls up only the projects the viewer may see", async () => {
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({ params, searchParams: noQuery });

    expect(getVisibleProjectIds).toHaveBeenCalledWith(expect.anything(), [
      "p-open",
      "p-other",
      "p-restricted",
    ]);
    for (const load of Object.values(loaders)) {
      // clins is gated separately; the other two take the visible set.
      if (load === loaders.clins) continue;
      expect(load).toHaveBeenCalledWith("o1", ["p-open", "p-other"]);
    }
    for (const model of ["goal", "risk", "deliverable", "blocker", "changeRequest"] as const) {
      const where = (
        prisma[model].findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }]
      )[0].where;
      expect(where).toMatchObject({ orgId: "o1", projectId: { in: ["p-open", "p-other"] } });
    }
  });

  it("narrows to one project when ?project= names a readable one", async () => {
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({
      params,
      searchParams: Promise.resolve({ view: "overview", project: "OPEN" }),
    });
    expect(scopedIds()).toEqual(["p-open"]);
  });

  it("ignores ?project= naming a project the viewer may NOT see", async () => {
    // The whole point: SECRET is a real key, and it is in the list this page
    // loaded from the database -- it is only absent from the VISIBLE list. A
    // `.find` over the wrong array here would scope the page to someone
    // else's program and read as working.
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({
      params,
      searchParams: Promise.resolve({ view: "overview", project: "SECRET" }),
    });
    expect(scopedIds()).toEqual(["p-open", "p-other"]);
    expect(scopedIds()).not.toContain("p-restricted");
  });

  it("falls back to the portfolio for a key that matches nothing", async () => {
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({
      params,
      searchParams: Promise.resolve({ view: "overview", project: "GONE" }),
    });
    expect(scopedIds()).toEqual(["p-open", "p-other"]);
  });
});

describe("Portfolio — contract money is gated separately from the page", () => {
  it("does not even query CLIN burn without a finance permission", async () => {
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({ params, searchParams: noQuery });
    expect(loaders.clins).not.toHaveBeenCalled();
  });

  it("withholds a change request's cost impact but keeps its schedule impact", async () => {
    prisma.changeRequest.findMany.mockResolvedValueOnce([
      {
        id: "c1",
        code: "CR-1",
        title: "Add a sensor",
        type: "SCOPE",
        status: "APPROVED",
        costImpact: 125000,
        scheduleDaysImpact: 14,
        projectId: "p-open",
      },
    ] as never);
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({
      params,
      searchParams: noQuery,
    })) as ReactElement;

    const change = dashboardData(el).changes[0];
    // Left OUT, not nulled: null reads as "no cost impact on file".
    expect("costImpact" in change).toBe(false);
    // Positive control: the row itself is still there, and the part of it that
    // is NOT money still arrives. A test that only asserted the null would
    // pass just as happily against a page that dropped the row entirely.
    expect(change.code).toBe("CR-1");
    expect(change.scheduleDaysImpact).toBe(14);
  });

  it("control: with a finance permission, the money loads and the figure survives", async () => {
    prisma.changeRequest.findMany.mockResolvedValueOnce([
      {
        id: "c1",
        code: "CR-1",
        title: "Add a sensor",
        type: "SCOPE",
        status: "APPROVED",
        costImpact: 125000,
        scheduleDaysImpact: 14,
        projectId: "p-open",
      },
    ] as never);
    signedInWith(PROGRAM_ONLY | Permission.FINANCE_READ);
    const el = (await PortfolioContent({
      params,
      searchParams: noQuery,
    })) as ReactElement;

    expect(loaders.clins).toHaveBeenCalledWith("o1", ["p-open", "p-other"]);
    expect(dashboardData(el).changes[0].costImpact).toBe(125000);
  });

  it("ACCOUNTING_READ alone does not open it: register money follows the finance bits", async () => {
    // The ledger is a different question from a contract's value. Every
    // built-in role that holds ACCOUNTING_READ also holds FINANCE_READ, so
    // this changes nothing for them; it closes a custom role that granted
    // the ledger alone.
    signedInWith(PROGRAM_ONLY | Permission.ACCOUNTING_READ);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(loaders.clins).not.toHaveBeenCalled();
    expect(dashboardProps(el).moneyWithheld).toBe(true);
  });

  it("FINANCE_READ_PROJECT opens money on the viewer's own projects only, and says so", async () => {
    prisma.projectMember.findMany.mockResolvedValueOnce([{ projectId: "p-open" }] as never);
    prisma.changeRequest.findMany.mockResolvedValueOnce([
      { id: "c1", code: "CR-1", title: "Mine", type: null, status: "APPROVED", costImpact: 500, scheduleDaysImpact: 1, projectId: "p-open" },
      { id: "c2", code: "CR-2", title: "Theirs", type: null, status: "APPROVED", costImpact: 900, scheduleDaysImpact: 2, projectId: "p-other" },
    ] as never);
    signedInWith(PROGRAM_ONLY | Permission.FINANCE_READ_PROJECT);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;

    // CLINs are loaded for the member project, never for the other one.
    expect(loaders.clins).toHaveBeenCalledWith("o1", ["p-open"]);
    const [mine, theirs] = dashboardData(el).changes;
    expect(mine.costImpact).toBe(500);
    expect("costImpact" in theirs).toBe(false);
    expect(theirs.scheduleDaysImpact).toBe(2);
    // A partial total must say it is partial.
    expect(dashboardProps(el)).toMatchObject({ moneyWithheld: false, moneyPartial: true });
  });
});

describe("Portfolio — page permission", () => {
  it("shows no-access, and loads nothing, without the nav entry's permission", async () => {
    signedInWith(Permission.PROJECT_READ);
    const el = (await PortfolioContent({
      params,
      searchParams: noQuery,
    })) as ReactElement;
    expect(isValidElement(el) && el.type).toBe(PageShell);
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(loaders.milestones).not.toHaveBeenCalled();
    expect(loaders.clins).not.toHaveBeenCalled();
  });
});

describe("Portfolio — an outside dashboard, when the instance sets one", () => {
  const URL_SET = "https://pm.example.com/";

  it("frames the configured dashboard instead of the built-in page", async () => {
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;

    const frame = findByDisplayName(el, "EmbeddedDashboard");
    expect(frame?.props).toEqual({ src: URL_SET, signInSrc: URL_SET });
    expect(findByDisplayName(el, "PmDashboard")).toBeNull();
    // Nothing the built-in page needs is read for a page that will not show it.
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(loaders.milestones).not.toHaveBeenCalled();
    expect(prisma.risk.findMany).not.toHaveBeenCalled();
  });

  it("opens sign-in at the dashboard's sign-in start when the instance names one", async () => {
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    process.env.PROGRAM_MANAGEMENT_SIGN_IN_URL = "https://pm.example.com/auth/start?next=/home";
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(findByDisplayName(el, "EmbeddedDashboard")?.props).toEqual({
      src: URL_SET,
      signInSrc: "https://pm.example.com/auth/start?next=/home",
    });
  });

  it("ignores a sign-in URL on another site, opening the dashboard instead", async () => {
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    process.env.PROGRAM_MANAGEMENT_SIGN_IN_URL = "https://elsewhere.example.net/auth/start";
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(findByDisplayName(el, "EmbeddedDashboard")?.props).toEqual({ src: URL_SET, signInSrc: URL_SET });
  });

  it("still enforces the page's permission: no access means no frame", async () => {
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    signedInWith(Permission.PROJECT_READ);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(findByDisplayName(el, "EmbeddedDashboard")).toBeNull();
    expect(findByDisplayName(el, "NoPageAccess")).not.toBeNull();
  });

  it("at an address on another site, goes to the instance's address on the dashboard's site", async () => {
    // Found live: at the old domain the frame never stays signed in, and every
    // sign-in loops back to the dashboard's sign-in page.
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    process.env.COSMOS_SITE_ADDRESS = "cosmos.example.net, cosmos.example.com";
    requestHeaders.value = new Headers({ "x-forwarded-host": "cosmos.example.net", "x-forwarded-proto": "https" });
    signedInWith(PROGRAM_ONLY);
    await expect(PortfolioContent({ params, searchParams: noQuery })).rejects.toThrow("redirect");
    expect(redirect).toHaveBeenCalledWith("https://cosmos.example.com/acme/portfolio?view=overview");
  });

  it("control: at the address on the dashboard's site, it frames the dashboard without redirecting", async () => {
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    process.env.COSMOS_SITE_ADDRESS = "cosmos.example.net, cosmos.example.com";
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(redirect).not.toHaveBeenCalled();
    expect(findByDisplayName(el, "EmbeddedDashboard")).not.toBeNull();
  });

  it("does not redirect for the built-in page, whatever the address", async () => {
    process.env.COSMOS_SITE_ADDRESS = "cosmos.example.net, cosmos.example.com";
    requestHeaders.value = new Headers({ "x-forwarded-host": "cosmos.example.net", "x-forwarded-proto": "https" });
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(redirect).not.toHaveBeenCalled();
    expect(findByDisplayName(el, "PmDashboard")).not.toBeNull();
  });

  it("falls back to the built-in page when the URL is unusable", async () => {
    // Plain http to a real host is refused (src/lib/pm/embed.ts), and the
    // page must then be the built-in one, not an empty frame.
    process.env.PROGRAM_MANAGEMENT_EMBED_URL = "http://pm.example.com/";
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(findByDisplayName(el, "EmbeddedDashboard")).toBeNull();
    expect(findByDisplayName(el, "PmDashboard")).not.toBeNull();
  });

  it("control: unset, the built-in page renders as before", async () => {
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
    expect(findByDisplayName(el, "PmDashboard")).not.toBeNull();
    expect(findByDisplayName(el, "EmbeddedDashboard")).toBeNull();
  });
});

/**
 * Dig the PmDashboard `data` prop out of the rendered tree. The page returns a
 * PageShell whose children are the notice and the dashboard, so this walks to
 * the dashboard rather than assuming a position.
 */
function dashboardData(el: ReactElement): {
  changes: { code: string; costImpact?: number | null; scheduleDaysImpact: number }[];
} {
  return (dashboardProps(el) as { data: ReturnType<typeof dashboardData> }).data;
}

function dashboardProps(el: ReactElement): Record<string, unknown> {
  const found = findByDisplayName(el, "PmDashboard");
  if (!found) throw new Error("PmDashboard was not rendered");
  return found.props as Record<string, unknown>;
}

function findByDisplayName(node: unknown, name: string): ReactElement | null {
  if (!isValidElement(node)) return null;
  const type = node.type as { name?: string; displayName?: string } | string;
  if (typeof type !== "string" && (type.displayName === name || type.name === name)) {
    return node;
  }
  // `actions` too: the page's header controls (the picker, the views switch)
  // are passed there, not as children.
  const { children: kids, actions } = node.props as { children?: unknown; actions?: unknown };
  for (const child of [...(Array.isArray(kids) ? kids : [kids]), actions]) {
    const hit = findByDisplayName(child, name);
    if (hit) return hit;
  }
  return null;
}

// The registers' own API routes ask requireProjectRead, which applies the org's
// allow/deny rules per project: ANALYTICS_READ for the registers, OKR_READ for
// goals. This page asked only whether the project is visible, so a rule that
// refused one project's risks through the API still rolled them up here.
describe("Portfolio — the org's allow/deny rules", () => {
  it("a rule denying ANALYTICS_READ on one project drops it from every register", async () => {
    signedInWith(PROGRAM_ONLY, [denyOn("ANALYTICS_READ", "p-other")]);
    await PortfolioContent({ params, searchParams: noQuery });
    expect(scopedIds()).toEqual(["p-open"]);
    expect(loaders.milestones).toHaveBeenCalledWith("o1", ["p-open"]);
    expect(loaders.kpis).toHaveBeenCalledWith("o1", ["p-open"]);
    expect(idsFor("goal")).toEqual(["p-open"]);
  });

  it("?project= naming that project falls back to what the viewer may read", async () => {
    signedInWith(PROGRAM_ONLY, [denyOn("ANALYTICS_READ", "p-other")]);
    await PortfolioContent({ params, searchParams: Promise.resolve({ view: "overview", project: "OTHER" }) });
    expect(scopedIds()).toEqual(["p-open"]);
  });

  it("goals follow OKR_READ: without the bit, no goals load while the registers still do", async () => {
    signedInWith(Permission.ANALYTICS_READ | Permission.PROJECT_READ);
    await PortfolioContent({ params, searchParams: noQuery });
    expect(idsFor("risk")).toEqual(["p-open", "p-other"]);
    expect(idsFor("goal")).toEqual([]);
  });

  it("a rule denying OKR_READ on one project drops only that project's goals", async () => {
    signedInWith(PROGRAM_ONLY, [denyOn("OKR_READ", "p-open")]);
    await PortfolioContent({ params, searchParams: noQuery });
    expect(idsFor("risk")).toEqual(["p-open", "p-other"]);
    expect(idsFor("goal")).toEqual(["p-other"]);
  });
});

// The calendar, at ?view=calendar: the program calendar brought here from each
// project's PM Dashboard tab, org-wide. Program events and the Agile overlay
// are read by the calendar through their own API routes, which have tests of
// their own; what this page hands it is milestones and the event form's
// pickers, and each follows the rule its own API applies.
describe("Portfolio — the calendar view", () => {
  const calendar = Promise.resolve({ view: "calendar" });
  const calendarFor = (project: string) => Promise.resolve({ view: "calendar", project });

  type CalendarProps = {
    projectId?: string;
    projectName?: string;
    canAttach?: boolean;
    canCreate: boolean;
    deliverables: { id: string; name: string }[];
    overlays: {
      storageKey: string;
      orgSlug: string;
      milestones: { id: string; projectKey: string; dueDate: string }[];
      outlook: string;
    };
  };
  async function calendarProps(searchParams: Promise<object>): Promise<CalendarProps> {
    const el = (await PortfolioContent({ params, searchParams })) as ReactElement;
    const found = findByDisplayName(el, "ProgramCalendar");
    if (!found) throw new Error("ProgramCalendar was not rendered");
    return found.props as CalendarProps;
  }
  const deliverableIds = () =>
    (prisma.deliverable.findMany.mock.calls[0] as unknown as [{ where: { projectId: { in: string[] } } }])[0].where
      .projectId.in;

  it("shows the calendar across the portfolio, and reads none of the overview's registers", async () => {
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: calendar })) as ReactElement;
    expect(findByDisplayName(el, "ProgramCalendar")).not.toBeNull();
    expect(findByDisplayName(el, "PmDashboard")).toBeNull();
    expect((findByDisplayName(el, "ProgramCalendar")!.props as CalendarProps).projectId).toBeUndefined();
    expect(loaders.milestones).toHaveBeenCalledWith("o1", ["p-open", "p-other"]);
    for (const model of ["risk", "blocker", "changeRequest", "goal"] as const) {
      expect(prisma[model].findMany).not.toHaveBeenCalled();
    }
    expect(loaders.kpis).not.toHaveBeenCalled();
    expect(loaders.clins).not.toHaveBeenCalled();
  });

  it("follows the page's project picker: a readable ?project= narrows the calendar and its milestones", async () => {
    signedInWith(PROGRAM_ONLY);
    const props = await calendarProps(calendarFor("OPEN"));
    expect(props.projectId).toBe("p-open");
    expect(loaders.milestones).toHaveBeenCalledWith("o1", ["p-open"]);
  });

  it("files new events under the picked project only when the server's rule says it may", async () => {
    signedInWith(PROGRAM_ONLY);
    canAttach.mockResolvedValueOnce(false);
    const refused = await calendarProps(calendarFor("OPEN"));
    expect(canAttach).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", orgId: "o1" }), "p-open");
    expect(refused).toMatchObject({ projectId: "p-open", projectName: "Open project", canAttach: false });

    canAttach.mockResolvedValueOnce(true);
    expect(await calendarProps(calendarFor("OPEN"))).toMatchObject({ projectId: "p-open", canAttach: true });
  });

  it("control: with no project picked there is nothing to attach to, and the rule is not asked", async () => {
    signedInWith(PROGRAM_ONLY);
    const props = await calendarProps(calendar);
    expect(props.canAttach).toBe(false);
    expect(canAttach).not.toHaveBeenCalled();
  });

  it("ignores ?project= naming a project the viewer may NOT see", async () => {
    signedInWith(PROGRAM_ONLY);
    const props = await calendarProps(calendarFor("SECRET"));
    expect(props.projectId).toBeUndefined();
    expect(loaders.milestones).toHaveBeenCalledWith("o1", ["p-open", "p-other"]);
  });

  it("milestones follow PROJECT_READ: a rule denying it on one project drops that project's", async () => {
    signedInWith(PROGRAM_ONLY, [denyOn("PROJECT_READ", "p-other")]);
    await calendarProps(calendar);
    // The control is the first case above: without the rule, p-other is in.
    expect(loaders.milestones).toHaveBeenCalledWith("o1", ["p-open"]);
  });

  it("milestones carry their project's key, for the link on the chip", async () => {
    loaders.milestones.mockResolvedValueOnce([
      { id: "m1", title: "Exercise A readiness", dueDate: new Date("2027-01-20T00:00:00.000Z"), projectId: "p-open" },
    ] as never);
    signedInWith(PROGRAM_ONLY);
    const props = await calendarProps(calendar);
    expect(props.overlays.milestones).toEqual([
      { id: "m1", title: "Exercise A readiness", dueDate: "2027-01-20T00:00:00.000Z", projectKey: "OPEN" },
    ]);
  });

  // The rule the project tab applies (and the deliverables API): the event
  // form names deliverables only from projects readable under ANALYTICS_READ.
  it("the event form's deliverables come only from projects readable under ANALYTICS_READ", async () => {
    signedInWith(PROGRAM_ONLY, [denyOn("ANALYTICS_READ", "p-other")]);
    await calendarProps(calendar);
    expect(deliverableIds()).toContain("p-open");
    expect(deliverableIds()).not.toContain("p-other");
  });

  it("control: without the rule, that project's deliverables are offered", async () => {
    prisma.deliverable.findMany.mockResolvedValueOnce([{ id: "d1", title: "Program review deck" }] as never);
    signedInWith(PROGRAM_ONLY);
    const props = await calendarProps(calendar);
    expect(deliverableIds()).toContain("p-other");
    expect(props.deliverables).toEqual([{ id: "d1", name: "Program review deck" }]);
  });

  it("without ANALYTICS_READ at all, the form offers no deliverables", async () => {
    // Still allowed in: the page itself asks for one of several permissions.
    signedInWith(Permission.PROJECT_READ | Permission.OKR_READ | Permission.ANALYTICS_READ, [
      { effect: "deny", actions: ["ANALYTICS_READ"], conditions: [] } as unknown as AbacRule,
    ]);
    await calendarProps(calendar);
    expect(deliverableIds()).toEqual([]);
  });

  it("only members still in the org are offered as owners", async () => {
    signedInWith(PROGRAM_ONLY);
    await calendarProps(calendar);
    const where = (prisma.orgMember.findMany.mock.calls[0] as unknown as [{ where: object }])[0].where;
    expect(where).toEqual({ orgId: "o1", removedAt: null });
  });

  it("remembers the toggles per org and per person", async () => {
    signedInWith(PROGRAM_ONLY);
    const props = await calendarProps(calendar);
    expect(props.overlays.storageKey).toBe("cosmos:pm-calendar-overlays:o1:u1");
    expect(props.overlays.orgSlug).toBe("acme");
  });

  it("hands the calendar the viewer's OWN Outlook status, asked for them and no one else", async () => {
    signedInWith(PROGRAM_ONLY);
    expect((await calendarProps(calendar)).overlays.outlook).toBe("not_connected");
    expect(outlookStatus).toHaveBeenCalledWith("o1", "u1");
    // Control: what the status says is what the calendar gets, so a connected
    // viewer is not told to connect.
    vi.clearAllMocks();
    outlookStatus.mockResolvedValueOnce("connected");
    signedInWith(PROGRAM_ONLY);
    expect((await calendarProps(calendar)).overlays.outlook).toBe("connected");
  });

  it("offers New event only with BOARD_UPDATE, which is what the events API asks to create one", async () => {
    signedInWith(PROGRAM_ONLY);
    expect((await calendarProps(calendar)).canCreate).toBe(false);
    vi.clearAllMocks();
    signedInWith(PROGRAM_ONLY | Permission.BOARD_UPDATE);
    expect((await calendarProps(calendar)).canCreate).toBe(true);
  });

  it("the project picker and the views switch both stay on the calendar", async () => {
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: calendarFor("OPEN") })) as ReactElement;
    expect(findByDisplayName(el, "ProjectPicker")?.props).toMatchObject({ view: "calendar", selectedKey: "OPEN" });
    expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ view: "calendar", projectKey: "OPEN" });
  });

  it("without the page's permission: no-access, and nothing loaded", async () => {
    signedInWith(Permission.PROJECT_READ);
    const el = (await PortfolioContent({ params, searchParams: calendar })) as ReactElement;
    expect(findByDisplayName(el, "NoPageAccess")).not.toBeNull();
    expect(findByDisplayName(el, "ProgramCalendar")).toBeNull();
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(loaders.milestones).not.toHaveBeenCalled();
  });

  it("an unknown ?view= is Projects, the default", async () => {
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: Promise.resolve({ view: "gantt" }) })) as ReactElement;
    expect(findByDisplayName(el, "ProjectCards")).not.toBeNull();
    expect(findByDisplayName(el, "PmDashboard")).toBeNull();
    expect(findByDisplayName(el, "ProgramCalendar")).toBeNull();
  });

  describe("on an instance that frames an outside dashboard", () => {
    const URL_SET = "https://pm.example.com/";

    it("is still the built-in calendar, and never moves the reader to another address", async () => {
      process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
      process.env.COSMOS_SITE_ADDRESS = "cosmos.example.net, cosmos.example.com";
      requestHeaders.value = new Headers({ "x-forwarded-host": "cosmos.example.net", "x-forwarded-proto": "https" });
      signedInWith(PROGRAM_ONLY);
      const el = (await PortfolioContent({ params, searchParams: calendar })) as ReactElement;
      expect(redirect).not.toHaveBeenCalled();
      expect(findByDisplayName(el, "ProgramCalendar")).not.toBeNull();
      expect(findByDisplayName(el, "EmbeddedDashboard")).toBeNull();
    });

    it("control: the same request for the overview is moved, and frames the dashboard", async () => {
      process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
      process.env.COSMOS_SITE_ADDRESS = "cosmos.example.net, cosmos.example.com";
      requestHeaders.value = new Headers({ "x-forwarded-host": "cosmos.example.net", "x-forwarded-proto": "https" });
      signedInWith(PROGRAM_ONLY);
      await expect(PortfolioContent({ params, searchParams: noQuery })).rejects.toThrow("redirect");
    });

    it("the framed overview offers the way to the calendar", async () => {
      process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
      signedInWith(PROGRAM_ONLY);
      const el = (await PortfolioContent({ params, searchParams: noQuery })) as ReactElement;
      expect(findByDisplayName(el, "EmbeddedDashboard")).not.toBeNull();
      expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ view: "overview" });
    });
  });
});

// USMCPO-60: four views, Projects by default, and every link and redirect
// through the one builder.
describe("Portfolio — views", () => {
  const URL_SET = "https://pm.example.com/";
  const q = (o: Record<string, string | string[]>) => Promise.resolve(o);

  it("the page's path is /portfolio: without the nav entry's permission, no-access", async () => {
    signedInWith(Permission.PROJECT_READ);
    const el = (await PortfolioContent({ params, searchParams: Promise.resolve({}) })) as ReactElement;
    expect(findByDisplayName(el, "NoPageAccess")).not.toBeNull();
    expect(portfolio.scope).not.toHaveBeenCalled();
  });

  for (const embedded of [false, true]) {
    describe(embedded ? "with the outside dashboard set" : "built in", () => {
      beforeEach(() => {
        if (embedded) process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
      });

      it("a bare /portfolio renders Projects, independently of DEFAULT_VIEW", async () => {
        signedInWith(PROGRAM_ONLY);
        const el = (await PortfolioContent({ params, searchParams: q({}) })) as ReactElement;
        expect(findByDisplayName(el, "ProjectCards")).not.toBeNull();
        expect(findByDisplayName(el, "EmbeddedDashboard")).toBeNull();
        expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ view: "projects" });
        expect(findByDisplayName(el, "ProjectPicker")?.props).toMatchObject({ view: "projects" });
      });

      it("?view=bogus renders Projects", async () => {
        signedInWith(PROGRAM_ONLY);
        const el = (await PortfolioContent({ params, searchParams: q({ view: "bogus" }) })) as ReactElement;
        expect(findByDisplayName(el, "ProjectCards")).not.toBeNull();
      });

      it("?view=people renders People, and its picker stays on People", async () => {
        signedInWith(PROGRAM_ONLY);
        const el = (await PortfolioContent({ params, searchParams: q({ view: "people", project: "OPEN" }) })) as ReactElement;
        expect(findByDisplayName(el, "PeopleView")?.props).toMatchObject({ people: [] });
        expect(findByDisplayName(el, "ProjectPicker")?.props).toMatchObject({ view: "people", selectedKey: "OPEN" });
        expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ view: "people", projectKey: "OPEN" });
        expect(redirect).not.toHaveBeenCalled();
      });
    });
  }

  it("Projects: ?project=A gives one scope, A's, to the loaders", async () => {
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({ params, searchParams: q({ project: "OPEN" }) });
    expect(portfolio.scope).toHaveBeenCalledWith(expect.anything(), "OPEN");
    const scope = await portfolio.scope.mock.results[0]!.value;
    expect(scope.scopeIds).toEqual(["p-open"]);
    expect(portfolio.cards).toHaveBeenCalledWith(expect.anything(), scope, [], expect.any(Date));
  });

  it("the built-in Overview's picker stays on Overview", async () => {
    signedInWith(PROGRAM_ONLY);
    const el = (await PortfolioContent({ params, searchParams: q({ view: "overview" }) })) as ReactElement;
    expect(findByDisplayName(el, "ProjectPicker")?.props).toMatchObject({ view: "overview" });
  });

  it("a repeated ?project= counts as no project, for Projects", async () => {
    signedInWith(PROGRAM_ONLY);
    await PortfolioContent({ params, searchParams: q({ project: ["OPEN", "OTHER"] }) });
    expect(portfolio.scope).toHaveBeenCalledWith(expect.anything(), null);
  });

  describe("the outside dashboard (Overview only)", () => {
    beforeEach(() => {
      process.env.PROGRAM_MANAGEMENT_EMBED_URL = URL_SET;
    });

    it("without ?project= it reads no project", async () => {
      signedInWith(PROGRAM_ONLY);
      const el = (await PortfolioContent({ params, searchParams: q({ view: "overview" }) })) as ReactElement;
      expect(findByDisplayName(el, "EmbeddedDashboard")).not.toBeNull();
      expect(prisma.project.findMany).not.toHaveBeenCalled();
      expect(prisma.project.findFirst).not.toHaveBeenCalled();
      expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ view: "overview", projectKey: null });
    });

    it("keeps a nameable ?project= in the view switch, so Projects -> Overview -> People keeps it", async () => {
      signedInWith(PROGRAM_ONLY);
      const el = (await PortfolioContent({ params, searchParams: q({ view: "overview", project: "OPEN" }) })) as ReactElement;
      expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ view: "overview", projectKey: "OPEN" });
      expect(findByDisplayName(el, "ProjectPicker")).toBeNull();
    });

    it("drops a ?project= the reader may not name", async () => {
      signedInWith(PROGRAM_ONLY);
      const el = (await PortfolioContent({ params, searchParams: q({ view: "overview", project: "SECRET" }) })) as ReactElement;
      expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ projectKey: null });
    });

    it("a repeated ?project= renders the frame and treats project as unselected", async () => {
      signedInWith(PROGRAM_ONLY);
      const el = (await PortfolioContent({ params, searchParams: q({ view: "overview", project: ["OPEN", "OTHER"] }) })) as ReactElement;
      expect(findByDisplayName(el, "EmbeddedDashboard")).not.toBeNull();
      expect(findByDisplayName(el, "PortfolioViews")?.props).toMatchObject({ projectKey: null });
    });

    describe("at an address on another site", () => {
      beforeEach(() => {
        process.env.COSMOS_SITE_ADDRESS = "cosmos.example.net, cosmos.example.com";
        requestHeaders.value = new Headers({ "x-forwarded-host": "cosmos.example.net", "x-forwarded-proto": "https" });
      });

      it("moves to /portfolio?view=overview, keeping the reader's ?project=", async () => {
        signedInWith(PROGRAM_ONLY);
        await expect(PortfolioContent({ params, searchParams: q({ view: "overview", project: "OPEN" }) })).rejects.toThrow("redirect");
        expect(redirect).toHaveBeenCalledWith("https://cosmos.example.com/acme/portfolio?project=OPEN&view=overview");
      });

      it("a repeated ?project= is dropped from the move", async () => {
        signedInWith(PROGRAM_ONLY);
        await expect(
          PortfolioContent({ params, searchParams: q({ view: "overview", project: ["OPEN", "OTHER"] }) }),
        ).rejects.toThrow("redirect");
        expect(redirect).toHaveBeenCalledWith("https://cosmos.example.com/acme/portfolio?view=overview");
      });

      it("Projects and People are built in, and never move the reader", async () => {
        signedInWith(PROGRAM_ONLY);
        for (const view of ["projects", "people"]) {
          await PortfolioContent({ params, searchParams: q({ view }) });
        }
        expect(redirect).not.toHaveBeenCalled();
      });
    });
  });
});
