// @vitest-environment jsdom
//
// #36 — "the project Members section does not work".
//
// It looks like it works, which is why it was reported that way. `setRole`
// catches its own failure and returns normally, so `add()` carried on to clear
// the form and fire toast.success("Member added to project.") regardless. On a
// failed add the user saw an error toast AND a success toast, an emptied form,
// and no new row — indistinguishable from "the button does nothing".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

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

vi.mock("next/navigation", () => ({ usePathname: () => "/acme/projects/P1/members" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("@/lib/query/json-fetcher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn() };
});

import { ProjectMembersManager } from "./project-members-manager";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { toast } from "sonner";
import { notifyError } from "@/lib/errors/notify";

const ORG_MEMBERS = [
  { id: "om1", user: { displayName: "Alice", email: "alice@x.io", avatarUrl: null } },
  { id: "om2", user: { displayName: "Bob", email: "bob@x.io", avatarUrl: null } },
];

function renderManager(opts: { canManageRoster?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProjectMembersManager
        orgId="11111111-1111-1111-1111-111111111111"
        projectId="22222222-2222-2222-2222-222222222222"
        projectName="Apollo"
        canManage
        canManageRoster={opts.canManageRoster ?? true}
      />
    </QueryClientProvider>,
  );
}

/** Pick the first addable person in the "Add member" combobox. */
async function chooseFirstPerson(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByLabelText("Add member"));
  await user.click(await screen.findByText(/Alice/));
}

// Stubbing globalThis.fetch without restoring it leaks into every other test
// file sharing this worker — which showed up as unrelated DB specs failing, a
// DIFFERENT one on each run depending on execution order. Capture and restore.
const realFetch = globalThis.fetch;

/** The preview endpoint's answer for the person picked (USMCPO-59). */
let previewAnswer: () => Promise<unknown> = () => Promise.resolve({ total: 0, anySet: false });

beforeEach(() => {
  vi.clearAllMocks();
  previewAnswer = () => Promise.resolve({ total: 0, anySet: false });
  // Project has no members yet; the org has two people to add.
  vi.mocked(jsonFetch).mockImplementation(((url: string) =>
    url.includes("/allocation-preview")
      ? previewAnswer()
      : url.includes("/projects/")
        ? Promise.resolve([])
        : Promise.resolve(ORG_MEMBERS)) as unknown as typeof jsonFetch);
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("ProjectMembersManager — adding a member that fails", () => {
  it("does not claim success when the request fails", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: "That person isn't a member of this organization." }),
    }) as unknown as typeof fetch;

    renderManager();
    await chooseFirstPerson(user);
    await user.click(screen.getByRole("button", { name: /^Add$/i }));

    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    // The bug: a success toast fired alongside the error.
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("ProjectMembersManager — adding a member that succeeds", () => {
  it("confirms success and clears the form", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: "pm1", orgMemberId: "om1", role: "MEMBER" }),
    }) as unknown as typeof fetch;

    renderManager();
    await chooseFirstPerson(user);
    await user.click(screen.getByRole("button", { name: /^Add$/i }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Member added to project."),
    );
    expect(notifyError).not.toHaveBeenCalled();
  });
});

// ─── USMCPO-59: the optional % box and the over-100% warning ────────────────

describe("ProjectMembersManager — allocation % on Add", () => {
  it("warns above 100% and still adds, sending the %", async () => {
    const user = userEvent.setup();
    previewAnswer = () => Promise.resolve({ total: 80, anySet: true });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { id: "pm1", orgMemberId: "om1", role: "MEMBER", created: true } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderManager();
    await chooseFirstPerson(user);
    expect(await screen.findByText(/Currently 80% across projects/)).toBeTruthy();
    await user.type(screen.getByLabelText("Allocation %"), "30");
    expect(await screen.findByText(/Would be 110% across projects/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "Over 100%" })).toBeTruthy();

    const addBtn = screen.getByRole("button", { name: /^Add$/i });
    expect((addBtn as HTMLButtonElement).disabled).toBe(false);
    await user.click(addBtn);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Member added to project."));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toEqual({ orgMemberId: "om1", role: "MEMBER", allocationPercent: 30 });
  });

  it("accepts 27 and refuses 101 and 2.5 with an inline error", async () => {
    const user = userEvent.setup();
    renderManager();
    await chooseFirstPerson(user);
    const box = screen.getByLabelText("Allocation %");
    const addBtn = () => screen.getByRole("button", { name: /^Add$/i }) as HTMLButtonElement;

    await user.type(box, "27");
    expect(screen.queryByText(/whole number from 0 to 100/)).toBeNull();
    expect(addBtn().disabled).toBe(false);

    await user.clear(box);
    await user.type(box, "101");
    expect(screen.getByText(/whole number from 0 to 100/)).toBeTruthy();
    expect(addBtn().disabled).toBe(true);

    await user.clear(box);
    await user.type(box, "2.5");
    expect(screen.getByText(/whole number from 0 to 100/)).toBeTruthy();
    expect(addBtn().disabled).toBe(true);
  });

  it("says the % was not changed when someone else added the person first", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { id: "pm1", orgMemberId: "om1", role: "MEMBER", created: false } }),
    }) as unknown as typeof fetch;

    renderManager();
    await chooseFirstPerson(user);
    await user.type(screen.getByLabelText("Allocation %"), "40");
    await user.click(screen.getByRole("button", { name: /^Add$/i }));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("Already on the project; % not changed — set it on Staffing."),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows nothing when the preview fails, and Add still works", async () => {
    const user = userEvent.setup();
    previewAnswer = () => Promise.reject(new Error("403"));
    renderManager();
    await chooseFirstPerson(user);
    await user.type(screen.getByLabelText("Allocation %"), "30");
    // Give the failed preview a chance to settle.
    await waitFor(() => expect(vi.mocked(jsonFetch).mock.calls.some(([u]) => String(u).includes("allocation-preview"))).toBe(true));
    expect(screen.queryByText(/across projects/)).toBeNull();
    expect((screen.getByRole("button", { name: /^Add$/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("hides the whole Add row from someone who may manage but not add people", async () => {
    renderManager({ canManageRoster: false });
    await waitFor(() => expect(jsonFetch).toHaveBeenCalled());
    expect(screen.queryByLabelText("Add member")).toBeNull();
    expect(screen.queryByLabelText("Allocation %")).toBeNull();
    // The picker's org-member query is not even made.
    expect(vi.mocked(jsonFetch).mock.calls.some(([u]) => String(u).endsWith("/orgs/11111111-1111-1111-1111-111111111111/members"))).toBe(false);
  });
});
