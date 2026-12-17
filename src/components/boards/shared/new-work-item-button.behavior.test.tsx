// @vitest-environment jsdom
// COSMOS-63 — two reported defects in the board "New work item" dialog:
//   1. Escape does not close it.
//   2. It "orphans" across a client-side route change: the body scroll lock
//      stays applied and Cancel is inert.
//
// Boards now share the one CreateWorkItemDialog (COSMOS-40); NewWorkItemButton is
// the thin wrapper that owns its `open` state. So this drives the wrapper, which
// is the surface a user actually touches on a board.
//
// The orphan test rerenders the SAME component at the SAME position with a
// different `boardId` — exactly what the App Router does navigating between two
// boards of the same type, where React updates in place instead of remounting.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// --- base-ui needs these in jsdom ---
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

vi.mock("@/hooks/use-work-item-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-work-item-types")>()),
  useWorkItemTypes: vi.fn(),
}));
vi.mock("@/hooks/use-custom-fields", () => ({ useCustomFields: vi.fn() }));
vi.mock("@/lib/query/json-fetcher", () => ({ jsonFetch: vi.fn() }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/query/keys", () => ({
  useOrgQueryKey: (...parts: unknown[]) => ["org", "acme", ...parts],
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }) }));

import { createRef } from "react";
import { NewWorkItemButton, type NewWorkItemHandle } from "./new-work-item-button";
import { useWorkItemTypes } from "@/hooks/use-work-item-types";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { jsonFetch } from "@/lib/query/json-fetcher";

const BASE = {
  orgId: "o1",
  projectId: "p1",
  projectKey: "ENG",
  onCreated: () => {},
};

beforeEach(() => {
  vi.mocked(useCustomFields).mockReturnValue({ fields: [] } as never);
  vi.mocked(useWorkItemTypes).mockReturnValue({
    types: [{ id: "t1", key: "task", name: "Task" }],
  } as never);
  vi.mocked(jsonFetch).mockImplementation((() => Promise.resolve([])) as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.documentElement.removeAttribute("data-base-ui-scroll-locked");
  document.body.style.overflow = "";
  document.documentElement.style.overflow = "";
});

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /new work item/i }));
  await screen.findByRole("dialog");
}

describe("board New work item dialog", () => {
  it("closes when Escape is pressed", async () => {
    const user = userEvent.setup();
    render(<NewWorkItemButton {...BASE} boardId="b1" />);
    await open(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes when the board changes underneath it (same view type, no remount)", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<NewWorkItemButton {...BASE} boardId="b1" />);
    await open(user);

    rerender(<NewWorkItemButton {...BASE} boardId="b2" />);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes when the project changes underneath it", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<NewWorkItemButton {...BASE} boardId="b1" />);
    await open(user);

    rerender(
      <NewWorkItemButton {...BASE} projectId="p2" projectKey="OPS" boardId="b1" />,
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

// COSMOS-88 — the board's right-click menu opens this same dialog through the
// handle, pre-scoped to where the user clicked.
describe("board New work item dialog, opened from a board right-click", () => {
  const BOARDS = [
    {
      id: "b1",
      columns: [
        { key: "todo", name: "To Do", sortOrder: 0 },
        { key: "review", name: "Review", sortOrder: 1 },
      ],
    },
  ];

  beforeEach(() => {
    vi.mocked(jsonFetch).mockImplementation(((url: string) =>
      Promise.resolve(url.endsWith("/boards") ? BOARDS : [])) as never);
  });

  it("starts on the right-clicked column's Status", async () => {
    const ref = createRef<NewWorkItemHandle>();
    render(<NewWorkItemButton {...BASE} boardId="b1" ref={ref} />);

    act(() => ref.current!.open({ columnKey: "review" }));
    await screen.findByRole("dialog");

    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe("review"),
    );
  });

  it("seeds both planned dates from a right-clicked calendar day", async () => {
    const ref = createRef<NewWorkItemHandle>();
    render(<NewWorkItemButton {...BASE} boardId="b1" ref={ref} />);

    act(() => ref.current!.open({ date: "2026-10-24" }));
    await screen.findByRole("dialog");

    expect(screen.getByLabelText<HTMLInputElement>(/Planned start/).value).toBe("2026-10-24");
    expect(screen.getByLabelText<HTMLInputElement>(/Planned end/).value).toBe("2026-10-24");
  });

  it("does not carry a right-click's column into the next toolbar open", async () => {
    const user = userEvent.setup();
    const ref = createRef<NewWorkItemHandle>();
    render(<NewWorkItemButton {...BASE} boardId="b1" ref={ref} />);

    act(() => ref.current!.open({ columnKey: "review" }));
    await screen.findByRole("dialog");
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe("review"),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await open(user);

    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe("todo"),
    );
  });
});

// NOT TESTED HERE: that the body scroll lock is released. I wrote that test,
// and it failed on its own GUARD — base-ui never applies a detectable lock under
// jsdom (no layout, no scrollbar), so `scrollLocked()` was false even with the
// dialog open. Asserting it becomes false afterwards would then have passed
// while measuring nothing. The lock is base-ui's, keyed off the dialog being
// open, so "the dialog is closed" above is the real precondition — and that IS
// asserted. Left as a comment rather than a test that cannot fail correctly.

// USMCPO-58 1b-ii — a board with Team layout passes the picked team; the
// button hands it to the dialog, which opens on it.
describe("board New work item dialog, team seed", () => {
  it("opens on the team the board passes", async () => {
    vi.mocked(jsonFetch).mockImplementation(((url: string) =>
      Promise.resolve(
        url.endsWith("/teams")
          ? [
              { id: "tA", name: "Alpha", members: [] },
              { id: "tB", name: "Bravo", members: [] },
            ]
          : [],
      )) as never);
    const user = userEvent.setup();
    render(<NewWorkItemButton {...BASE} boardId="b1" initialTeamId="tB" />);
    await open(user);
    const team = (await screen.findByRole("combobox", { name: "Team" })) as HTMLSelectElement;
    await waitFor(() => expect(team.value).toBe("tB"));
  });
});
