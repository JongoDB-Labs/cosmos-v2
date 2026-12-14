// @vitest-environment jsdom
//
// The Review step's previews, inside the real editor. Proves:
//   - Capacity shows numbers only for the plan as saved: none while a save is
//     pending, unsaved or failed; none from before the tab was opened; none
//     after an error; an older answer is asked again;
//   - an answer for a newer revision (another tab saved) shows a message and a
//     Reload button, never reloads by itself, and Reload adopts nothing if the
//     page was edited while it ran;
//   - a changed unit shows the refresh message, not numbers;
//   - the tabs move with arrow keys, Home and End;
//   - a Timeline bar opens Items on its row, and Review then reopens Timeline.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PlanEditor } from "./plan-editor";
import type { BatchCapacity, BatchDetail } from "./api";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/acme/projects/PLN/plan-items/b",
  useParams: () => ({ orgSlug: "acme" }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

const ORG = "00000000-0000-4000-8000-0000000000a1";
const PROJECT = "00000000-0000-4000-8000-0000000000a2";
const BATCH = "00000000-0000-4000-8000-0000000000a3";
const PI = "00000000-0000-4000-8000-0000000000c1";
const SPRINT = "00000000-0000-4000-8000-0000000000c2";
const USER = "00000000-0000-4000-8000-0000000000d1";
const PLAN_URL = `/api/v1/orgs/${ORG}/projects/${PROJECT}/work-item-batches/${BATCH}`;
const CAP_URL = `${PLAN_URL}/capacity`;

function detail(over: Partial<BatchDetail> = {}): BatchDetail {
  return {
    id: BATCH,
    projectId: PROJECT,
    source: "WIZARD",
    status: "DRAFT",
    revision: 3,
    piIntervalId: PI,
    rowCount: 2,
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    rows: [
      { tempId: "e", title: "Epic one" },
      { tempId: "s", title: "Story one", parent: { tempId: "e" }, intervalId: SPRINT, startDate: "2027-01-11", dueDate: "2027-01-22" },
    ],
    result: null,
    committedAt: null,
    findings: [],
    reviewHash: "h",
    refs: {
      types: [],
      teams: [],
      people: [{ userId: USER, displayName: "Ann", teamIds: [] }],
      intervals: [
        { id: PI, name: "PI 1", kind: "PROGRAM_INCREMENT", parentId: null, status: "PLANNING", startDate: "2027-01-04T00:00:00.000Z", endDate: "2027-03-26T00:00:00.000Z" },
        { id: SPRINT, name: "Sprint 1", kind: "SPRINT", parentId: PI, status: "PLANNING", startDate: "2027-01-11T00:00:00.000Z", endDate: "2027-01-22T00:00:00.000Z" },
      ],
      sprintAccess: true,
      projectAccess: true,
      parents: [],
    },
    ...over,
  };
}

function capacity(over: Partial<BatchCapacity> = {}, before = 3): BatchCapacity {
  const n = { before, added: 2, after: before + 2, capacity: 10, over: false };
  return {
    revision: 3,
    unit: "points",
    hasTemplate: true,
    sprints: [{ intervalId: SPRINT, name: "Sprint 1", total: n, people: [{ userId: USER, name: "Ann", ...n }], teams: [] }],
    notCountedOnPi: 0,
    notCounted: 0,
    loadUnavailable: false,
    peopleUnavailable: false,
    ...over,
  };
}

type Answer = { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
type Queues = { plan: Answer[]; put: Answer[]; cap: Answer[] };

function deferred() {
  let resolve!: (a: { status: number; body: unknown }) => void;
  const promise = new Promise<{ status: number; body: unknown }>((r) => (resolve = r));
  return { promise, resolve };
}

function mockFetch(q: Queues) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const queue = url === CAP_URL ? q.cap : method === "PUT" ? q.put : q.plan;
    if (url !== CAP_URL) expect(url).toBe(PLAN_URL);
    const a = await (queue.length > 1 ? queue.shift()! : queue[0]);
    return {
      ok: a.status < 400,
      status: a.status,
      statusText: "",
      headers: new Headers({ "content-type": "application/json" }),
      text: async () => JSON.stringify(a.body),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const calls = (f: ReturnType<typeof mockFetch>, url: string, method = "GET") =>
  f.mock.calls.filter(([u, init]) => u === url && (init?.method ?? "GET") === method).length;

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PlanEditor orgId={ORG} orgSlug="acme" projectId={PROJECT} projectKey="PLN" projectName="Planning" batchId={BATCH} unit="points" />
    </QueryClientProvider>,
  );

async function openTab(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: "3. Review" }));
  fireEvent.click(screen.getByRole("tab", { name }));
}

