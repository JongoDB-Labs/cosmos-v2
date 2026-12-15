// @vitest-environment jsdom
//
// Review and Create, inside the real editor. Proves:
//   - Create is off while the reviewed plan has an error, while a save is
//     pending, unsaved or failed, and while its warnings are unticked; any save
//     clears the tick;
//   - Create sends the reviewed revision and review hash, and shows Done with
//     ticket links;
//   - a 409 or 422 reloads the plan, clears the tick, and keeps Create off until
//     that reload arrives; a reload that finds the plan created shows Done; a
//     failed reload shows Retry, and Retry reloads;
//   - while Creating, the step buttons, Discard, Edit items and the Capacity
//     tab's Reload are off, and a Refill click does nothing;
//   - a 403 shows its message and the hint and keeps Create off until the next
//     answer; a 404, or a reload that finds the plan discarded or gone, shows
//     "This plan was discarded";
//   - the List and the Create count follow the server's rows (in tree order),
//     not the page's copy;
//   - a save or discard answered with a created plan shows Done; a discard
//     whose reload then fails says the items were created;
//   - a network error allows a retry; an "already created" answer shows the
//     stored plan's rows (another tab's newer version), or says to reload;
//   - each List row shows every value Create writes.
import { describe, it, expect, vi, afterEach, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { CREATE_FORBIDDEN_HINT, PlanEditor } from "./plan-editor";
import type { BatchDetail } from "./api";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/acme/projects/PLN/plan-items/b",
  useParams: () => ({ orgSlug: "acme" }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
  Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture || (() => false);
  Element.prototype.setPointerCapture = Element.prototype.setPointerCapture || (() => {});
  Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture || (() => {});
});

const ORG = "00000000-0000-4000-8000-0000000000a1";
const PROJECT = "00000000-0000-4000-8000-0000000000a2";
const BATCH = "00000000-0000-4000-8000-0000000000a3";
const EPIC = "00000000-0000-4000-8000-0000000000b1";
const STORY = "00000000-0000-4000-8000-0000000000b2";
const TEAM = "00000000-0000-4000-8000-0000000000e1";
const USER = "00000000-0000-4000-8000-0000000000d1";
const SPRINT = "00000000-0000-4000-8000-0000000000c1";
const SPRINT2 = "00000000-0000-4000-8000-0000000000c2";
const PARENT = "00000000-0000-4000-8000-0000000000f1";
const ITEM_E = "00000000-0000-4000-8000-000000000101";
const ITEM_S = "00000000-0000-4000-8000-000000000102";
const PLAN_URL = `/api/v1/orgs/${ORG}/projects/${PROJECT}/work-item-batches/${BATCH}`;

function detail(over: Partial<BatchDetail> = {}): BatchDetail {
  return {
    id: BATCH,
    projectId: PROJECT,
    source: "WIZARD",
    status: "DRAFT",
    revision: 3,
    piIntervalId: null,
    rowCount: 2,
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    rows: [
      { tempId: "e", title: "Epic one", workItemTypeId: EPIC },
      { tempId: "s", title: "Story one", workItemTypeId: STORY, parent: { tempId: "e" } },
    ],
    result: null,
    committedAt: null,
    findings: [],
    reviewHash: "hash-3",
    startingStatus: { [EPIC]: { key: "todo", name: "To Do" }, [STORY]: { key: "todo", name: "To Do" } },
    refs: {
      types: [
        { id: EPIC, key: "plan.epic", name: "Epic", defaultParentTypeKey: null },
        { id: STORY, key: "plan.story", name: "Story", defaultParentTypeKey: "plan.epic" },
      ],
      teams: [{ id: TEAM, name: "Core" }],
      people: [{ userId: USER, displayName: "Ann" }].map((p) => ({ ...p, teamIds: [TEAM] })),
      intervals: [
        { id: SPRINT, name: "Sprint 1", kind: "SPRINT", parentId: null, status: "PLANNING", startDate: "2027-01-04T00:00:00.000Z", endDate: "2027-01-15T00:00:00.000Z" },
        { id: SPRINT2, name: "Sprint 2", kind: "SPRINT", parentId: null, status: "PLANNING", startDate: "2027-01-18T00:00:00.000Z", endDate: "2027-01-29T00:00:00.000Z" },
      ],
      sprintAccess: true,
      projectAccess: true,
      parents: [{ id: PARENT, ticketNumber: 7, title: "Existing epic", workItemTypeId: EPIC }],
    },
    ...over,
  };
}

