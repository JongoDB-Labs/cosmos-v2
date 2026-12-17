// @vitest-environment jsdom
//
// USMCPO-58 1d — the Sprint board's Stand-up toggle and status line, with the
// REAL KanbanBoard (sprint-board.test.tsx mocks it): the line is S's, the
// state it reports is K's, so the two are tested together.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EffectiveTeam } from "@/lib/projects/team-layout";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

type Sub = { current: { handlers: Record<string, (d: unknown) => void>; options?: { onResync?: () => void } } };

const h = vi.hoisted(() => ({
  teamLayout: true,
  provider: true,
  standup: false,
  listeners: new Set<() => void>(),
  setStandup: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
  writeTabPrefs: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
  subs: new Set<Sub>(),
}));

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/intervals/intervals-workspace", () => ({ IntervalsWorkspace: () => null }));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: () => <button type="button">New work item</button>,
}));
// Team layout: a tiny store, so the toggle's setStandup re-renders the board.
vi.mock("@/components/projects/team-layout-context", async () => {
  const React = await import("react");
  const subscribe = (l: () => void) => {
    h.listeners.add(l);
    return () => h.listeners.delete(l);
  };
  const useStandupState = () => React.useSyncExternalStore(subscribe, () => h.standup);
  return {
    useTeamLayout: () => {
      const standup = useStandupState();
      if (!h.provider || !h.teamLayout) return { teamLayout: false, standup: false, setStandup: () => {}, writeTabPrefs: async () => {} };
      return { teamLayout: true, standup, setStandup: h.setStandup, writeTabPrefs: h.writeTabPrefs };
    },
    useEffectiveTeam: (): EffectiveTeam => (h.provider && h.teamLayout ? { active: true, teamId: null, locked: false } : { active: false }),
  };
});
vi.mock("@/hooks/use-realtime-events", async () => {
  const React = await import("react");
  return {
    useRealtimeEvents: (_o: string, handlers: Sub["current"]["handlers"], options?: Sub["current"]["options"]) => {
      const ref = React.useRef({ handlers, options });
      React.useEffect(() => {
        ref.current = { handlers, options };
      });
      React.useEffect(() => {
        const sub = ref as Sub;
        h.subs.add(sub);
        return () => {
          h.subs.delete(sub);
        };
      }, []);
    },
  };
});

import { SprintBoard } from "./sprint-board";

const SPRINT = { id: "22222222-2222-4222-8222-222222222222", orgId: "o1", projectId: "p1", intervalKind: "SPRINT", number: 1, name: "Sprint 1", goal: "", status: "ACTIVE", startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", parentId: null, report: null };
const COLUMNS = [{ id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" }];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

let cfg: {
  intervals: unknown[];
  items: unknown[];
  holdIntervals?: Promise<void>;
  holdItems?: Promise<void>;
  /** Per stand-up POST, in order. */
  next: ({ status?: number; hold?: Promise<void> } | undefined)[];
};
let standupPosts = 0;

const item = (id: string) => ({
  id, orgId: "o1", projectId: "p1", workItemTypeId: "t1", title: `Item ${id}`, description: "", columnKey: "todo",
  priority: "MEDIUM", assigneeId: null, assignees: [], parentId: null, intervalId: SPRINT.id, ticketNumber: 1, tags: [],
  customFields: {}, archivedAt: null, teamId: null, sortOrder: 0,
});

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/standup")) {
        standupPosts += 1;
        const plan = cfg.next.shift();
        if (plan?.hold) await plan.hold;
        if (plan?.status) return new Response(JSON.stringify({ error: "no" }), { status: plan.status });
        const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
        const items = ids.map((id) => ({ id, changes: [], inProgress: false, movedToDone: false, newComments: 0, blocked: true }));
        return new Response(JSON.stringify({ since: "x", commentsCounted: true, items }), { status: 200 });
      }
      if (url.endsWith("/intervals")) {
        if (cfg.holdIntervals) await cfg.holdIntervals;
        return new Response(JSON.stringify(cfg.intervals), { status: 200 });
      }
      let data: unknown = [];
      if (url.endsWith("/boards/b1")) data = { id: "b1", name: "Sprint", type: "SCRUM", config: {}, columns: COLUMNS };
      else if (url.endsWith("/work-items")) {
        if (cfg.holdItems) await cfg.holdItems;
        data = cfg.items;
      } else if (url.endsWith("/query-language")) data = { enabled: false, canManage: false };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }),
  );
}

function renderBoard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SprintBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" />
    </QueryClientProvider>,
  );
}

const toggle = () => screen.queryByRole("button", { name: "Stand-up" });
const status = () => screen.queryByTestId("standup-status");
const emit = (type: string, data: unknown) =>
  act(() => {
    for (const s of [...h.subs]) s.current.handlers[type]?.(data);
  });
const WAIT = { timeout: 4000 };