const annRow = () => screen.queryByRole("row", { name: /^Ann/ });

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Capacity tab", () => {
  it("shows the saved plan's numbers: before, added, after and capacity per person", async () => {
    mockFetch({ plan: [{ status: 200, body: detail() }], put: [], cap: [{ status: 200, body: capacity() }] });
    wrap();
    await openTab("Capacity");
    await waitFor(() => expect(annRow()).not.toBeNull());
    expect(annRow()!).toHaveTextContent(/Ann\s*3\s*2\s*5\s*10/);
  });

  it("no numbers while a save is unsaved, running or failed", async () => {
    const put = deferred();
    const f = mockFetch({ plan: [{ status: 200, body: detail() }], put: [put.promise], cap: [{ status: 200, body: capacity() }] });
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Story one" }), { target: { value: "Story two" } });
    // Going to Review starts the save; it is still running.
    await openTab("Capacity");
    const panel = () => within(screen.getByRole("tabpanel"));
    expect(panel().getByText("Checking your latest changes…")).toBeTruthy();
    expect(annRow()).toBeNull();
    await act(async () => put.resolve({ status: 500, body: { error: "boom" } }));
    await screen.findByText("Not saved");
    expect(panel().getByText("Checking your latest changes…")).toBeTruthy();
    expect(annRow()).toBeNull();
    expect(calls(f, CAP_URL)).toBe(0);
  });

  it("a newer revision shows the message and Reload, and never reloads by itself", async () => {
    const f = mockFetch({ plan: [{ status: 200, body: detail() }], put: [], cap: [{ status: 200, body: capacity({ revision: 4 }) }] });
    wrap();
    await openTab("Capacity");
    await screen.findByText(/This plan changed in another tab or window/);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(annRow()).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls(f, PLAN_URL)).toBe(1);
  });

  it("Reload adopts the newer plan when nothing changed meanwhile", async () => {
    const newer = detail({ revision: 4, rows: [{ tempId: "e", title: "Epic renamed" }] });
    mockFetch({
      plan: [{ status: 200, body: detail() }, { status: 200, body: newer }],
      put: [],
      cap: [{ status: 200, body: capacity({ revision: 4 }) }],
    });
    wrap();
    await openTab("Capacity");
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(annRow()).not.toBeNull());
    fireEvent.click(screen.getByRole("tab", { name: "List" }));
    expect(screen.getByRole("list", { name: "Planned items" })).toHaveTextContent("Epic renamed");
  });

  it("Reload adopts nothing when an edit happened during its fetch", async () => {
    const reloadAnswer = deferred();
    const f = mockFetch({
      plan: [{ status: 200, body: detail() }, reloadAnswer.promise],
      put: [],
      cap: [{ status: 200, body: capacity({ revision: 4 }) }],
    });
    wrap();
    await openTab("Capacity");
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(calls(f, PLAN_URL)).toBe(2));
    // While it runs: an edit in Items.
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Story one" }), { target: { value: "Typed meanwhile" } });
    await act(async () => reloadAnswer.resolve({ status: 200, body: detail({ revision: 4, rows: [{ tempId: "x", title: "From the other tab" }] }) }));
    expect(screen.getByRole("textbox", { name: "Title, Typed meanwhile" })).toHaveValue("Typed meanwhile");
    expect(screen.queryByRole("textbox", { name: "Title, From the other tab" })).toBeNull();
  });

  it("Reload adopts nothing when an edit and its save landed during its fetch", async () => {
    const reloadAnswer = deferred();
    const saved = detail({ revision: 4, rows: [{ tempId: "e", title: "Epic one" }, { tempId: "s", title: "Saved meanwhile", parent: { tempId: "e" } }] });
    const f = mockFetch({
      plan: [{ status: 200, body: detail() }, reloadAnswer.promise],
      put: [{ status: 200, body: saved }],
      cap: [{ status: 200, body: capacity({ revision: 5 }) }],
    });
    wrap();
    await openTab("Capacity");
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(calls(f, PLAN_URL)).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Story one" }), { target: { value: "Saved meanwhile" } });
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    await waitFor(() => expect(calls(f, PLAN_URL, "PUT")).toBe(1));
    await screen.findAllByText("All changes saved");
    await act(async () => reloadAnswer.resolve({ status: 200, body: detail({ revision: 5, rows: [{ tempId: "x", title: "From the other tab" }] }) }));
    fireEvent.click(screen.getByRole("tab", { name: "List" }));
    const list = screen.getByRole("list", { name: "Planned items" });
    expect(list).toHaveTextContent("Saved meanwhile");
    expect(list).not.toHaveTextContent("From the other tab");
  });

  it("an answer for an older revision is asked again", async () => {
    const f = mockFetch({
      plan: [{ status: 200, body: detail() }],
      put: [],
      cap: [{ status: 200, body: capacity({ revision: 2 }) }, { status: 200, body: capacity() }],
    });
    wrap();
    await openTab("Capacity");
    await waitFor(() => expect(annRow()).not.toBeNull());
    expect(calls(f, CAP_URL)).toBe(2);
  });

  it("reopening the tab at the same revision asks again and hides the old numbers until it answers", async () => {
    const second = deferred();
    const f = mockFetch({
      plan: [{ status: 200, body: detail() }],
      put: [],
      cap: [{ status: 200, body: capacity() }, second.promise],
    });
    wrap();
    await openTab("Capacity");
    await waitFor(() => expect(annRow()).not.toBeNull());
    fireEvent.click(screen.getByRole("tab", { name: "List" }));
    fireEvent.click(screen.getByRole("tab", { name: "Capacity" }));
    await waitFor(() => expect(calls(f, CAP_URL)).toBe(2));
    expect(annRow()).toBeNull();
    await act(async () => second.resolve({ status: 200, body: capacity({}, 4) }));
    await waitFor(() => expect(annRow()).toHaveTextContent(/Ann\s*4\s*2\s*6\s*10/));
  });

  it("an error after a success shows the error and no numbers", async () => {
    mockFetch({
      plan: [{ status: 200, body: detail() }],
      put: [],
      cap: [{ status: 200, body: capacity() }, { status: 500, body: { error: "boom" } }],
    });
    wrap();
    await openTab("Capacity");
    await waitFor(() => expect(annRow()).not.toBeNull());
    fireEvent.click(screen.getByRole("tab", { name: "List" }));
    fireEvent.click(screen.getByRole("tab", { name: "Capacity" }));
    await screen.findByText(/Couldn't load capacity/);
    expect(annRow()).toBeNull();
  });

  it("a unit that differs from the page's shows the refresh message, not numbers", async () => {
    mockFetch({ plan: [{ status: 200, body: detail() }], put: [], cap: [{ status: 200, body: capacity({ unit: "hours" }) }] });
    wrap();
    await openTab("Capacity");
    await screen.findByText("This project's settings changed. Refresh the page.");
    expect(annRow()).toBeNull();
  });

  it("existing load unavailable: before and after are blank, and the note says why", async () => {
    const n = { before: null, added: 2, after: null, capacity: 10, over: null };
    mockFetch({
      plan: [{ status: 200, body: detail() }],
      put: [],
      cap: [{ status: 200, body: capacity({ loadUnavailable: true, sprints: [{ intervalId: SPRINT, name: "Sprint 1", total: n, people: [{ userId: USER, name: "Ann", ...n }] }] }) }],
    });
    wrap();
    await openTab("Capacity");
    await screen.findByText(/Existing load unavailable/);
    expect(annRow()).toHaveTextContent(/Ann\s*—\s*2\s*—\s*10/);
  });
});