const WARN = { tempId: "s", field: "storyPoints", level: "warning" as const, code: "story_without_estimate", message: "This Story has no estimate." };
const ERR = { tempId: "s", field: "intervalId", level: "error" as const, code: "interval_required", message: "Pick a sprint." };
const RESULT = { e: { id: ITEM_E, ticketNumber: 11 }, s: { id: ITEM_S, ticketNumber: 12 } };

type Answer = { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
type Routes = { get?: Answer[]; put?: Answer[]; commit?: Answer[]; del?: Answer[]; capacity?: Answer[] };

/** A fetch that answers each kind of request from its own queue (the last answer repeats). */
function mockFetch(routes: Routes) {
  const calls: { kind: keyof Routes; body: unknown }[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const kind: keyof Routes = url.endsWith("/commit")
      ? "commit"
      : url.endsWith("/capacity")
        ? "capacity"
        : method === "PUT"
          ? "put"
          : method === "DELETE"
            ? "del"
            : "get";
    if (kind !== "capacity" && kind !== "del") expect(url).toBe(kind === "commit" ? `${PLAN_URL}/commit` : PLAN_URL);
    calls.push({ kind, body: init?.body ? JSON.parse(String(init.body)) : null });
    const queue = routes[kind] ?? [];
    if (queue.length === 0) throw new Error(`no answer for ${kind}`);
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
  return { calls, of: (kind: keyof Routes) => calls.filter((c) => c.kind === kind) };
}

/** An answer the test releases later. */
function deferred() {
  let resolve!: (a: { status: number; body: unknown }) => void;
  const promise = new Promise<{ status: number; body: unknown }>((r) => (resolve = r));
  return { promise, resolve };
}

const wrap = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const editor = () => (
  <PlanEditor orgId={ORG} orgSlug="acme" projectId={PROJECT} projectKey="PLN" projectName="Planning" batchId={BATCH} unit="points" />
);

const createButton = () => screen.getByRole("button", { name: /^(Create \d+ items?|Creating…)$/ });

async function openReview() {
  fireEvent.click(await screen.findByRole("button", { name: "3. Review" }));
  return createButton();
}

const conflict = { status: 409, body: { status: 409, code: "conflict", detail: "Something changed. Review again." } };

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Create is enabled only for a reviewed plan", () => {
  it("off while the plan has an error", async () => {
    mockFetch({ get: [{ status: 200, body: detail({ findings: [ERR] }) }] });
    wrap(editor());
    expect(await openReview()).toBeDisabled();
    expect(screen.getByText("Fix the problems first.")).toBeInTheDocument();
  });

  it("off while warnings are unticked; on once ticked; sends the ticked revision and hash; Done lists ticket links", async () => {
    const f = mockFetch({ get: [{ status: 200, body: detail({ findings: [WARN] }) }], commit: [{ status: 200, body: { batchId: BATCH, result: RESULT, alreadyCommitted: false } }] });
    wrap(editor());
    const button = await openReview();
    expect(button).toHaveAccessibleName("Create 2 items");
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /checked the 1 warning/ }));
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await screen.findByRole("heading", { name: "Done" });
    expect(f.of("commit").map((c) => c.body)).toEqual([{ revision: 3, reviewHash: "hash-3" }]);
    const done = screen.getByRole("list", { name: "Created items" });
    const link = within(done).getByRole("link", { name: "PLN-12" });
    expect(link).toHaveAttribute("href", `/acme/work-items?item=${ITEM_S}`);
    expect(within(done).getByRole("link", { name: "PLN-11" })).toBeInTheDocument();
    expect(done).toHaveTextContent("Story one");
  });

  it("off while a save is unsaved or running, and after a failed save; any save clears the tick", async () => {
    const save = deferred();
    mockFetch({
      get: [{ status: 200, body: detail({ findings: [WARN] }) }],
      put: [save.promise, { status: 500, body: {} }],
    });
    wrap(editor());
    await openReview();
    fireEvent.click(screen.getByRole("checkbox", { name: /checked the 1 warning/ }));
    expect(createButton()).toBeEnabled();

    // An edit: the save runs when the step changes.
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Epic one" }), { target: { value: "Epic renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    expect(createButton()).toBeDisabled();
    await act(async () => save.resolve({ status: 200, body: detail({ revision: 4, reviewHash: "hash-4", findings: [WARN], rows: [{ tempId: "e", title: "Epic renamed", workItemTypeId: EPIC }, { tempId: "s", title: "Story one", workItemTypeId: STORY, parent: { tempId: "e" } }] }) }));
    await waitFor(() => expect(screen.getAllByText("All changes saved").length).toBeGreaterThan(0));
    // The new answer has another hash: the tick is gone.
    expect(screen.getByRole("checkbox", { name: /checked the 1 warning/ })).not.toBeChecked();
    expect(createButton()).toBeDisabled();

    // A failed save keeps it off, ticked or not.
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Epic renamed" }), { target: { value: "Epic again" } });
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    await waitFor(() => expect(screen.getByText("Not saved")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("checkbox", { name: /checked the 1 warning/ }));
    expect(createButton()).toBeDisabled();
  });
});

