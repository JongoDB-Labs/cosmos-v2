// @vitest-environment jsdom
//
// USMCPO-58 1c, pass/fail 1: with Team layout off (or no provider, or on a
// PORTFOLIO / PROGRAM board) the Dashboard renders exactly as before 1c. These
// snapshots were written against the 1c base, before DashboardView changed,
// and must still match after. One planned change since: USMCPO-109 B1 adds the
// `board-end-room` class on the PORTFOLIO / PROGRAM entries (Team layout is on
// there); the "none" and "off" entries are untouched. USMCPO-117 H swaps the
// assignee filter's dark fill classes (`dark:bg-input/30`,
// `dark:hover:bg-input/50`) for the `--input-fill` tokens, and B drops the fade
// on the work-type "(n done)".
//
// Deterministic by construction: UTC, a frozen Date, every chart mocked
// (including the dynamic ResponsiveContainer the delivery panels use), no
// retries, and React's generated ids normalised.
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const tz = vi.hoisted(() => {
  const was = process.env.TZ;
  process.env.TZ = "UTC";
  return was;
});
afterAll(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "acme" }),
  usePathname: () => "/acme/projects/ACME/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("react-grid-layout", () => ({
  GridLayout: ({ children, layout }: { children?: ReactNode; layout?: unknown }) => (
    <div data-testid="grid" data-layout={JSON.stringify(layout ?? null)}>
      {children}
    </div>
  ),
  verticalCompactor: () => [],
  noCompactor: () => [],
}));
vi.mock("@/components/work-items/card-detail-sheet", () => ({ CardDetailSheet: () => null }));
vi.mock("@/components/charts/lazy-recharts", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  ResponsiveContainer: () => <div data-testid="responsive-container" />,
}));
const { chartMock } = vi.hoisted(() => ({
  chartMock:
    (name: string) =>
    ({ data, max }: { data: unknown; max?: number }) => (
      <div data-testid={`chart-${name}`} data-chart={JSON.stringify(data)} data-max={max ?? ""} />
    ),
}));
vi.mock("./widgets/status-chart", () => ({ StatusChart: chartMock("status") }));
vi.mock("./widgets/priority-chart", () => ({ PriorityChart: chartMock("priority") }));
vi.mock("./widgets/workload-chart", () => ({ WorkloadChart: chartMock("workload") }));
vi.mock("./widgets/burndown-chart", () => ({ BurndownChart: chartMock("burndown") }));

import { DashboardView } from "./dashboard-view";
import { LayoutBoardProvider, TeamLayoutProvider } from "@/components/projects/team-layout-context";
import { EMPTY_TEAM_LAYOUT_PREFS } from "@/lib/projects/team-layout";
import {
  FROZEN_NOW,
  TEAMS,
  defaultReplies,
  mkBoard,
  normaliseIds,
  replyFor,
  type FixtureReplies,
} from "./__tests__/by-team-fixture";

const SAVED = {
  widgets: [
    { id: "w-counter", type: "counter", config: { title: "Open work", metric: "total" }, layout: { x: 0, y: 0, w: 3, h: 2 } },
    { id: "w-vel", type: "software.velocity", config: { title: "Velocity" }, layout: { x: 3, y: 0, w: 6, h: 4 } },
  ],
};

let replies: FixtureReplies;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROZEN_NOW);
  replies = defaultReplies();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(replyFor(String(url), replies)), { status: 200 })),
  );
});

type Wrap = "none" | "off" | "PORTFOLIO" | "PROGRAM";

function wrap(kind: Wrap, child: ReactNode) {
  if (kind === "none") return child;
  return (
    <TeamLayoutProvider
      teamLayout={kind !== "off"}
      orgId="o1"
      projectId="p1"
      teams={TEAMS.map(({ id, name }) => ({ id, name }))}
      initialPrefs={{ ...EMPTY_TEAM_LAYOUT_PREFS, teamId: "tA" }}
    >
      <LayoutBoardProvider boardType={kind === "off" ? "DASHBOARD" : kind} boardTeamId={null}>
        {child}
      </LayoutBoardProvider>
    </TeamLayoutProvider>
  );
}

async function settle(qc: QueryClient) {
  await waitFor(() => expect(qc.isFetching()).toBe(0));
}

async function snapshots(kind: Wrap, saved: boolean): Promise<Record<string, string>> {
  if (saved) replies.board = mkBoard({ config: SAVED });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={qc}>
      {wrap(kind, <DashboardView orgId="o1" projectId="p1" projectKey="ACME" boardId="b1" />)}
    </QueryClientProvider>,
  );
  const out: Record<string, string> = {};
  if (saved) await screen.findAllByText("Open work");
  else await screen.findAllByText("Overview");
  await settle(qc);
  out.current = normaliseIds(container.innerHTML);

  fireEvent.click(screen.getByRole("tab", { name: "Across time" }));
  await screen.findByRole("heading", { name: "Commitment and scope change" });
  await screen.findByText("Velocity by sprint");
  await settle(qc);
  out.sprint = normaliseIds(container.innerHTML);

  fireEvent.click(screen.getByRole("tab", { name: "By increment" }));
  await screen.findByRole("heading", { name: "PI One" });
  await screen.findByRole("heading", { name: "PI One objectives" });
  await settle(qc);
  out.pi = normaliseIds(container.innerHTML);
  return out;
}

describe("Dashboard with no team step renders as before 1c", () => {
  for (const kind of ["none", "off", "PORTFOLIO", "PROGRAM"] as const) {
    for (const saved of [false, true]) {
      it(`${kind} / ${saved ? "saved widgets" : "stock board"}`, async () => {
        const out = await snapshots(kind, saved);
        expect(out.current).not.toContain("Team view");
        expect(out.sprint).not.toContain("scope-tag");
        expect(out.current).toMatchSnapshot("current sprint");
        expect(out.sprint).toMatchSnapshot("across time, by sprint");
        expect(out.pi).toMatchSnapshot("across time, by increment");
      });
    }
  }
});