beforeEach(() => {
  h.teamLayout = true;
  h.provider = true;
  h.standup = false;
  h.listeners.clear();
  h.subs.clear();
  h.setStandup = vi.fn((v: boolean) => {
    h.standup = v;
    for (const l of h.listeners) l();
  });
  h.writeTabPrefs = vi.fn(async () => {});
  standupPosts = 0;
  cfg = { intervals: [SPRINT], items: [item("w1"), item("w2")], next: [] };
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SprintBoard — Stand-up toggle", () => {
  it("no toggle and no status row without a provider (today's DOM)", async () => {
    h.provider = false;
    renderBoard();
    await screen.findByText("Item w1", undefined, WAIT);
    expect(toggle()).toBeNull();
    expect(status()).toBeNull();
  });

  it("no toggle with Team layout off", async () => {
    h.teamLayout = false;
    renderBoard();
    await screen.findByText("Item w1", undefined, WAIT);
    expect(toggle()).toBeNull();
  });

  it("no toggle on the sprint-bar skeleton", async () => {
    const held = deferred();
    cfg.holdIntervals = held.promise;
    renderBoard();
    await new Promise((r) => setTimeout(r, 50));
    expect(toggle()).toBeNull();
    held.resolve();
    expect(await screen.findByRole("button", { name: "Stand-up" }, WAIT)).toBeTruthy();
  });

  it("in both sprint-bar branches: with sprints, and with none", async () => {
    renderBoard();
    expect(await screen.findByRole("button", { name: "Stand-up" }, WAIT)).toBeTruthy();
    cleanup();
    cfg.intervals = [];
    renderBoard();
    await screen.findByText(/No active sprint/, undefined, WAIT);
    expect(toggle()).toBeTruthy();
  });

  it("a click sets and saves once each; Enter and Space toggle too", async () => {
    const user = userEvent.setup();
    renderBoard();
    const button = await screen.findByRole("button", { name: "Stand-up" }, WAIT);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await user.click(button);
    expect(h.setStandup).toHaveBeenCalledTimes(1);
    expect(h.setStandup).toHaveBeenCalledWith(true);
    expect(h.writeTabPrefs).toHaveBeenCalledTimes(1);
    expect(h.writeTabPrefs).toHaveBeenCalledWith({ standup: true });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.focus();
    await user.keyboard("{Enter}");
    expect(h.setStandup).toHaveBeenLastCalledWith(false);
    await user.keyboard(" ");
    expect(h.setStandup).toHaveBeenLastCalledWith(true);
    expect(h.writeTabPrefs).toHaveBeenCalledTimes(3);
  });
});

describe("SprintBoard — status line", () => {
  it("is in the DOM and empty while the board loads; then announces on and off", async () => {
    const held = deferred();
    cfg.holdItems = held.promise;
    renderBoard();
    const button = await screen.findByRole("button", { name: "Stand-up" }, WAIT);
    expect(status()).toBeTruthy();
    expect(status()!.textContent).toBe("");
    held.resolve();
    await screen.findByText("Item w1", undefined, WAIT);
    fireEvent.click(button);
    expect(status()!.textContent).toBe("Stand-up on: grouped by person");
    fireEvent.click(button);
    expect(status()!.textContent).toBe("Stand-up off");
  });

  it("2001 cards: empty before the cap text; then filtered to 10, the cap text gives way to \"Stand-up changes loaded\"", async () => {
    h.standup = true;
    cfg.items = Array.from({ length: 2001 }, (_, i) => ({ ...item(`n${String(i).padStart(4, "0")}`), title: i < 10 ? `Keep ${i}` : `Item ${i}` }));
    const held = deferred();
    cfg.holdItems = held.promise;
    renderBoard();
    await screen.findByRole("button", { name: "Stand-up" }, WAIT);
    expect(status()).toBeTruthy();
    expect(status()!.textContent).toBe("");
    held.resolve();
    await waitFor(() => expect(status()!.textContent).toBe("Too many items for stand-up. Pick a sprint or a filter."), { timeout: 20000 });
    expect(standupPosts).toBe(0);
    fireEvent.change(screen.getByPlaceholderText("Search tickets..."), { target: { value: "Keep" } });
    await waitFor(() => expect(status()!.textContent).toBe("Stand-up changes loaded"), { timeout: 20000 });
    expect(standupPosts).toBe(1);
    expect(screen.getAllByText("Blocked").length).toBe(10);
  }, 60000);
});

describe("SprintBoard — Retry", () => {
  async function errored() {
    h.standup = true;
    renderBoard();
    await waitFor(() => expect(standupPosts).toBe(1), WAIT);
    cfg.next.push({ status: 403 });
    emit("work-item.updated", { projectId: "p1" });
    const retry = await screen.findByRole("button", { name: "Retry stand-up" }, WAIT);
    expect(status()!.textContent).toBe("Couldn't load stand-up changes");
    return retry;
  }

  it("keyboard: focus stays while held; on success it moves to the toggle and the line says loaded", async () => {
    const user = userEvent.setup();
    const retry = await errored();
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    retry.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(retry.textContent).toBe("Retrying…"), WAIT);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    held.resolve();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry stand-up" })).toBeNull(), WAIT);
    expect(document.activeElement).toBe(toggle());
    expect(status()!.textContent).toBe("Stand-up changes loaded");
  });

  it("keyboard: a second failure keeps focus on Retry", async () => {
    const user = userEvent.setup();
    const retry = await errored();
    cfg.next.push({ status: 403 });
    retry.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(standupPosts).toBe(3), WAIT);
    await waitFor(() => expect(retry.textContent).toBe("Retry"), WAIT);
    expect(screen.getByRole("button", { name: "Retry stand-up" })).toBe(retry);
    expect(document.activeElement).toBe(retry);
  });

  it("an event refresh that succeeds first also moves focus from Retry to the toggle", async () => {
    const retry = await errored();
    retry.focus();
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry stand-up" })).toBeNull(), WAIT);
    expect(document.activeElement).toBe(toggle());
  });

  it("a click while focus is elsewhere moves no focus", async () => {
    const retry = await errored();
    const search = screen.getByPlaceholderText("Search tickets...");
    search.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry stand-up" })).toBeNull(), WAIT);
    expect(document.activeElement).toBe(search);
  });
});
