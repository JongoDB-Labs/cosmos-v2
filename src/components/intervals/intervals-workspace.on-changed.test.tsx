// @vitest-environment jsdom
//
// USMCPO-116 — the Manage sheet tells its host (the Sprint board) once after
// every write that saved something, so the board can re-read. Never on the
// initial load, never when the write failed before anything was saved.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
  if (!Element.prototype[m]) {
    // @ts-expect-error — no-op pointer-capture stubs for jsdom
    Element.prototype[m] = () => {};
  }
}

vi.mock("@/hooks/use-project-statuses", () => ({
  useProjectStatuses: () => [
    { key: "todo", name: "To Do", sortOrder: 0, category: "TODO" },
    { key: "done", name: "Done", sortOrder: 1, category: "DONE" },
  ],
}));
vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("./capacity-dialog", () => ({ CapacityDialog: () => null }));
// The two child dialogs do their own writes; stand in for them with a button
// that reports success, as the real ones do after their write lands.
vi.mock("./start-sprint-dialog", () => ({
  StartSprintDialog: ({ onStarted }: { onStarted: () => void }) => (
    <button type="button" onClick={onStarted}>
      mock: sprint started
    </button>
  ),
}));
vi.mock("./add-work-items-dialog", () => ({
  AddWorkItemsDialog: ({ open, onAdded }: { open: boolean; onAdded: () => void }) =>
    open ? (
      <button type="button" onClick={onAdded}>
        mock: items added
      </button>
    ) : null,
}));
// base-ui's Select does not open in jsdom; a plain stand-in that keeps the
// value-change wiring the PI picker relies on.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const Ctx = React.createContext<((v: string) => void) | undefined>(undefined);
  return {
    Select: ({ onValueChange, children }: { onValueChange?: (v: string) => void; children: React.ReactNode }) => (
      <Ctx.Provider value={onValueChange}>{children}</Ctx.Provider>
    ),
    SelectTrigger: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    SelectValue: () => null,
    SelectContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => {
      const set = React.useContext(Ctx);
      return (
        <button type="button" onClick={() => set?.(value)}>
          {`option: ${String(children)}`}
        </button>
      );
    },
  };
});

import { IntervalsWorkspace } from "./intervals-workspace";

const base = { goal: null, parentId: null, report: null, _count: { workItems: 0 } };
const ACTIVE = { ...base, id: "a", number: 1, name: "Sprint A", status: "ACTIVE", intervalKind: "SPRINT", startDate: "2026-07-01T00:00:00.000Z", endDate: "2026-07-14T00:00:00.000Z" };
const PLANNED = { ...base, id: "b", number: 2, name: "Sprint B", status: "PLANNED", intervalKind: "SPRINT", startDate: "2026-07-15T00:00:00.000Z", endDate: "2026-07-28T00:00:00.000Z" };
const PHASE = { ...base, id: "p", number: 3, name: "Phase P", status: "PLANNED", intervalKind: "PHASE", startDate: "2026-08-01T00:00:00.000Z", endDate: "2026-08-14T00:00:00.000Z" };
const PI = { ...base, id: "pi", number: 4, name: "PI One", status: "PLANNED", intervalKind: "PROGRAM_INCREMENT", startDate: "2026-07-01T00:00:00.000Z", endDate: "2026-09-30T00:00:00.000Z" };

type Fail = { method: string; url: RegExp };
let list: unknown[];
let fails: Fail[];
let calls: { method: string; url: string }[];
/** Sprint-list reads the server has answered. */
let listAnswered: number;

function installFetch() {
  calls = [];
  listAnswered = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url });
      if (fails.some((f) => f.method === method && f.url.test(url))) {
        return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      }
      if (method === "GET" && url.endsWith("/intervals")) {
        listAnswered += 1;
        return new Response(JSON.stringify(list), { status: 200 });
      }
      if (method === "GET") return new Response(JSON.stringify({ workItems: [] }), { status: 200 });
      if (method === "POST" && url.endsWith("/intervals")) return new Response(JSON.stringify({ id: "new" }), { status: 201 });
      if (method === "DELETE") return new Response(null, { status: 204 });
      return new Response(JSON.stringify({}), { status: 200 });
    }),
  );
}

