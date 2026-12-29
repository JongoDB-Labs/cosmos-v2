// @vitest-environment jsdom
//
// USMCPO-109 B2, the wiring: the Kanban hands its sprint and the project's
// Team layout switch to the board query, so a Team layout board scoped to one
// sprint says "Showing <sprint>" and a classic one keeps today's line. The
// cases are in shared/board-query-bar.test.tsx. Harness from
// kanban-board.pi-scope.test.tsx.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

if (!("EventSource" in globalThis)) {
  globalThis.EventSource = class {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  } as unknown as typeof EventSource;
}

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

import { KanbanBoard } from "./kanban-board";
import { LayoutBoardProvider, TeamLayoutProvider } from "@/components/projects/team-layout-context";
import { EMPTY_TEAM_LAYOUT_PREFS } from "@/lib/projects/team-layout";

const PI = "11111111-1111-4111-8111-111111111111";
const SPRINT = "22222222-2222-4222-8222-222222222222";
const interval = (id: string, name: string, intervalKind: string, parentId: string | null, number: number) => ({
  id, orgId: "o1", projectId: "p1", intervalKind, number, name, goal: "", status: "ACTIVE",
  startDate: "2026-10-01T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", parentId, report: null,
});
const INTERVALS = [interval(PI, "PI 9", "PROGRAM_INCREMENT", null, 9), interval(SPRINT, "PI 9 Sprint A", "SPRINT", PI, 10)];

const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };

/** Answers like the server. `/intervals` waits for `release()` when held. */
function installFetch(opts: { holdIntervals?: boolean } = {}) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      let body: unknown = [];
      if (url.endsWith("/boards/b1")) body = { id: "b1", name: "Sprint board", type: "SCRUM", config: {}, columns: [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }] };
      else if (url.endsWith("/query-language")) body = { enabled: true, canManage: false };
      else if (url.endsWith("/cql/schema")) body = SCHEMA;
      else if (url.endsWith("/cql/validate")) body = { valid: true, diagnostics: [] };
      else if (url.endsWith("/cql/predicate")) body = { where: {} };
      else if (url.endsWith("/intervals")) {
        if (opts.holdIntervals) await held;
        body = INTERVALS;
      }
      return new Response(JSON.stringify({ data: body }), { status: 200 });
    }),
  );
  return { release };
}

function renderKanban(teamLayout: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TeamLayoutProvider teamLayout={teamLayout} orgId="o1" projectId="p1" teams={[]} initialPrefs={EMPTY_TEAM_LAYOUT_PREFS}>
        <LayoutBoardProvider boardType="SCRUM" boardTeamId={null}>
          <KanbanBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" initialIntervalId={SPRINT} />
        </LayoutBoardProvider>
      </TeamLayoutProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("KanbanBoard: a sprint scope in the query bar (USMCPO-109 B2)", () => {
  it("Team layout: 'Showing <sprint>' with a Query button", async () => {
    installFetch();
    renderKanban(true);
    const line = await screen.findByText((_, el) => el?.tagName === "P" && el.textContent === "Showing PI 9 Sprint A");
    expect(line).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show this board's query" })).toBeTruthy();
    expect(screen.queryByText(/This board shows/)).toBeNull();
  });

  it("classic: today's 'This board shows' line", async () => {
    installFetch();
    renderKanban(false);
    expect(await screen.findByText('sprint = "PI 9 Sprint A"')).toBeTruthy();
    expect(screen.getByText(/This board shows/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show this board's query" })).toBeNull();
  });
});
