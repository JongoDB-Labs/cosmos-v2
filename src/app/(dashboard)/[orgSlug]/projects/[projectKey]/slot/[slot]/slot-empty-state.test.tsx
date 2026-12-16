// @vitest-environment jsdom
//
// USMCPO-58 1b: Create on an empty slot. Re-checks the boards first (someone
// may have made one), else makes one shared board of the slot's type; then
// refreshes so the header includes it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/" }));
const { notifyError } = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock("@/lib/errors/notify", () => ({ notifyError }));

import { SlotEmptyState } from "./slot-empty-state";

const BASE = "/acme/projects/PROJ";
const props = { base: BASE, orgId: "o", projectId: "p", slot: "dashboard" as const, type: "DASHBOARD", canCreate: true };
const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as Response;

let calls: { url: string; init?: RequestInit }[];
let release: (() => void) | null;
function stub(list: unknown[], postStatus = 201) {
  calls = [];
  release = null;
  global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (init?.method === "POST") {
      await new Promise<void>((r) => (release = r));
      return json({ id: "new-id", slug: "dashboard" }, postStatus);
    }
    return json(list);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  nav.push.mockClear();
  nav.refresh.mockClear();
  notifyError.mockClear();
});
afterEach(cleanup);

describe("SlotEmptyState", () => {
  it("shows the slot label and the text; no button without the create right", () => {
    stub([]);
    render(<SlotEmptyState {...props} canCreate={false} />);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(screen.getByText("No board you can see for this tab.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the re-check finds a board: no POST, opens it", async () => {
    stub([{ id: "d1", name: "Dash", type: "DASHBOARD", slug: "dash", teamId: null, sortOrder: 0 }]);
    render(<SlotEmptyState {...props} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Dashboard board" })));
    expect(calls.map((c) => c.init?.method ?? "GET")).toEqual(["GET"]);
    expect(nav.push).toHaveBeenCalledWith(`${BASE}/boards/dash`);
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("else one POST of a shared board, button disabled during it, then open it and refresh", async () => {
    stub([{ id: "k", name: "K", type: "KANBAN", slug: "k", teamId: null, sortOrder: 0 }]);
    render(<SlotEmptyState {...props} />);
    const button = screen.getByRole("button", { name: "Create Dashboard board" });
    await act(async () => fireEvent.click(button));
    expect(button).toBeDisabled();
    const posts = calls.filter((c) => c.init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe("/api/v1/orgs/o/projects/p/boards");
    expect(JSON.parse(posts[0].init!.body as string)).toEqual({ name: "Dashboard", type: "DASHBOARD" });
    await act(async () => release!());
    expect(nav.push).toHaveBeenCalledWith(`${BASE}/boards/dashboard`);
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("an error: toast, button enabled again", async () => {
    stub([], 403);
    render(<SlotEmptyState {...props} />);
    const button = screen.getByRole("button", { name: "Create Dashboard board" });
    await act(async () => fireEvent.click(button));
    await act(async () => release!());
    expect(notifyError).toHaveBeenCalledWith(expect.anything(), "Couldn't create the board.");
    expect(button).not.toBeDisabled();
    expect(nav.push).not.toHaveBeenCalled();
  });
});
