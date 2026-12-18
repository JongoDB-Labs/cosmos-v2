// @vitest-environment jsdom
//
// USMCPO-59: the staffing screen's cross-project totals and the drawer's
// allocation panel. Over 100% is red, never a block; the live "Would be" line
// follows exactly what the drawer's Allocation input shows; team %s save on
// blur, one at a time, with only blurred values sent; nothing from an earlier
// visit or a failed fetch is shown.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const nav = vi.hoisted(() => ({ search: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/pm-dashboard/staffing",
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

import { StaffingTracker } from "./staffing-tracker";
import { notifyError } from "@/lib/errors/notify";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const API = "/api/v1/orgs/o1/projects/p1/staffing";

function row(over: Record<string, unknown>) {
  return {
    id: "pm-p",
    orgMemberId: "om-p",
    userId: "u-p",
    name: "Pat",
    role: "MEMBER",
    allocationPercent: 60,
    laborCategory: null,
    clearance: null,
    employmentType: null,
    costRate: null,
    onContract: true,
    cacStatus: null,
    cacExpiry: null,
    trainingStatus: null,
    accessStatus: null,
    ndaStatus: null,
    complianceNotes: null,
    compliant: false,
    ...over,
  };
}

function total(over: Record<string, unknown> = {}) {
  return {
    orgMemberId: "om-p",
    projectMemberId: "pm-p",
    total: 110,
    anySet: true,
    projects: [{ projectId: "p1", name: "Apollo", key: "APO", percent: 60, isThisProject: true }],
    other: 50,
    teams: [
      { teamId: "t1", name: "Falcon", percent: null },
      { teamId: "t2", name: "Harbor", percent: null },
    ],
    teamSum: 0,
    ...over,
  };
}

type Patch = { url: string; body: Record<string, unknown> };
let staffRows: unknown[];
let allocation: () => Promise<Response>;
let patches: Patch[];
let patchReply: (body: Record<string, unknown>) => Promise<Response>;
let allocationSignals: (AbortSignal | undefined)[];

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

beforeEach(() => {
  nav.search = "";
  nav.replace.mockReset();
  vi.mocked(notifyError).mockReset();
  staffRows = [row({})];
  allocation = async () => json([total()]);
  patches = [];
  patchReply = async () => json({ data: { id: "pm-p" } });
  allocationSignals = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}"));
        patches.push({ url, body });
        return patchReply(body);
      }
      if (url === `${API}/allocation`) {
        allocationSignals.push(init?.signal ?? undefined);
        return allocation();
      }
      if (url === API) return json({ data: staffRows });
      return json([]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(props: { canEdit?: boolean; canSetRole?: boolean; client?: QueryClient } = {}) {
  const client = props.client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={client}>
      <StaffingTracker orgId="o1" projectId="p1" canEdit={props.canEdit ?? true} canSetRole={props.canSetRole ?? true} />
    </QueryClientProvider>,
  );
  return { client, ...utils };
}

async function openDrawer(name = "Pat") {
  fireEvent.click(await screen.findByText(name));
  return screen.findByRole("region", { name: "Allocation across projects" });
}

describe("staffing screen totals", () => {
  it("shows the total in red with a warning above 100%, and counts the people over", async () => {
    setup();
    expect(await screen.findByText("110%")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Over 100%" })).toBeTruthy();
    expect(screen.getByText(/1 person over 100% across projects/)).toBeTruthy();
  });

  it("shows 'not set' for a person with no % anywhere, and no warning", async () => {
    staffRows = [row({ allocationPercent: null })];
    allocation = async () => json([total({ total: 0, anySet: false, other: 0, projects: [{ projectId: "p1", name: "Apollo", key: "APO", percent: null, isThisProject: true }] })]);
    setup();
    expect(await screen.findByText("not set")).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Over 100%" })).toBeNull();
    expect(screen.queryByText(/over 100% across projects/)).toBeNull();
  });

  it("shows no totals when the allocation request is refused", async () => {
    allocation = async () => json({ error: "Forbidden" }, 403);
    setup();
    await screen.findByText("Pat");
    await waitFor(() => expect(allocationSignals.length).toBe(1));
    expect(screen.queryByText("110%")).toBeNull();
    expect(screen.queryByText(/over 100%/)).toBeNull();
  });

  it("never shows a result cached before this screen opened", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // A copy from an earlier visit naming a project that is now hidden.
    client.setQueryData(["org", "acme", "staffing-allocation", "p1"], [
      total({ projects: [{ projectId: "p1", name: "Apollo", key: "APO", percent: 60, isThisProject: true }, { projectId: "p9", name: "Secret B", key: "SB", percent: 50, isThisProject: false }], other: 0 }),
    ]);
    let release!: () => void;
    allocation = () => new Promise((r) => (release = () => r(json([total()]))));
    setup({ client });
    await openDrawer();
    expect(screen.queryByText("Secret B")).toBeNull();
    await act(async () => release());
    expect(await screen.findByText("Other")).toBeTruthy();
    expect(screen.queryByText("Secret B")).toBeNull();
  });

  it("cancels the allocation request when the screen closes", async () => {
    allocation = () => new Promise(() => {});
    const { unmount } = setup();
    await waitFor(() => expect(allocationSignals.length).toBe(1));
    expect(allocationSignals[0]?.aborted).toBe(false);
    unmount();
    await waitFor(() => expect(allocationSignals[0]?.aborted).toBe(true));
  });
});

