// @vitest-environment jsdom
//
// USMCPO-58 1d — the Sprint Kanban in stand-up mode (plan §3).
//
// Lanes by person without touching the stored swimlane; the summary for the
// cards drawn; one fetch group in flight per board plus one trailing refresh;
// no old markers after an error or a switch-off; the date rollover; and a
// board with stand-up off that asks for nothing.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";
import type { EffectiveTeam } from "@/lib/projects/team-layout";
import { lastWorkingDayStart, type StandupItem } from "@/lib/boards/standup";
import type { StandupStatus } from "./kanban-board";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

type Sub = { current: { handlers: Record<string, (d: unknown) => void>; options?: { onResync?: () => void } } };

const h = vi.hoisted(() => ({
  eff: { active: true, teamId: null, locked: false } as EffectiveTeam,
  search: "",
  replace: vi.fn(),
  subs: new Set<Sub>(),
}));

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: h.replace, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/components/projects/team-layout-context", () => ({ useEffectiveTeam: () => h.eff, useTeamLayout: () => ({ teamLayout: false }) }));
vi.mock("@/components/boards/shared/new-work-item-button", () => ({
  NewWorkItemButton: () => <button type="button">New work item</button>,
}));
// The live stream: every subscriber of the mounted tree, so a test can emit.
vi.mock("@/hooks/use-realtime-events", async () => {
  const React = await import("react");
  return {
    useRealtimeEvents: (_orgId: string, handlers: Sub["current"]["handlers"], options?: Sub["current"]["options"]) => {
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

import { KanbanBoard } from "./kanban-board";

const SPRINT = "22222222-2222-4222-8222-222222222222";
const OTHER_SPRINT = "33333333-3333-4333-8333-333333333333";
const SCHEMA = { version: 1, fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })), customFields: [], functions: FUNCTIONS };
const COLUMNS = [
  { id: "c1", key: "todo", name: "To do", sortOrder: 0, category: "TODO" },
  { id: "c2", key: "in-progress", name: "In progress", sortOrder: 1, category: "IN_PROGRESS" },
  { id: "c3", key: "done", name: "Done", sortOrder: 2, category: "DONE" },
];
const MEMBERS = [
  { id: "m1", userId: "uA", user: { id: "uA", displayName: "Ann" } },
  { id: "m2", userId: "uB", user: { id: "uB", displayName: "Ben" } },
];
const TEAMS = [
  { id: "tA", name: "Alpha", members: [{ userId: "uA" }] },
  { id: "tB", name: "Bravo", members: [{ userId: "uB" }] },
];

function item(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, orgId: "o1", projectId: "p1", workItemTypeId: "t1", title: `Item ${id}`, description: "",
    columnKey: "todo", priority: "MEDIUM", assigneeId: null, assignees: [], parentId: null, intervalId: SPRINT,
    ticketNumber: 1, tags: [], customFields: {}, archivedAt: null, teamId: null, sortOrder: 0,
    ...extra,
  };
}

/** A promise with its resolver: a response a test holds, then releases. */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

interface StandupCall {
  ids: string[];
  since: string;
  signal: AbortSignal | null | undefined;
  aborted: boolean;
  done: boolean;
  startedAt: number;
}

interface Cfg {
  items: ReturnType<typeof item>[];
  cql: boolean;
  /** Whole-board reads that wait for these before answering. */
  hold: Partial<Record<"intervals" | "teams" | "flag", Promise<void>>>;
  teamsFail: boolean;
  itemsStatus: number;
  links: { sourceItemId: string; targetItemId: string; type: string }[];
  /** The stand-up answer: entries by id (missing → all false). */
  summary: Map<string, Partial<StandupItem>>;
  /** Every stand-up POST answers after this long (abortable). */
  holdMs: number;
  /** Hold a POST whose ids match. */
  holdWhen?: (ids: string[]) => Promise<void> | undefined;
  /** Per stand-up POST, in order: hold it, or answer with a status. */
  next: ({ hold?: Promise<void>; status?: number; headers?: Record<string, string> } | undefined)[];
}

let cfg: Cfg;
let log: { url: string; method: string }[];
let standupCalls: StandupCall[];

