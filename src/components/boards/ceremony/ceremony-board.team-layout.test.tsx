// @vitest-environment jsdom
//
// USMCPO-58 1b-ii — Planning and Review & Retro with Team layout on (plan §12).
// Active: the ceremony asks for the effective team and its own team select is
// not shown (the header picker decides); a locked board keeps its chip.
// Inactive: today's select and `resolveCeremonyTeam`.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EffectiveTeam } from "@/lib/projects/team-layout";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const BASE_TEAMS = [
  { id: "tA", name: "Alpha", members: [{ userId: "u1", isLead: true }] },
  { id: "tB", name: "Bravo", members: [] as { userId: string; isLead: boolean }[] },
];
const h = vi.hoisted(() => ({ eff: { active: false } as EffectiveTeam, teams: null as unknown[] | null }));

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ orgSlug: "acme" }),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/hooks/use-work-item-realtime", () => ({ useWorkItemRealtime: () => {} }));
vi.mock("@/hooks/use-realtime-events", () => ({ useRealtimeEvents: () => {} }));
vi.mock("@/hooks/use-project-teams", () => ({
  useProjectTeams: () => ({ data: h.teams ?? BASE_TEAMS }),
}));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => h.eff }));
vi.mock("./ceremony-summary", () => ({ CeremonySummary: () => <div>Ceremony summary</div> }));
vi.mock("./item-lists", () => ({ ShippedList: () => null, CarriedList: () => null }));
vi.mock("./retro-columns", () => ({ RetroColumns: () => null }));
vi.mock("./action-items", () => ({ ActionItems: () => null }));
vi.mock("./capacity-panel", () => ({ CapacityPanel: () => null }));

import { CeremonyBoard } from "./ceremony-board";

const SPRINT = {
  id: "s1", number: 1, name: "Sprint 1", status: "ACTIVE", intervalKind: "SPRINT",
  startDate: "2026-10-01T00:00:00.000Z", endDate: "2026-10-14T00:00:00.000Z",
};
const PAYLOAD = {
  sprint: { ...SPRINT, goal: "" },
  increment: null,
  board: { id: "b1", name: "Review", type: "SPRINT_REVIEW", config: null },
  columns: [],
  metrics: {},
  shipped: [],
  carried: { kind: "live", items: [] },
  nextSprint: { name: "Next", startDate: "2026-10-15", endDate: "2026-10-28", planned: false },
  ceremony: null,
};

const ceremonyUrls = () =>
  vi.mocked(fetch).mock.calls.map(([u]) => String(u)).filter((u) => u.includes("/ceremony?"));

beforeEach(() => {
  h.eff = { active: false };
  h.teams = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = url.endsWith("/intervals") ? [SPRINT] : url.includes("/ceremony?") ? PAYLOAD : [];
      return new Response(JSON.stringify({ data: body }), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCeremony(boardTeamId: string | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CeremonyBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" kind="REVIEW" viewerUserId="u1" boardTeamId={boardTeamId} />
    </QueryClientProvider>,
  );
}

describe("CeremonyBoard — Team layout", () => {
  it("active: asks for the effective team and shows no team select", async () => {
    h.eff = { active: true, teamId: "tB", locked: false };
    renderCeremony();
    await screen.findByText("Ceremony summary");
    await waitFor(() => expect(ceremonyUrls().some((u) => u.includes("teamId=tB"))).toBe(true));
    expect(ceremonyUrls().some((u) => u.includes("teamId=tA"))).toBe(false);
    expect(document.getElementById("ceremony-team")).toBeNull();
  });

  it("active with All teams: asks with no team", async () => {
    h.eff = { active: true, teamId: null, locked: false };
    renderCeremony();
    await screen.findByText("Ceremony summary");
    await waitFor(() => expect(ceremonyUrls().length).toBeGreaterThan(0));
    for (const u of ceremonyUrls()) expect(u).not.toContain("teamId=");
  });

  it("active on a locked board: keeps the team chip", async () => {
    h.eff = { active: true, teamId: "tA", locked: true };
    renderCeremony("tA");
    await screen.findByText("Ceremony summary");
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(document.getElementById("ceremony-team")).toBeNull();
  });

  it("CONTROL: inactive shows the select and opens on the team the viewer leads", async () => {
    renderCeremony();
    await screen.findByText("Ceremony summary");
    expect(document.getElementById("ceremony-team")).toBeTruthy();
    await waitFor(() => expect(ceremonyUrls().some((u) => u.includes("teamId=tA"))).toBe(true));
  });
});

// USMCPO-96: with Team layout off, a long team name must not push the header
// past the board edge. The select is capped at 192px (its row can shrink) and
// its tooltip holds the picked team's name.
describe("CeremonyBoard — long team name, Team layout off (USMCPO-96)", () => {
  const LONG = "W".repeat(80);
  it("the Team select is capped, with the name in its tooltip", async () => {
    h.teams = [...BASE_TEAMS, { id: "tL", name: LONG, members: [] }];
    renderCeremony();
    await screen.findByText("Ceremony summary");
    // Re-read each time: the header re-renders while the new team's ceremony loads.
    const sel = () => document.getElementById("ceremony-team") as HTMLSelectElement;
    await waitFor(() => expect(sel()).toHaveAttribute("title", "Alpha"));
    fireEvent.change(sel(), { target: { value: "tL" } });
    await waitFor(() => expect(sel()).toHaveAttribute("title", LONG));
    const select = sel();
    const c = (select.getAttribute("class") ?? "").split(/\s+/);
    expect(c).toEqual(expect.arrayContaining(["min-w-0", "max-w-48"]));
    const row = (select.parentElement!.getAttribute("class") ?? "").split(/\s+/);
    expect(row).toEqual(expect.arrayContaining(["min-w-0", "max-w-full"]));
  });
});

// USMCPO-107: on a team's own board the header shows a team chip, not the
// select. With a long name the chip is capped like the select (192px), can
// shrink, and its text is cut with "…", the full name in its tooltip. Two
// paths reach the chip: Team layout on (locked) and off (board team).
describe("CeremonyBoard — long team name, locked chip (USMCPO-107)", () => {
  const LONG = "W".repeat(80);
  function expectCappedChip() {
    const text = screen.getByText(LONG);
    expect(text).toHaveAttribute("title", LONG);
    expect((text.getAttribute("class") ?? "").split(/\s+/)).toContain("truncate");
    const chip = (text.parentElement!.getAttribute("class") ?? "").split(/\s+/);
    expect(chip).toEqual(expect.arrayContaining(["rounded-full", "min-w-0", "max-w-48"]));
    expect(document.getElementById("ceremony-team")).toBeNull();
  }

  it("Team layout on, locked board: the chip is capped, with the name in its tooltip", async () => {
    h.teams = [...BASE_TEAMS, { id: "tL", name: LONG, members: [] }];
    h.eff = { active: true, teamId: "tL", locked: true };
    renderCeremony("tL");
    await screen.findByText("Ceremony summary");
    expectCappedChip();
  });

  it("Team layout off, board team: the chip is capped, with the name in its tooltip", async () => {
    h.teams = [...BASE_TEAMS, { id: "tL", name: LONG, members: [] }];
    renderCeremony("tL");
    await screen.findByText("Ceremony summary");
    expectCappedChip();
  });
});