describe("staffing drawer allocation panel", () => {
  it("splits by project with Other, and the live line follows the unsaved value", async () => {
    setup();
    const panel = await openDrawer();
    expect(within(panel).getByText("Other")).toBeTruthy();
    expect(within(panel).getByText("50%")).toBeTruthy();
    expect(within(panel).getByText("Would be 110% across projects")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Allocation %"), { target: { value: "30" } });
    expect(within(panel).getByText("Would be 80% across projects")).toBeTruthy();
    expect(within(panel).queryByRole("img", { name: "Over 100%" })).toBeNull();
  });

  it("returns to the saved value after a failed save", async () => {
    patchReply = async () => json({ error: "Too big" }, 400);
    setup();
    const panel = await openDrawer();
    const input = screen.getByLabelText("Allocation %") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "101" } });
    expect(within(panel).getByText("Would be 151% across projects")).toBeTruthy();
    fireEvent.blur(input);
    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    await waitFor(() => expect(input.value).toBe("60"));
    expect(within(panel).getByText("Would be 110% across projects")).toBeTruthy();
  });

  it("forgets an unsaved typed % when the drawer closes", async () => {
    setup();
    const panel = await openDrawer();
    fireEvent.change(screen.getByLabelText("Allocation %"), { target: { value: "10" } });
    expect(within(panel).getByText("Would be 60% across projects")).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Allocation across projects" })).toBeNull());
    const again = await openDrawer();
    expect(within(again).getByText("Would be 110% across projects")).toBeTruthy();
  });

  it("keeps 'this project' on the input's value when the allocation data changes underneath", async () => {
    const { client } = setup();
    const panel = await openDrawer();
    // Another session set this project to 80; only the allocation data refetched
    // (as a window-focus refetch does).
    allocation = async () => json([total({ total: 130, projects: [{ projectId: "p1", name: "Apollo", key: "APO", percent: 80, isThisProject: true }] })]);
    await act(async () => {
      await client.refetchQueries({ queryKey: ["org", "acme", "staffing-allocation"] });
    });
    await waitFor(() => expect(allocationSignals.length).toBeGreaterThan(1));
    // Input still shows 60, and so do the line and the projection.
    expect((screen.getByLabelText("Allocation %") as HTMLInputElement).value).toBe("60");
    expect(within(panel).getByText("Would be 110% across projects")).toBeTruthy();
  });

  it("warns when team %s add up to more than the project %, and still saves", async () => {
    setup();
    const panel = await openDrawer();
    const t1 = within(panel).getByLabelText("Falcon %");
    const t2 = within(panel).getByLabelText("Harbor %");
    fireEvent.change(t1, { target: { value: "40" } });
    fireEvent.change(t2, { target: { value: "30" } });
    expect(within(panel).getByText(/Team split 70% is more than the project's 60%/)).toBeTruthy();
    fireEvent.blur(t1);
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].body).toEqual({ teamAllocations: [{ teamId: "t1", allocationPercent: 40 }] });
  });

  it("hints instead of warning when the project % is not set", async () => {
    staffRows = [row({ allocationPercent: null })];
    setup();
    const panel = await openDrawer();
    fireEvent.change(within(panel).getByLabelText("Falcon %"), { target: { value: "40" } });
    expect(within(panel).getByText("Set the project % to check the team split")).toBeTruthy();
    expect(within(panel).queryByText(/Team split/)).toBeNull();
  });

  it("sends only blurred team values, one request at a time and in order", async () => {
    const releases: (() => void)[] = [];
    patchReply = () => new Promise((r) => releases.push(() => r(json({ data: { id: "pm-p" } }))));
    setup();
    const panel = await openDrawer();
    const box = within(panel).getByLabelText("Falcon %") as HTMLInputElement;

    fireEvent.change(box, { target: { value: "30" } });
    fireEvent.blur(box); // sends 30
    await waitFor(() => expect(patches.length).toBe(1));
    fireEvent.change(box, { target: { value: "40" } });
    fireEvent.blur(box); // queued: 30 still in flight
    fireEvent.change(box, { target: { value: "50" } }); // typed, never blurred
    expect(patches.length).toBe(1);

    allocation = async () => json([total({ teams: [{ teamId: "t1", name: "Falcon", percent: 30 }, { teamId: "t2", name: "Harbor", percent: null }] })]);
    await act(async () => releases[0]());
    await waitFor(() => expect(patches.length).toBe(2));
    allocation = async () => json([total({ teams: [{ teamId: "t1", name: "Falcon", percent: 40 }, { teamId: "t2", name: "Harbor", percent: null }] })]);
    await act(async () => releases[1]());
    await new Promise((r) => setTimeout(r, 20));
    expect(patches.map((p) => (p.body.teamAllocations as { allocationPercent: number }[])[0].allocationPercent)).toEqual([30, 40]);
    // The un-blurred 50 is still in the box, unsent.
    expect(box.value).toBe("50");
  });

  it("clears a team box to null", async () => {
    allocation = async () => json([total({ teams: [{ teamId: "t1", name: "Falcon", percent: 20 }] })]);
    setup();
    const panel = await openDrawer();
    const box = within(panel).getByLabelText("Falcon %") as HTMLInputElement;
    expect(box.value).toBe("20");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].body).toEqual({ teamAllocations: [{ teamId: "t1", allocationPercent: null }] });
  });

  it("is read-only for someone who can't edit", async () => {
    allocation = async () => json([total({ teams: [{ teamId: "t1", name: "Falcon", percent: 20 }] })]);
    setup({ canEdit: false, canSetRole: false });
    const panel = await openDrawer();
    expect(within(panel).queryByLabelText("Falcon %")).toBeNull();
    expect(within(panel).getByText("20%")).toBeTruthy();
    expect(screen.queryByLabelText("Allocation %")).toBeNull();
  });

  it("lets an editor without role rights edit % but not the role", async () => {
    setup({ canEdit: true, canSetRole: false });
    await openDrawer();
    expect(screen.getByLabelText("Allocation %")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Project role" })).toBeNull();
  });

  it("links a named other project to its staffing screen with the person's drawer", async () => {
    allocation = async () =>
      json([total({ other: 0, projects: [{ projectId: "p1", name: "Apollo", key: "APO", percent: 60, isThisProject: true }, { projectId: "p4", name: "Delta", key: "DLT", percent: 50, isThisProject: false }] })]);
    setup();
    const panel = await openDrawer();
    const link = within(panel).getByRole("link", { name: "Delta" });
    expect(link.getAttribute("href")).toBe("/acme/projects/DLT/pm-dashboard/staffing?member=u-p");
    expect(within(panel).queryByText("Other")).toBeNull();
  });
});

describe("?member deep link", () => {
  it("opens the person's drawer, and closing it drops the parameter", async () => {
    nav.search = "member=u-p";
    setup();
    expect(await screen.findByRole("region", { name: "Allocation across projects" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/acme/projects/P1/pm-dashboard/staffing", { scroll: false }));
  });

  it("refetches a warm roster that predates the person, then opens", async () => {
    nav.search = "member=u-q";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    client.setQueryData(["org", "acme", "staffing", "p1"], [row({})]);
    staffRows = [row({}), row({ id: "pm-q", orgMemberId: "om-q", userId: "u-q", name: "Quinn" })];
    allocation = async () => json([total(), total({ orgMemberId: "om-q", projectMemberId: "pm-q" })]);
    setup({ client });
    expect(await screen.findByRole("region", { name: "Allocation across projects" })).toBeTruthy();
    expect(screen.getAllByText("Quinn").length).toBeGreaterThan(0);
  });
});