const entry = (id: string, p: Partial<StandupItem> = {}): StandupItem => ({
  id, changes: [], inProgress: false, movedToDone: false, newComments: 0, blocked: false, ...p,
});

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      log.push({ url, method });
      if (url.endsWith("/standup") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { ids: string[]; since: string };
        const call: StandupCall = { ids: body.ids, since: body.since, signal: init?.signal, aborted: false, done: false, startedAt: Date.now() };
        init?.signal?.addEventListener("abort", () => (call.aborted = true));
        standupCalls.push(call);
        const plan = cfg.next.shift();
        try {
          if (cfg.holdMs) {
            await Promise.race([
              new Promise((r) => setTimeout(r, cfg.holdMs)),
              new Promise((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))),
            ]);
          }
          const when = cfg.holdWhen?.(body.ids);
          if (when) {
            await Promise.race([
              when,
              new Promise((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))),
            ]);
          }
          if (plan?.hold) {
            await Promise.race([
              plan.hold,
              new Promise((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))),
            ]);
          }
          if (plan?.status && plan.status !== 200) {
            return new Response(JSON.stringify({ code: "forbidden", error: "no" }), { status: plan.status, headers: plan.headers });
          }
          const items = body.ids.map((id) => entry(id, cfg.summary.get(id)));
          return new Response(JSON.stringify({ since: body.since, commentsCounted: true, items }), { status: 200 });
        } finally {
          call.done = true;
        }
      }
      let data: unknown = [];
      if (url.endsWith("/boards/b1")) data = { id: "b1", name: "Sprint board", type: "SCRUM", config: {}, columns: COLUMNS };
      else if (url.endsWith("/work-items")) {
        if (cfg.itemsStatus !== 200) return new Response(JSON.stringify({ error: "no" }), { status: cfg.itemsStatus });
        data = cfg.items;
      } else if (url.endsWith("/members")) data = MEMBERS;
      else if (url.endsWith("/work-item-links")) data = cfg.links;
      else if (url.endsWith("/teams")) {
        if (cfg.hold.teams) await cfg.hold.teams;
        if (cfg.teamsFail) return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
        data = TEAMS;
      } else if (url.endsWith("/intervals")) {
        if (cfg.hold.intervals) await cfg.hold.intervals;
        data = [{ id: SPRINT, orgId: "o1", projectId: "p1", intervalKind: "SPRINT", number: 1, name: "Sprint 1", goal: "", status: "ACTIVE", startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", parentId: null, report: null }];
      } else if (url.endsWith("/query-language")) {
        if (cfg.hold.flag) await cfg.hold.flag;
        data = { enabled: cfg.cql, canManage: false };
      } else if (url.endsWith("/cql/schema")) data = SCHEMA;
      else if (url.endsWith("/cql/validate")) data = { valid: true, diagnostics: [] };
      else if (url.endsWith("/cql/predicate")) data = { where: {} };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }),
  );
}

function renderKanban(opts: { standupMode?: boolean; qc?: QueryClient; onStandupStatus?: (s: StandupStatus) => void } = {}) {
  const qc = opts.qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let mode = "standupMode" in opts ? opts.standupMode : true;
  const onStandupStatus = opts.onStandupStatus ?? vi.fn();
  const ui = () => (
    <QueryClientProvider client={qc}>
      <KanbanBoard
        orgId="o1"
        projectId="p1"
        projectKey="P1"
        boardId="b1"
        initialIntervalId={SPRINT}
        standupMode={mode}
        onStandupStatus={onStandupStatus}
      />
    </QueryClientProvider>
  );
  const r = render(ui());
  return {
    ...r,
    qc,
    onStandupStatus,
    setMode: (m: boolean | undefined) => {
      mode = m;
      r.rerender(ui());
    },
  };
}