describe("Create's answers", () => {
  for (const status of [409, 422] as const) {
    it(`a ${status} reloads the plan, clears the tick, and keeps Create off until the reload arrives`, async () => {
      const reload = deferred();
      const f = mockFetch({
        get: [{ status: 200, body: detail({ findings: [WARN] }) }, reload.promise],
        commit: [{ status, body: { status, code: status === 409 ? "conflict" : "invalid_request", detail: "Changed", issues: [] } }],
      });
      wrap(editor());
      await openReview();
      fireEvent.click(screen.getByRole("checkbox", { name: /checked the 1 warning/ }));
      fireEvent.click(createButton());
      await waitFor(() => expect(f.of("get")).toHaveLength(2));
      expect(createButton()).toBeDisabled();
      // Same hash as before, so only the reset can have cleared the tick.
      await act(async () => reload.resolve({ status: 200, body: detail({ findings: [WARN] }) }));
      await waitFor(() => expect(screen.getByRole("checkbox", { name: /checked the 1 warning/ })).not.toBeChecked());
      expect(createButton()).toBeDisabled();
      fireEvent.click(screen.getByRole("checkbox", { name: /checked the 1 warning/ }));
      expect(createButton()).toBeEnabled();
    });
  }

  it("a 409 whose reload finds the plan created shows Done", async () => {
    mockFetch({
      get: [{ status: 200, body: detail() }, { status: 200, body: detail({ status: "COMMITTED", result: RESULT, reviewHash: "" }) }],
      commit: [conflict],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    await screen.findByRole("heading", { name: "Done" });
    expect(screen.getByRole("link", { name: "PLN-11" })).toBeInTheDocument();
  });

  it("a failed reload shows Retry, keeps the page frozen, and Retry reloads", async () => {
    const f = mockFetch({
      get: [{ status: 200, body: detail() }, { status: 500, body: {} }, { status: 200, body: detail({ revision: 4, reviewHash: "hash-4" }) }],
      commit: [conflict],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(createButton()).toBeDisabled();
    expect(screen.getByRole("button", { name: "2. Items" })).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(f.of("get")).toHaveLength(3));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
    expect(createButton()).toBeEnabled();
    expect(screen.getByRole("button", { name: "2. Items" })).toBeEnabled();
  });

  it("a reload that finds the plan gone (404) shows that it was discarded, never Retry", async () => {
    mockFetch({ get: [{ status: 200, body: detail() }, { status: 404, body: { status: 404, detail: "Plan not found" } }], commit: [conflict] });
    wrap(editor());
    fireEvent.click(await openReview());
    expect(await screen.findByText("This plan was discarded")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("a reload that finds the plan discarded shows that it was discarded", async () => {
    mockFetch({ get: [{ status: 200, body: detail() }, { status: 200, body: detail({ status: "DISCARDED", reviewHash: "" }) }], commit: [conflict] });
    wrap(editor());
    fireEvent.click(await openReview());
    expect(await screen.findByText("This plan was discarded")).toBeInTheDocument();
  });

  it("a 404 from Create shows that the plan was discarded", async () => {
    mockFetch({ get: [{ status: 200, body: detail() }], commit: [{ status: 404, body: { status: 404, detail: "Plan not found" } }] });
    wrap(editor());
    fireEvent.click(await openReview());
    expect(await screen.findByText("This plan was discarded")).toBeInTheDocument();
  });

  it("a 403 shows the message and the hint, and keeps Create off until the next save", async () => {
    mockFetch({
      get: [{ status: 200, body: detail() }],
      commit: [{ status: 403, body: { status: 403, code: "forbidden", detail: "You can't create work for Ann." } }],
      put: [{ status: 200, body: detail({ revision: 4, reviewHash: "hash-4", rows: [{ tempId: "e", title: "Epic two", workItemTypeId: EPIC }, { tempId: "s", title: "Story one", workItemTypeId: STORY, parent: { tempId: "e" } }] }) }],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You can't create work for Ann.");
    expect(alert).toHaveTextContent(CREATE_FORBIDDEN_HINT);
    expect(createButton()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Epic one" }), { target: { value: "Epic two" } });
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it("a 429 leaves the plan as it was and allows a retry", async () => {
    const f = mockFetch({
      get: [{ status: 200, body: detail() }],
      commit: [{ status: 429, body: { status: 429, code: "rate_limited", detail: "Too many tries to create this plan." } }, { status: 200, body: { batchId: BATCH, result: RESULT, alreadyCommitted: true } }],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many tries");
    expect(screen.getByRole("alert")).not.toHaveTextContent(CREATE_FORBIDDEN_HINT);
    expect(f.of("get")).toHaveLength(1);
    fireEvent.click(createButton());
    await screen.findByRole("heading", { name: "Done" });
  });
});

describe("Create's other answers", () => {
  it("a network error leaves the plan as it was and allows a retry", async () => {
    const offline = Promise.reject(new TypeError("Failed to fetch"));
    offline.catch(() => undefined);
    const f = mockFetch({
      get: [{ status: 200, body: detail() }],
      commit: [offline, { status: 200, body: { batchId: BATCH, result: RESULT, alreadyCommitted: false } }],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(f.of("get")).toHaveLength(1);
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    await screen.findByRole("heading", { name: "Done" });
  });

  it("an answer that another request created the plan shows the stored plan's rows, not this page's copy", async () => {
    const stored = detail({
      status: "COMMITTED",
      revision: 4,
      reviewHash: "",
      rows: [
        { tempId: "e", title: "Epic renamed", workItemTypeId: EPIC },
        { tempId: "x", title: "Added in another tab", workItemTypeId: STORY, parent: { tempId: "e" } },
      ],
      result: { e: { id: ITEM_E, ticketNumber: 11 }, x: { id: ITEM_S, ticketNumber: 13 } },
    });
    mockFetch({
      get: [{ status: 200, body: detail() }, { status: 200, body: stored }],
      commit: [{ status: 200, body: { batchId: BATCH, result: stored.result, alreadyCommitted: true } }],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    await screen.findByRole("heading", { name: "Done" });
    const done = screen.getByRole("list", { name: "Created items" });
    expect(within(done).getByRole("link", { name: "PLN-13" })).toBeInTheDocument();
    expect(done).toHaveTextContent("Epic renamed");
    expect(done).toHaveTextContent("Added in another tab");
    expect(screen.getByText("2 items were created in PLN.")).toBeInTheDocument();
  });

  it("if that stored plan can't be loaded, Done shows the result with this page's rows and says to reload", async () => {
    mockFetch({
      get: [{ status: 200, body: detail() }, { status: 500, body: {} }],
      commit: [{ status: 200, body: { batchId: BATCH, result: RESULT, alreadyCommitted: true } }],
    });
    wrap(editor());
    fireEvent.click(await openReview());
    await screen.findByRole("heading", { name: "Done" });
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/created earlier.*Reload the page/));
  });
});

describe("While Creating", () => {
  it("steps, Discard, Edit items and Capacity's Reload are off, and a Refill click does nothing", async () => {
    const commit = deferred();
    const f = mockFetch({
      get: [{ status: 200, body: detail({ rows: [{ tempId: "e", title: "Epic one", workItemTypeId: EPIC, intervalId: SPRINT, startDate: "2027-01-05", dueDate: "2027-01-10" }], rowCount: 1 }) }],
      put: [{ status: 200, body: detail({ revision: 4, reviewHash: "hash-4", rows: [{ tempId: "e", title: "Epic one", workItemTypeId: EPIC, intervalId: SPRINT2, startDate: "2027-01-05", dueDate: "2027-01-10" }], rowCount: 1 }) }],
      commit: [commit.promise],
      // Another tab saved since: Capacity offers Reload.
      capacity: [{ status: 200, body: { revision: 9, unit: "points", hasTemplate: true, sprints: [], notCountedOnPi: 0, notCounted: 0, loadUnavailable: false, peopleUnavailable: false } }],
    });
    wrap(editor());
    // A new sprint on a row with dates: a Refill offer.
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Sprint, Epic one" }));
    fireEvent.click(await screen.findByRole("option", { name: "Sprint 2" }));
    expect(toast.info).toHaveBeenCalledTimes(1);
    const action = (vi.mocked(toast.info).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action;

    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    await waitFor(() => expect(f.of("put")).toHaveLength(1));
    await waitFor(() => expect(createButton()).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "Capacity" }));
    const reload = await screen.findByRole("button", { name: "Reload" });
    expect(reload).toBeEnabled();

    fireEvent.click(createButton());
    expect(createButton()).toHaveAccessibleName("Creating…");
    expect(createButton()).toBeDisabled();
    // Announced: a polite live region says so.
    expect(screen.getAllByRole("status").some((el) => el.getAttribute("aria-live") === "polite" && el.textContent === "Creating…")).toBe(true);
    for (const name of ["1. Setup", "2. Items", "3. Review", "Edit items", "Discard plan"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Reload" })).toBeDisabled();
    // The toast's button is still on screen in real life; clicking it changes nothing.
    act(() => action.onClick());
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(f.of("put")).toHaveLength(1);

    await act(async () => commit.resolve({ status: 200, body: { batchId: BATCH, result: { e: RESULT.e }, alreadyCommitted: false } }));
    await screen.findByRole("heading", { name: "Done" });
    expect(f.of("put")).toHaveLength(1);
  });
});

describe("Review shows the server's plan", () => {
  it("the List and the Create count follow the server's rows, in tree order, not the page's copy", async () => {
    const save = deferred();
    mockFetch({
      get: [{ status: 200, body: detail({ rows: [{ tempId: "c", title: "Child", workItemTypeId: STORY, parent: { tempId: "p" } }, { tempId: "o", title: "Other", workItemTypeId: EPIC }, { tempId: "p", title: "Parent", workItemTypeId: EPIC }], rowCount: 3 }) }],
      put: [save.promise],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, row 4" }), { target: { value: "Not saved yet" } });
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));
    const list = screen.getByRole("list", { name: "Planned items" });
    const titles = within(list).getAllByRole("listitem").map((li) => li.querySelector(".font-medium")?.textContent);
    expect(titles).toEqual(["Other", "Parent", "Child"]);
    expect(createButton()).toHaveAccessibleName("Create 3 items");
    expect(screen.getByText(/Create 3 items: 2 Epics, 1 Story in PLN/)).toBeInTheDocument();
  });

  it("each row shows parent, team, priority, tags, dates, estimate, starting status and a description marker", async () => {
    mockFetch({
      get: [
        {
          status: 200,
          body: detail({
            rows: [
              {
                tempId: "s", title: "Story one", workItemTypeId: STORY, parent: { itemId: PARENT }, teamId: TEAM, priority: "HIGH",
                tags: ["ui", "Q1"], startDate: "2027-01-05", dueDate: "2027-01-10", storyPoints: 3, estimateHours: 2, intervalId: SPRINT, assigneeIds: [USER],
                description: "First line\nSecond line",
              },
              { tempId: "e", title: "Epic one", workItemTypeId: EPIC },
              { tempId: "t", title: "Under the epic", workItemTypeId: STORY, parent: { tempId: "e" } },
            ],
            rowCount: 3,
          }),
        },
      ],
    });
    wrap(editor());
    await openReview();
    const story = within(screen.getByRole("list", { name: "Planned items" })).getAllByRole("listitem")[0];
    expect(story).toHaveTextContent("Parent: Under PLN-7 Existing epic");
    expect(story).toHaveTextContent("Team: Core");
    expect(story).toHaveTextContent("Priority: High");
    expect(story).toHaveTextContent("Tags: ui, Q1");
    expect(story).toHaveTextContent("Dates: 2027-01-05 – 2027-01-10");
    expect(story).toHaveTextContent("Estimate: 3 points · 2 hours");
    expect(story).toHaveTextContent("Sprint: Sprint 1");
    expect(story).toHaveTextContent("Assignees: Ann");
    expect(story).toHaveTextContent("Starts in To Do");
    expect(within(story).getByText("has description")).toHaveAttribute("title", "First line");
    const child = within(screen.getByRole("list", { name: "Planned items" })).getAllByRole("listitem")[2];
    expect(child).toHaveTextContent("Parent: Under Epic one");
    expect(child).toHaveTextContent("Priority: Medium");
  });
});

describe("A created plan always shows Done", () => {
  it("a save answered with a created plan shows Done, not a conflict", async () => {
    mockFetch({
      get: [{ status: 200, body: detail() }],
      put: [{ status: 200, body: detail({ status: "COMMITTED", result: RESULT, reviewHash: "" }) }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Epic one" }), { target: { value: "Late edit" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" }));
    await screen.findByRole("heading", { name: "Done" });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a discard answered with a created plan shows Done, not Plan discarded", async () => {
    mockFetch({
      get: [{ status: 200, body: detail() }, { status: 200, body: detail({ status: "COMMITTED", result: RESULT, reviewHash: "" }) }],
      del: [{ status: 200, body: { ...detail({ status: "COMMITTED" }), rows: undefined } }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "Discard plan" }));
    fireEvent.click(await screen.findByRole("button", { name: /discard this plan/i }));
    await screen.findByRole("heading", { name: "Done" });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("a discard answered with a created plan whose reload fails says the items were created", async () => {
    mockFetch({
      get: [{ status: 200, body: detail() }, { status: 500, body: {} }],
      del: [{ status: 200, body: { ...detail({ status: "COMMITTED" }), rows: undefined } }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "Discard plan" }));
    fireEvent.click(await screen.findByRole("button", { name: /discard this plan/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/already created/)));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("opening a created plan shows Done", async () => {
    mockFetch({ get: [{ status: 200, body: detail({ status: "COMMITTED", result: RESULT, reviewHash: "" }) }] });
    wrap(editor());
    await screen.findByRole("heading", { name: "Done" });
    expect(screen.getByRole("link", { name: "PLN-12" })).toBeInTheDocument();
  });
});