const listReads = () => calls.filter((c) => c.method === "GET" && c.url.endsWith("/intervals")).length;

async function setup(intervals: unknown[] = [ACTIVE, PLANNED, PHASE, PI], failing: Fail[] = []) {
  list = intervals;
  fails = failing;
  installFetch();
  const onChanged = vi.fn();
  const user = userEvent.setup();
  render(<IntervalsWorkspace orgId="o1" projectId="p1" projectKey="ENG" onChanged={onChanged} />);
  await screen.findAllByText((intervals[0] as { name: string }).name);
  return { onChanged, user };
}

/**
 * Called exactly `n` times, and still `n` once every write and re-read has
 * settled: a late duplicate call fails this (a bare waitFor would pass on
 * the way to it).
 */
async function expectCalledTimes(fn: ReturnType<typeof vi.fn>, n: number) {
  await waitFor(() => expect(fn).toHaveBeenCalledTimes(n));
  await new Promise((r) => setTimeout(r, 50));
  expect(fn).toHaveBeenCalledTimes(n);
}

/** The card of the interval with this name. */
function card(name: string) {
  const heading = screen.getAllByText(name).find((el) => el.tagName === "H4");
  return within(heading!.closest(".rounded-lg") as HTMLElement);
}

async function completeA(user: ReturnType<typeof userEvent.setup>) {
  await user.click(card("Sprint A").getByRole("button", { name: "Complete" }));
  await user.click(await screen.findByRole("button", { name: "Continue" }));
  await user.click(await screen.findByRole("button", { name: "Complete interval" }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("IntervalsWorkspace onChanged — once after each successful write (USMCPO-116)", () => {
  it("create", async () => {
    const { onChanged, user } = await setup();
    await user.click(screen.getByRole("button", { name: /New interval|Plan an interval|New sprint/i }));
    await user.type(await screen.findByLabelText("Name"), "Sprint C");
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-09-14" } });
    await user.click(screen.getByRole("button", { name: /^(Create|Plan)/ }));
    await expectCalledTimes(onChanged, 1);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/intervals"))).toBe(true);
  });

  it("edit (rename)", async () => {
    const { onChanged, user } = await setup();
    await user.click(card("Sprint B").getByRole("button", { name: "Edit interval" }));
    const input = await screen.findByLabelText("Name");
    await user.clear(input);
    await user.type(input, "Sprint Bee");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await expectCalledTimes(onChanged, 1);
  });

  it("start a sprint through the Start sprint dialog: once, after the sheet's own re-read", async () => {
    const { onChanged, user } = await setup();
    const answeredAtCall: number[] = [];
    onChanged.mockImplementation(() => answeredAtCall.push(listAnswered));
    await user.click(card("Sprint B").getByRole("button", { name: "Start" }));
    const before = listAnswered;
    await user.click(await screen.findByRole("button", { name: "mock: sprint started" }));
    await expectCalledTimes(onChanged, 1);
    expect(answeredAtCall).toEqual([before + 1]);
  });

  it("start a non-sprint interval directly (activateInterval)", async () => {
    const { onChanged, user } = await setup();
    await user.click(card("Phase P").getByRole("button", { name: "Start" }));
    await expectCalledTimes(onChanged, 1);
    expect(calls.some((c) => c.method === "PUT" && c.url.endsWith("/intervals/p"))).toBe(true);
  });

  it("complete (called before the roll-over dialog), then start-next of the planned sprint", async () => {
    const { onChanged, user } = await setup();
    await completeA(user);
    await expectCalledTimes(onChanged, 1);
    await user.click(await screen.findByRole("button", { name: "Start sprint" }));
    await expectCalledTimes(onChanged, 2);
  });

  it("start-next that creates a new sprint", async () => {
    const { onChanged, user } = await setup([ACTIVE]);
    await completeA(user);
    await expectCalledTimes(onChanged, 1);
    await user.click(await screen.findByRole("button", { name: "Start sprint" }));
    await expectCalledTimes(onChanged, 2);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/intervals"))).toBe(true);
  });

  it("delete", async () => {
    const { onChanged, user } = await setup();
    await user.click(card("Sprint B").getByRole("button", { name: "Delete interval" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await expectCalledTimes(onChanged, 1);
  });

  it("assign to a Program Increment", async () => {
    const { onChanged, user } = await setup();
    await user.click(card("Sprint B").getByRole("button", { name: "option: PI One" }));
    await expectCalledTimes(onChanged, 1);
    expect(calls.some((c) => c.method === "PUT" && c.url.endsWith("/intervals/b"))).toBe(true);
  });

  it("add work items", async () => {
    const { onChanged, user } = await setup();
    await user.click(card("Sprint B").getByRole("button", { name: "Add work items" }));
    await user.click(await screen.findByRole("button", { name: "mock: items added" }));
    await expectCalledTimes(onChanged, 1);
  });

  it("start-next where the new sprint was created but could not be started: once, and the sheet re-reads", async () => {
    const { onChanged, user } = await setup([ACTIVE], [{ method: "PUT", url: /\/intervals\/new$/ }]);
    await completeA(user);
    await expectCalledTimes(onChanged, 1);
    const before = listReads();
    await user.click(await screen.findByRole("button", { name: "Start sprint" }));
    await expectCalledTimes(onChanged, 2);
    // The sheet shows the sprint that was created, too.
    await waitFor(() => expect(listReads()).toBe(before + 1));
  });
});

describe("IntervalsWorkspace onChanged — not when nothing was saved (control)", () => {
  it("not on the initial load", async () => {
    const { onChanged } = await setup();
    await waitFor(() => expect(listReads()).toBe(1));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("create that fails", async () => {
    const { onChanged, user } = await setup(undefined, [{ method: "POST", url: /\/intervals$/ }]);
    await user.click(screen.getByRole("button", { name: /New interval|Plan an interval|New sprint/i }));
    await user.type(await screen.findByLabelText("Name"), "Sprint C");
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-09-14" } });
    await user.click(screen.getByRole("button", { name: /^(Create|Plan)/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("edit that fails", async () => {
    const { onChanged, user } = await setup(undefined, [{ method: "PUT", url: /\/intervals\/b$/ }]);
    await user.click(card("Sprint B").getByRole("button", { name: "Edit interval" }));
    const input = await screen.findByLabelText("Name");
    await user.clear(input);
    await user.type(input, "Sprint Bee");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("delete that fails", async () => {
    const { onChanged, user } = await setup(undefined, [{ method: "DELETE", url: /\/intervals\/b$/ }]);
    await user.click(card("Sprint B").getByRole("button", { name: "Delete interval" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("complete that fails", async () => {
    const { onChanged, user } = await setup(undefined, [{ method: "POST", url: /\/complete$/ }]);
    await completeA(user);
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/complete"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("start-next where creating the sprint fails", async () => {
    const { onChanged, user } = await setup([ACTIVE]);
    await completeA(user);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    fails = [{ method: "POST", url: /\/intervals$/ }];
    await user.click(await screen.findByRole("button", { name: "Start sprint" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/intervals")).length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("start-next of the planned sprint where starting it fails", async () => {
    const { onChanged, user } = await setup();
    await completeA(user);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    fails = [{ method: "PUT", url: /\/intervals\/b$/ }];
    await user.click(await screen.findByRole("button", { name: "Start sprint" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.url.endsWith("/intervals/b"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