const emit = (type: string, data: unknown) => act(() => {
  for (const s of [...h.subs]) s.current.handlers[type]?.(data);
});
const resync = () => act(() => {
  for (const s of [...h.subs]) s.current.options?.onResync?.();
});
const card = (id: string) => screen.getByTestId(`kanban-card-${id}`);
const lane = (name: string) => screen.getByRole("heading", { name, level: 2 }).closest("section") as HTMLElement;
const rowText = (name: string) => within(lane(name)).queryByTestId("standup-row-counts")?.textContent ?? null;
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const posts = () => standupCalls.length;
const linksReads = () => log.filter((l) => l.url.endsWith("/work-item-links")).length;
const kinds = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls.map(([s]) => (s as StandupStatus).kind);
const WAIT = { timeout: 4000 };

beforeEach(() => {
  window.history.replaceState(null, "", "/acme/projects/P1/boards/b1"); // the mocked usePathname
  h.eff = { active: true, teamId: null, locked: false };
  h.search = "";
  h.replace.mockClear();
  h.subs.clear();
  log = [];
  standupCalls = [];
  cfg = {
    items: [
      item("w1", { assigneeId: "uA", columnKey: "in-progress" }),
      item("w2", { assigneeId: "uA" }),
      item("w3", { assigneeId: "uB", columnKey: "done" }),
      item("w4"),
    ],
    cql: false,
    hold: {},
    teamsFail: false,
    itemsStatus: 200,
    links: [],
    summary: new Map(),
    holdMs: 0,
    next: [],
  };
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ─── Grouping ──────────────────────────────────────────────────────────────

describe("grouping", () => {
  it("lanes by assignee while the stored swimlane is priority; the control is locked with its note", async () => {
    h.search = "lane=priority";
    renderKanban();
    expect(await screen.findByRole("heading", { name: "Ann", level: 2 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ben", level: 2 })).toBeTruthy();
    // "Unassigned" last.
    const lanes = screen.getAllByRole("heading", { level: 2 }).map((e) => e.textContent);
    expect(lanes.indexOf("Unassigned")).toBe(lanes.length - 1);
    const trigger = screen.getByRole("combobox", { name: "Group into swimlanes" });
    expect(trigger.hasAttribute("disabled") || trigger.getAttribute("aria-disabled") === "true" || trigger.hasAttribute("data-disabled")).toBe(true);
    const note = screen.getByText("Grouped by person for stand-up");
    expect(trigger.getAttribute("aria-describedby")).toBe(note.id);
    expect(trigger.textContent).toContain("Assignee");
  });

  it("CQL mode: the same lock on the query bar's swimlane", async () => {
    cfg.cql = true;
    h.search = "lane=priority";
    renderKanban();
    expect(await screen.findByRole("heading", { name: "Ann", level: 2 }, WAIT)).toBeTruthy();
    const trigger = screen.getByRole("combobox", { name: "Group into swimlanes" });
    expect(trigger.textContent).toContain("Assignee");
    expect(screen.getByText("Grouped by person for stand-up")).toBeTruthy();
  });

  it("a FilterBar change keeps lane=priority; turning stand-up off shows priority lanes again", async () => {
    h.search = "lane=priority";
    const r = renderKanban();
    await screen.findByRole("heading", { name: "Ann", level: 2 });
    fireEvent.change(screen.getByPlaceholderText("Search tickets..."), { target: { value: "Item" } });
    await waitFor(() => expect(h.replace).toHaveBeenCalled());
    for (const [url] of h.replace.mock.calls) expect(String(url)).toContain("lane=priority");
    r.setMode(false);
    expect(await screen.findByRole("heading", { name: "Medium", level: 2 })).toBeTruthy();
    expect(screen.queryByText("Grouped by person for stand-up")).toBeNull();
  });
});

// ─── Which ids, and the counts ─────────────────────────────────────────────

describe("ids and counts", () => {
  it("sends the drawn cards only: an item with no column on this board is not sent and not counted", async () => {
    cfg.items.push(item("w5", { assigneeId: "uA", columnKey: "review" }));
    cfg.summary.set("w1", { inProgress: true, blocked: true });
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    expect([...standupCalls[0].ids].sort()).toEqual(["w1", "w2", "w3", "w4"]);
    await waitFor(() => expect(rowText("Ann")).toMatch(/^1 in progress · 0 done since \S+ · 1 blocked$/), WAIT);
  });

  it("a settled lane whose items have no column: no request, and 0 · 0 · 0 without a spinner", async () => {
    cfg.items = [item("w5", { assigneeId: "uA", columnKey: "review" })];
    renderKanban();
    await waitFor(() => expect(rowText("Ann")).toMatch(/^0 in progress · 0 done since \S+ · 0 blocked$/), WAIT);
    expect(within(lane("Ann")).queryByTestId("standup-row-loading")).toBeNull();
    await sleep(700);
    expect(posts()).toBe(0);
  });

  it("an empty sprint sends no request", async () => {
    cfg.items = [item("x1", { intervalId: OTHER_SPRINT, assigneeId: "uA" })];
    renderKanban();
    await screen.findByText("No items match the current filters.");
    await sleep(700);
    expect(posts()).toBe(0);
  });

  it("row counts and chips follow the summary; done and blocked counts equal the chips in the lane", async () => {
    cfg.items = [
      item("w1", { assigneeId: "uA", columnKey: "in-progress" }),
      item("w2", { assigneeId: "uA", columnKey: "done" }),
      item("w3", { assigneeId: "uA" }),
      item("w4", { assigneeId: "uB" }),
    ];
    cfg.summary.set("w1", { inProgress: true, changes: ["status", "assignee", "sprint"], newComments: 2, blocked: true });
    cfg.summary.set("w2", { movedToDone: true, changes: ["status"], newComments: 1 });
    cfg.summary.set("w3", { blocked: true });
    const r = renderKanban();
    await waitFor(() => expect(rowText("Ann")).not.toBeNull(), WAIT);
    const day = lastWorkingDayStart(new Date()).toLocaleDateString(undefined, { weekday: "short" });
    expect(rowText("Ann")).toBe(`1 in progress · 1 done since ${day} · 2 blocked`);
    expect(rowText("Ben")).toBe(`0 in progress · 0 done since ${day} · 0 blocked`);
    const w1 = within(card("w1"));
    for (const t of ["Status moved", "Reassigned", "Sprint changed", "2 new comments", "Blocked"]) expect(w1.getByText(t)).toBeTruthy();
    expect(within(card("w2")).getByText(`Done since ${day}`)).toBeTruthy();
    expect(within(card("w2")).getByText("1 new comment")).toBeTruthy();
    expect(within(card("w4")).queryByTestId("standup-markers")).toBeNull();
    const annLane = within(lane("Ann"));
    expect(annLane.getAllByText("Blocked")).toHaveLength(2);
    expect(annLane.getAllByText(`Done since ${day}`)).toHaveLength(1);
    expect(kinds(r.onStandupStatus)).toContain("loaded");
  });

  it("the ids follow the team step, in both filter modes, and a team change sends the new set", async () => {
    for (const cql of [false, true]) {
      cfg.cql = cql;
      cfg.items = [
        item("a1", { teamId: "tA", columnKey: "todo" }),
        item("a2", { assigneeId: "uA" }),
        item("b1", { teamId: "tB" }), // another team, a board column
        item("a3", { teamId: "tA", intervalId: OTHER_SPRINT }), // the team, another sprint
      ];
      h.eff = { active: true, teamId: "tA", locked: false };
      standupCalls = [];
      const r = renderKanban();
      await waitFor(() => expect(posts()).toBe(1), WAIT);
      // The query-language mock's predicate keeps every row, so the sprint
      // scope is checked in the FilterBar mode only; the team step in both.
      expect([...standupCalls[0].ids].sort()).toEqual(cql ? ["a1", "a2", "a3"] : ["a1", "a2"]);
      h.eff = { active: true, teamId: "tB", locked: false };
      r.rerender(
        <QueryClientProvider client={r.qc}>
          <KanbanBoard orgId="o1" projectId="p1" projectKey="P1" boardId="b1" initialIntervalId={SPRINT} standupMode onStandupStatus={r.onStandupStatus} />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(posts()).toBe(2), WAIT);
      expect(standupCalls[1].ids).toEqual(["b1"]);
      cleanup();
      h.subs.clear();
    }
  });

  it("a card that arrives keeps the other cards' chips while the new set loads", async () => {
    cfg.summary.set("w1", { blocked: true });
    renderKanban();
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
    const held = deferred();
    cfg.holdWhen = (ids) => (ids.includes("w9") ? held.promise : undefined);
    cfg.items = [...cfg.items, item("w9", { assigneeId: "uA" })];
    emit("work-item.created", { id: "w9", projectId: "p1" });
    await waitFor(() => expect(screen.queryByTestId("kanban-card-w9")).toBeTruthy(), WAIT);
    await waitFor(() => expect(standupCalls.some((c) => c.ids.includes("w9"))).toBe(true), WAIT);
    // While it is held: the old card keeps its chip; Ann's row waits for w9.
    expect(within(card("w1")).getByText("Blocked")).toBeTruthy();
    expect(within(lane("Ann")).getByTestId("standup-row-loading")).toBeTruthy();
    expect(within(lane("Ben")).getByTestId("standup-row-counts")).toBeTruthy();
    held.resolve();
    await waitFor(() => expect(within(lane("Ann")).getByTestId("standup-row-counts")).toBeTruthy(), WAIT);
  });
});

// ─── Refresh ───────────────────────────────────────────────────────────────

describe("refresh", () => {
  it("any work-item event of this project refetches the same ids; another project's does not", async () => {
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    const ids = [...standupCalls[0].ids].sort();
    let n = 1;
    for (const payload of [{ id: "w1", projectId: "p1" }, { ids: ["w1", "w2"], projectId: "p1" }, { projectId: "p1" }]) {
      cfg.summary.set("w2", { blocked: n % 2 === 1 });
      emit("work-item.updated", payload);
      n += 1;
      await waitFor(() => expect(posts()).toBe(n), WAIT);
      expect([...standupCalls[n - 1].ids].sort()).toEqual(ids);
      await waitFor(() => expect(!!within(card("w2")).queryByText("Blocked")).toBe(n % 2 === 0), WAIT);
    }
    emit("work-item.updated", { id: "zz", projectId: "p9" });
    await sleep(700);
    expect(posts()).toBe(n);
  });

  it("a link event refetches the summary and the board's links (Blocked filter follows)", async () => {
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    for (const type of ["work-item-link.created", "work-item-link.deleted"]) {
      const before = { posts: posts(), links: linksReads() };
      emit(type, { projectId: "p1" });
      await waitFor(() => expect(posts()).toBe(before.posts + 1), WAIT);
      await waitFor(() => expect(linksReads()).toBe(before.links + 1), WAIT);
    }
  });

  it("resync: the summary refetches, and the board refreshes once, not twice", async () => {
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    const boardReads = () => log.filter((l) => l.url.endsWith("/boards/b1")).length;
    const before = boardReads();
    resync();
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    await sleep(600);
    expect(boardReads() - before).toBe(1);
  });
});

// ─── Errors ────────────────────────────────────────────────────────────────

describe("errors", () => {
  it("a 403 after a good load hides every marker and count; Retry refetches", async () => {
    cfg.summary.set("w1", { blocked: true });
    const r = renderKanban();
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
    cfg.next.push({ status: 403 });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(within(card("w1")).queryByText("Blocked")).toBeNull(), WAIT);
    expect(within(lane("Ann")).queryByTestId("standup-row-counts")).toBeNull();
    expect(within(lane("Ann")).queryByTestId("standup-row-loading")).toBeNull();
    await waitFor(() => expect(kinds(r.onStandupStatus).at(-1)).toBe("error"));
    const { retry } = (r.onStandupStatus as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as StandupStatus;
    act(() => retry!());
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
    expect(kinds(r.onStandupStatus).at(-1)).toBe("loaded");
  });

  it("a refused batch hides the markers at once, while its sibling batch still runs", async () => {
    cfg.items = Array.from({ length: 1000 }, (_, i) => item(`n${String(i).padStart(4, "0")}`, { assigneeId: "uA" }));
    cfg.summary.set("n0000", { blocked: true });
    renderKanban();
    await waitFor(() => expect(within(card("n0000")).getByText("Blocked")).toBeTruthy(), { timeout: 15000 });
    const held = deferred();
    cfg.next.push({ status: 403 }, { hold: held.promise });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(within(card("n0000")).queryByText("Blocked")).toBeNull(), WAIT);
    expect(standupCalls.at(-1)!.done).toBe(false);
    held.resolve();
  }, 30000);

  it("Retry after the local date changed sends exactly one POST, with the new since", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 10)); // Tuesday
    const r = renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    expect(standupCalls[0].since).toBe(new Date(2026, 11, 14).toISOString());
    cfg.next.push({ status: 500 });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(kinds(r.onStandupStatus).at(-1)).toBe("error"), WAIT);
    vi.setSystemTime(new Date(2026, 11, 16, 9)); // Wednesday
    const before = posts();
    const { retry } = (r.onStandupStatus as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as StandupStatus;
    act(() => retry!());
    await waitFor(() => expect(posts()).toBe(before + 1), WAIT);
    await sleep(600);
    expect(posts()).toBe(before + 1);
    expect(standupCalls.at(-1)!.since).toBe(new Date(2026, 11, 15).toISOString());
  });

  it("error, Team layout off in the mounted view, then on: idle, no markers while loading", async () => {
    cfg.summary.set("w1", { blocked: true });
    const r = renderKanban();
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
    cfg.next.push({ status: 403 });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(kinds(r.onStandupStatus).at(-1)).toBe("error"), WAIT);
    r.setMode(undefined);
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    const sent = kinds(r.onStandupStatus).length;
    r.setMode(true);
    await waitFor(() => expect(posts()).toBeGreaterThan(2), WAIT);
    expect(kinds(r.onStandupStatus).slice(sent)[0]).toBe("idle");
    expect(within(card("w1")).queryByText("Blocked")).toBeNull();
    expect(within(lane("Ann")).getByTestId("standup-row-loading")).toBeTruthy();
    held.resolve();
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
  });

  it("with the app's retry: 1 default, a refusal hides markers at once with one request; off then on never shows old markers", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
    cfg.summary.set("w1", { blocked: true });
    const r = renderKanban({ qc });
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
    cfg.next.push({ status: 403 });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(within(card("w1")).queryByText("Blocked")).toBeNull(), WAIT);
    await sleep(1200);
    expect(posts()).toBe(2);
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    r.setMode(false);
    r.setMode(true);
    await waitFor(() => expect(posts()).toBe(3), WAIT);
    expect(within(card("w1")).queryByText("Blocked")).toBeNull();
    held.resolve();
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
  });

  it("a 429 refreshes once by itself after Retry-After", async () => {
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    cfg.next.push({ status: 429, headers: { "Retry-After": "1" } });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    await sleep(400);
    expect(posts()).toBe(2);
    await waitFor(() => expect(posts()).toBe(3), WAIT);
  });
});