describe("Review tabs and Timeline", () => {
  it("arrow keys, Home and End move between the tabs; only the selected tab is in the Tab order", async () => {
    mockFetch({ plan: [{ status: 200, body: detail() }], put: [], cap: [{ status: 200, body: capacity() }] });
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "3. Review" }));
    const list = screen.getByRole("tab", { name: "List" });
    expect(list).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Timeline" })).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Timeline" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("tab", { name: "Problems" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Problems" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
  });

  it("a bar opens Items with its row's title focused; going back to Review opens Timeline", async () => {
    mockFetch({ plan: [{ status: 200, body: detail() }], put: [], cap: [{ status: 200, body: capacity() }] });
    wrap();
    await openTab("Timeline");
    const bar = screen.getByRole("button", { name: /^Story one, Jan 11, 2027 to Jan 22, 2027$/ });
    fireEvent.click(bar);
    const title = await screen.findByRole("textbox", { name: "Title, Story one" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    expect(screen.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true");
  });

  it("a row with no dates is listed, and its entry opens Items on it", async () => {
    mockFetch({ plan: [{ status: 200, body: detail() }], put: [], cap: [{ status: 200, body: capacity() }] });
    wrap();
    await openTab("Timeline");
    const noDates = screen.getByRole("region", { name: "No dates" });
    fireEvent.click(noDates.querySelector("button")!);
    const title = await screen.findByRole("textbox", { name: "Title, Epic one" });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it("the timeline marks a row outside its sprint in text, not colour alone", async () => {
    const rows = [{ tempId: "s", title: "Late story", intervalId: SPRINT, startDate: "2027-01-11", dueDate: "2027-01-30" }];
    mockFetch({ plan: [{ status: 200, body: detail({ rows }) }], put: [], cap: [{ status: 200, body: capacity() }] });
    wrap();
    await openTab("Timeline");
    expect(screen.getByText("Outside its sprint")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Late story, .*Outside its sprint/ })).toBeTruthy();
  });
});
