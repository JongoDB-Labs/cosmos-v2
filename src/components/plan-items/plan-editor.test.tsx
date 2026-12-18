// @vitest-environment jsdom
//
// The plan editor's saves. Proves:
//   - leaving a step saves at once, with the revision the page holds and the rows as edited;
//   - a pause in typing saves too (autosave);
//   - the page then shows what the server stored (a type named in words becomes the type);
//   - a save queued behind a running save sends the revision that save got back;
//   - a 409 (saved from another tab) reloads the plan instead of overwriting it;
//   - Review shows Create; the journey here never clicks it, so no commit request is sent.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { AUTOSAVE_MS, PlanEditor } from "./plan-editor";
import type { BatchDetail } from "./api";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/acme/projects/PLN/plan-items/b",
  useParams: () => ({ orgSlug: "acme" }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

const ORG = "00000000-0000-4000-8000-0000000000a1";
const PROJECT = "00000000-0000-4000-8000-0000000000a2";
const BATCH = "00000000-0000-4000-8000-0000000000a3";
const EPIC = "00000000-0000-4000-8000-0000000000b1";
const URL = `/api/v1/orgs/${ORG}/projects/${PROJECT}/work-item-batches/${BATCH}`;

function detail(over: Partial<BatchDetail> = {}): BatchDetail {
  return {
    id: BATCH,
    projectId: PROJECT,
    source: "WIZARD",
    status: "DRAFT",
    revision: 3,
    piIntervalId: null,
    rowCount: 1,
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    rows: [{ tempId: "a", title: "First" }],
    result: null,
    committedAt: null,
    findings: [],
    reviewHash: "h",
    startingStatus: {},
    refs: {
      types: [{ id: EPIC, key: "plan.epic", name: "Epic", defaultParentTypeKey: null }],
      teams: [],
      people: [],
      intervals: [],
      sprintAccess: true,
      projectAccess: true,
      parents: [],
    },
    ...over,
  };
}

type Answer = { status: number; body: unknown };
function mockFetch(answers: { get: Answer[]; put: Answer[] }) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const queue = method === "PUT" ? answers.put : answers.get;
    const a = queue.length > 1 ? queue.shift()! : queue[0];
    expect(url).toBe(URL);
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

const wrap = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const editor = () => (
  <PlanEditor orgId={ORG} orgSlug="acme" projectId={PROJECT} projectKey="PLN" projectName="Planning" batchId={BATCH} unit="points" />
);

const puts = (f: ReturnType<typeof mockFetch>) => f.mock.calls.filter(([, init]) => init?.method === "PUT");

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PlanEditor saves", () => {
  it("leaving the Items step saves the edited rows with the held revision, then shows the stored rows", async () => {
    const stored = detail({ revision: 4, rows: [{ tempId: "a", title: "Renamed", workItemTypeId: EPIC }] });
    const fetchMock = mockFetch({ get: [{ status: 200, body: detail() }], put: [{ status: 200, body: stored }] });
    wrap(editor());

    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Renamed" } });
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Unsaved changes");
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));

    await waitFor(() => expect(puts(fetchMock)).toHaveLength(1));
    const body = JSON.parse(String(puts(fetchMock)[0][1]?.body));
    expect(body).toEqual({ revision: 3, piIntervalId: null, rows: [{ tempId: "a", title: "Renamed" }] });
    await waitFor(() => expect(screen.getAllByText("All changes saved").length).toBeGreaterThan(0));
    // The stored row's type shows in Review.
    expect(screen.getByRole("list", { name: "Planned items" })).toHaveTextContent("Epic");
    // Create is shown, and never clicked here: no commit request is sent.
    expect(screen.getByRole("button", { name: "Create 1 item" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/commit"))).toHaveLength(0);
  });

  it("saves after a pause in typing, once", async () => {
    const fetchMock = mockFetch({ get: [{ status: 200, body: detail() }], put: [{ status: 200, body: detail({ revision: 4, rows: [{ tempId: "a", title: "Typed" }] }) }] });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Type" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Type" }), { target: { value: "Typed" } });
    await act(async () => {
      vi.advanceTimersByTime(AUTOSAVE_MS - 100);
    });
    expect(puts(fetchMock)).toHaveLength(0);
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    await waitFor(() => expect(puts(fetchMock)).toHaveLength(1));
    expect(JSON.parse(String(puts(fetchMock)[0][1]?.body)).rows).toEqual([{ tempId: "a", title: "Typed" }]);
    // Once: no second save after the first one lands.
    await act(async () => {
      vi.advanceTimersByTime(AUTOSAVE_MS * 2);
    });
    expect(puts(fetchMock)).toHaveLength(1);
  });

  it("a save queued behind a running save sends the new revision, not the old one", async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    const sent: number[] = [];
    const answer = (body: unknown) => ({
      ok: true,
      status: 200,
      statusText: "",
      headers: new Headers({ "content-type": "application/json" }),
      text: async () => JSON.stringify(body),
    });
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return answer(detail());
      const body = JSON.parse(String(init.body));
      sent.push(body.revision);
      if (sent.length === 1) {
        await firstHeld;
        return answer(detail({ revision: 4, rows: body.rows }));
      }
      // The server refuses an old revision; only the current one is accepted.
      if (body.revision !== 4) return { ...answer({ detail: "changed" }), ok: false, status: 409 };
      return answer(detail({ revision: 5, rows: body.rows }));
    });
    vi.stubGlobal("fetch", fetchMock);
    wrap(editor());

    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "One" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" })); // save 1 starts and is held
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, One" }), { target: { value: "Two" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" })); // save 2 waits behind save 1
    await act(async () => releaseFirst());

    await waitFor(() => expect(sent).toEqual([3, 4]));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("two saves waiting behind a running save do not send the same revision", async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    const sent: number[] = [];
    let rev = 3;
    const answer = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: "",
      headers: new Headers({ "content-type": "application/json" }),
      text: async () => JSON.stringify(body),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== "PUT") return answer(detail());
        const body = JSON.parse(String(init.body));
        sent.push(body.revision);
        if (sent.length === 1) await firstHeld;
        if (body.revision !== rev) return answer({ detail: "changed" }, 409);
        rev += 1;
        return answer(detail({ revision: rev, rows: body.rows }));
      }),
    );
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "One" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" })); // save 1, held
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, One" }), { target: { value: "Two" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" })); // waiter A
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.click(screen.getByRole("button", { name: "3. Review" })); // waiter B (still dirty)
    await act(async () => releaseFirst());

    await waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(2));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(new Set(sent).size).toBe(sent.length);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("choosing Discard when leaving with unsaved edits saves nothing", async () => {
    const fetchMock = mockFetch({ get: [{ status: 200, body: detail() }], put: [{ status: 200, body: detail({ revision: 4 }) }] });
    const view = wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Thrown away" } });
    fireEvent.click(screen.getByRole("link", { name: /your plans/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard/i, hidden: false }));
    view.unmount();
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(puts(fetchMock)).toHaveLength(0);
  });

  it("Discard while a save runs and another waits: the discarded edits are never sent", async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    const sentTitles: string[] = [];
    const answer = (body: unknown) => ({
      ok: true,
      status: 200,
      statusText: "",
      headers: new Headers({ "content-type": "application/json" }),
      text: async () => JSON.stringify(body),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== "PUT") return answer(detail());
        const body = JSON.parse(String(init.body));
        sentTitles.push(body.rows[0].title);
        if (sentTitles.length === 1) await firstHeld;
        return answer(detail({ revision: body.revision + 1, rows: body.rows }));
      }),
    );
    const view = wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Kept" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" })); // save 1, held
    await waitFor(() => expect(sentTitles).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, Kept" }), { target: { value: "Thrown away" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" })); // save 2 waits
    fireEvent.click(screen.getByRole("link", { name: /your plans/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard/i }));
    await act(async () => releaseFirst());
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    view.unmount();
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(sentTitles).toEqual(["Kept"]);
  });

  it("shows a child under its parent even when the saved plan lists it later", async () => {
    mockFetch({
      get: [{ status: 200, body: detail({ rows: [{ tempId: "a", title: "Parent" }, { tempId: "b", title: "Other" }, { tempId: "c", title: "Child", parent: { tempId: "a" } }] }) }],
      put: [{ status: 200, body: detail() }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    const titles = screen.getAllByRole("textbox", { name: /^Title, / }).map((el) => (el as HTMLInputElement).value);
    expect(titles).toEqual(["Parent", "Child", "Other"]);
  });

  it("a 409 reloads the plan from the server instead of overwriting it", async () => {
    const theirs = detail({ revision: 5, rows: [{ tempId: "z", title: "Saved elsewhere" }] });
    const fetchMock = mockFetch({
      get: [{ status: 200, body: detail() }, { status: 200, body: theirs }],
      put: [{ status: 409, body: { detail: "This plan changed. Review it again." } }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    expect(await screen.findByRole("textbox", { name: "Title, Saved elsewhere" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Title, Mine" })).toBeNull();
    // One save only: the reload does not resend the lost edit.
    expect(puts(fetchMock)).toHaveLength(1);
  });

  it("a 409 whose reload fails keeps the edits on the page and does not claim they were saved", async () => {
    const fetchMock = mockFetch({
      get: [{ status: 200, body: detail() }, { status: 500, body: {} }],
      put: [{ status: 409, body: { detail: "This plan changed. Review it again." } }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "3. Review" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("couldn't be reloaded")));
    expect(screen.queryByText("All changes saved")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    expect(screen.getByRole("textbox", { name: "Title, Mine" })).toBeInTheDocument();
    expect(puts(fetchMock)).toHaveLength(1);
  });

  it("an answer that skips a revision (another save landed in between) reloads instead of building on it", async () => {
    const theirs = detail({ revision: 6, rows: [{ tempId: "z", title: "Theirs" }] });
    mockFetch({
      get: [{ status: 200, body: detail() }, { status: 200, body: theirs }],
      put: [{ status: 200, body: detail({ revision: 5, rows: [{ tempId: "a", title: "Mine" }] }) }],
    });
    wrap(editor());
    fireEvent.click(await screen.findByRole("button", { name: "2. Items" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title, First" }), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "1. Setup" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("was reloaded")));
    fireEvent.click(screen.getByRole("button", { name: "2. Items" }));
    expect(await screen.findByRole("textbox", { name: "Title, Theirs" })).toBeInTheDocument();
  });

  it("a plan that is no longer a draft cannot be edited", async () => {
    mockFetch({ get: [{ status: 200, body: detail({ status: "DISCARDED" }) }], put: [{ status: 500, body: {} }] });
    wrap(editor());
    expect(await screen.findByText("This plan was discarded")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "2. Items" })).toBeNull();
  });
});

describe("PlanEditor create in a moved project", () => {
  it("a 409 project_moved says the project moved, not that the plan changed, and does not reload", async () => {
    const moved = "This project moved to another project. Its old ticket ids still work.";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const commit = String(url).endsWith("/commit");
      const status = commit ? 409 : 200;
      const body = commit ? { type: "/developers/guides/errors#project_moved", status: 409, detail: moved } : detail();
      expect(init?.method ?? "GET").toBe(commit ? "POST" : "GET");
      return { ok: status < 400, status, statusText: "", headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify(body) };
    });
    vi.stubGlobal("fetch", fetchMock);
    wrap(editor());

    fireEvent.click(await screen.findByRole("button", { name: "3. Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create 1 item" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(moved));
    expect(toast.error).not.toHaveBeenCalledWith("This plan changed. Review it again.");
    // No reload after the refusal: only the first load was a GET.
    expect(fetchMock.mock.calls.filter(([, init]) => (init?.method ?? "GET") === "GET")).toHaveLength(1);
  });
});