// ─── One fetch group in flight ─────────────────────────────────────────────

describe("in flight", () => {
  it("an event during a held load: exactly one more request after it, and its result shows", async () => {
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    cfg.summary.set("w1", { blocked: true });
    emit("work-item.updated", { projectId: "p1" });
    await sleep(600);
    expect(posts()).toBe(1);
    expect(standupCalls[0].aborted).toBe(false);
    held.resolve();
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    await waitFor(() => expect(within(card("w1")).getByText("Blocked")).toBeTruthy(), WAIT);
    await sleep(600);
    expect(posts()).toBe(2);
  });

  it("a link event during a held load: one trailing summary, and the board's links read again", async () => {
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    const links = linksReads();
    emit("work-item-link.created", { projectId: "p1" });
    await waitFor(() => expect(linksReads()).toBe(links + 1), WAIT);
    expect(posts()).toBe(1);
    held.resolve();
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    await sleep(600);
    expect(posts()).toBe(2);
  });

  it("a failed batch: no new POST while its sibling runs, then the error, then exactly one trailing group", async () => {
    cfg.items = Array.from({ length: 1000 }, (_, i) => item(`n${String(i).padStart(4, "0")}`, { assigneeId: "uA" }));
    const held = deferred();
    cfg.next.push({ status: 403 }, { hold: held.promise });
    const r = renderKanban();
    await waitFor(() => expect(posts()).toBe(2), { timeout: 15000 });
    emit("work-item.updated", { projectId: "p1" });
    await sleep(700);
    expect(posts()).toBe(2);
    held.resolve();
    await waitFor(() => expect(kinds(r.onStandupStatus)).toContain("error"), WAIT);
    await waitFor(() => expect(posts()).toBe(4), WAIT);
    await sleep(700);
    expect(posts()).toBe(4);
  }, 30000);

  it("Retry while an event refresh is held: no abort, no second group; one trailing group after", async () => {
    const r = renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    cfg.next.push({ status: 403 });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(kinds(r.onStandupStatus).at(-1)).toBe("error"), WAIT);
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    emit("work-item.updated", { projectId: "p1" });
    await waitFor(() => expect(posts()).toBe(3), WAIT);
    const { retry } = (r.onStandupStatus as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as StandupStatus;
    act(() => retry!());
    await sleep(300);
    expect(posts()).toBe(3);
    expect(standupCalls[2].aborted).toBe(false);
    held.resolve();
    await waitFor(() => expect(posts()).toBe(4), WAIT);
    await sleep(600);
    expect(posts()).toBe(4);
  });

  it("a card set that changes during a held group waits for it: no abort, then exactly one group with the new set", async () => {
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    const r = renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    cfg.items = [...cfg.items, item("w9", { assigneeId: "uA" })];
    emit("work-item.created", { projectId: "p1" });
    await screen.findByTestId("kanban-card-w9", undefined, WAIT);
    await sleep(1200);
    expect(posts()).toBe(1);
    expect(standupCalls[0].aborted).toBe(false);
    held.resolve();
    await waitFor(() => expect(standupCalls.at(-1)!.ids).toContain("w9"), WAIT);
    await sleep(900);
    expect(standupCalls.some((c) => c.aborted)).toBe(false);
    expect(standupCalls.filter((c) => c.ids.includes("w9")).length).toBe(1);
    void r;
  });

  it("switching off while a group runs aborts it; on again starts exactly one group", async () => {
    const held = deferred();
    cfg.next.push({ hold: held.promise });
    const r = renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    r.setMode(false);
    await waitFor(() => expect(standupCalls[0].aborted).toBe(true), WAIT);
    r.setMode(true);
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    await sleep(700);
    expect(posts()).toBe(2);
    held.resolve();
  });

  it("a steady stream of events: no abort, one group at a time, one trailing fetch after", async () => {
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    cfg.holdMs = 1300;
    let maxInFlight = 0;
    const timer = setInterval(() => {
      maxInFlight = Math.max(maxInFlight, standupCalls.filter((c) => !c.done).length);
    }, 10);
    // Every 500 ms (above the 400 ms debounce, so refreshes really fire) for 3 s.
    let lastRefreshAt = 0;
    for (let t = 0; t < 3000; t += 500) {
      emit("work-item.updated", { projectId: "p1" });
      lastRefreshAt = Date.now() + 400;
      await sleep(500);
    }
    await waitFor(() => expect(standupCalls.every((c) => c.done)).toBe(true), { timeout: 8000 });
    await sleep(1800);
    clearInterval(timer);
    expect(standupCalls.some((c) => c.aborted)).toBe(false);
    expect(maxInFlight).toBe(1);
    // Exactly one fetch started after the last refresh request.
    expect(standupCalls.filter((c) => c.startedAt >= lastRefreshAt - 50).length).toBe(1);
  }, 20000);
});

// ─── The day ───────────────────────────────────────────────────────────────

describe("rollover", () => {
  it("Monday 23:59 → past midnight: a new request with Monday 00:00 and new labels", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 30)); // Monday
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    expect(standupCalls[0].since).toBe(new Date(2026, 11, 11).toISOString()); // Friday
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    expect(standupCalls[1].since).toBe(new Date(2026, 11, 14).toISOString());
    const monday = new Date(2026, 11, 14).toLocaleDateString(undefined, { weekday: "short" });
    await waitFor(() => expect(rowText("Ann")).toContain(`done since ${monday}`), WAIT);
  });

  it("Saturday → Sunday midnight keeps Friday and sends nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 11, 12, 23, 59, 30)); // Saturday
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(posts()).toBe(1);
  });

  it("page hidden over a midnight, then visible: the new since", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 18)); // Tuesday
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    // The midnight timer did not fire (a sleeping laptop); the clock moved on.
    vi.setSystemTime(new Date(2026, 11, 16, 8));
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(posts()).toBe(2), WAIT);
    expect(standupCalls[1].since).toBe(new Date(2026, 11, 15).toISOString());
  });
});

// ─── Settling ──────────────────────────────────────────────────────────────

describe("settling", () => {
  it("no request, and the loading state (not 0), until intervals, teams and the CQL flag arrive", async () => {
    const intervals = deferred();
    const flag = deferred();
    cfg.hold = { intervals: intervals.promise, flag: flag.promise };
    renderKanban();
    // Members land with the intervals, so the lane has no name yet.
    const section = (await screen.findByTestId("kanban-card-w1", undefined, WAIT)).closest("section") as HTMLElement;
    await sleep(700);
    expect(posts()).toBe(0);
    expect(within(section).getByTestId("standup-row-loading")).toBeTruthy();
    expect(within(section).queryByTestId("standup-row-counts")).toBeNull();
    intervals.resolve();
    await sleep(700);
    expect(posts()).toBe(0);
    flag.resolve();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
  });

  it("a picked team whose first roster read fails: no request while the board says so; after Try again, exactly one with both ids", async () => {
    cfg.items = [
      item("a1", { teamId: "tA", columnKey: "todo" }), // passes the team step on an empty roster
      item("a2", { assigneeId: "uA", columnKey: "in-progress" }), // only through its assignee
    ];
    cfg.teamsFail = true;
    h.eff = { active: true, teamId: "tA", locked: false };
    renderKanban();
    expect(await screen.findByText("Failed to load teams", undefined, WAIT)).toBeTruthy();
    // Past the 500 ms id debounce.
    await sleep(900);
    expect(posts()).toBe(0);
    cfg.teamsFail = false;
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    expect([...standupCalls[0].ids].sort()).toEqual(["a1", "a2"]);
    await sleep(700);
    expect(posts()).toBe(1);
  });

  it("a loaded board whose refresh then fails with an access error sends no request for its old rows", async () => {
    renderKanban();
    await waitFor(() => expect(posts()).toBe(1), WAIT);
    cfg.itemsStatus = 403;
    emit("work-item.updated", { projectId: "p1" });
    await screen.findByText("Failed to load board", undefined, WAIT);
    await sleep(900);
    // The event's own refresh may have run beside the board's; from here,
    // with the board showing its error, nothing more is sent.
    const n = posts();
    emit("work-item.updated", { projectId: "p1" });
    await sleep(900);
    expect(screen.getByText("Failed to load board")).toBeTruthy();
    expect(posts()).toBe(n);
  });
});

// ─── Off ───────────────────────────────────────────────────────────────────

describe("off", () => {
  it("standupMode false on a CQL board: no stand-up POST, and the same /me reads as today's board", async () => {
    const run = async (mode: boolean | undefined) => {
      log = [];
      standupCalls = [];
      cfg.cql = true;
      renderKanban({ standupMode: mode, qc: new QueryClient({ defaultOptions: { queries: { retry: false } } }) });
      await screen.findByText("Item w1", undefined, WAIT);
      await sleep(800);
      const me = log.filter((l) => l.url.endsWith("/me")).length;
      const standup = log.filter((l) => l.url.includes("/standup")).length;
      cleanup();
      h.subs.clear();
      return { me, standup };
    };
    const today = await run(undefined);
    const off = await run(false);
    expect(off.standup).toBe(0);
    expect(off.me).toBe(today.me);
  });

  it("no extra live subscription while off", async () => {
    const subsFor = async (mode: boolean | undefined) => {
      renderKanban({ standupMode: mode });
      await screen.findByText("Item w1", undefined, WAIT);
      const n = h.subs.size;
      cleanup();
      h.subs.clear();
      return n;
    };
    const today = await subsFor(undefined);
    expect(await subsFor(false)).toBe(today);
    expect(await subsFor(true)).toBe(today + 1);
    expect(posts()).toBeGreaterThanOrEqual(0);
  });
});
