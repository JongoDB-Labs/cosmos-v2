// @vitest-environment jsdom
// The Plan capacity dialog must label capacity in the project's unit — story
// points for software projects, hours otherwise — because Start Sprint and the
// ceremony Capacity panel read the very same saved numbers in that unit. It
// used to always say "hours", so a software team typing 40 hours later saw
// 40 points. Until the unit is known nothing may be typed or saved.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, within } from "@testing-library/react";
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

vi.mock("./use-project-members", () => ({
  useProjectMembers: vi.fn(),
}));
vi.mock("@/hooks/use-project-teams", () => ({
  useProjectTeams: vi.fn(() => ({ data: [] })),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

import { CapacityDialog } from "./capacity-dialog";
import { StartSprintDialog } from "./start-sprint-dialog";
import { useProjectMembers } from "./use-project-members";
import { useProjectTeams } from "@/hooks/use-project-teams";
import { notifyError } from "@/lib/errors/notify";
import type { ProjectMemberRow } from "@/lib/intervals/allocatable-members";

const ALICE: ProjectMemberRow = {
  id: "pm1",
  userId: "u1",
  displayName: "Alice",
  email: "a@x.io",
  avatarUrl: null,
  isBot: false,
  teamIds: [],
};
const BOB: ProjectMemberRow = {
  id: "pm2",
  userId: "u2",
  displayName: "Bob",
  email: "b@x.io",
  avatarUrl: null,
  isBot: false,
  teamIds: [],
};

function planning(unit: "points" | "hours", current: Record<string, number> = {}) {
  return {
    unit,
    goal: "",
    committed: { total: 20, itemCount: 3 },
    current,
    suggestions: {} as Record<string, number>,
    defaultCapacity: unit === "points" ? 8 : 60,
  };
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

interface FetchSetup {
  planning?: unknown;
  planningStatus?: number;
  capacity?: unknown;
  capacityStatus?: number;
}

/** Route fetch by URL and method; record every call. */
function installFetch(setup: FetchSetup) {
  const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    if (u.endsWith("/planning")) {
      return jsonResponse(setup.planning ?? {}, setup.planningStatus ?? 200);
    }
    if (u.endsWith("/capacity") && method === "GET") {
      return jsonResponse(setup.capacity ?? [], setup.capacityStatus ?? 200);
    }
    return jsonResponse({}); // PUT /capacity, activate PUT
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function capacityPutBody(fetchMock: ReturnType<typeof installFetch>) {
  const call = fetchMock.mock.calls.find(
    ([url, init]) => String(url).endsWith("/capacity") && init?.method === "PUT",
  );
  const init = call?.[1] as RequestInit | undefined;
  return init?.body ? JSON.parse(init.body as string) : null;
}

function setMembers(members: ProjectMemberRow[]) {
  vi.mocked(useProjectMembers).mockReturnValue({ data: members } as ReturnType<
    typeof useProjectMembers
  >);
}

function renderDialog(
  props: Partial<{ viewerUserId: string; onClose: () => void; canEdit: boolean }> = {},
) {
  return render(
    <CapacityDialog
      orgId="o1"
      projectId="p1"
      intervalId="c1"
      intervalName="Sprint 5"
      canEdit={props.canEdit ?? true}
      viewerUserId={props.viewerUserId}
      onClose={props.onClose ?? (() => {})}
    />,
  );
}

const ROW = (userId: string, name: string, capacity: number) => ({
  userId,
  capacity,
  user: { id: userId, displayName: name },
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(useProjectTeams).mockReturnValue({ data: [] } as unknown as ReturnType<
    typeof useProjectTeams
  >);
});

describe("CapacityDialog unit labels", () => {
  it("labels capacity in story points in a software project", async () => {
    setMembers([ALICE]);
    installFetch({ planning: planning("points"), capacity: [ROW("u1", "Alice", 8)] });
    renderDialog();

    const alice = await screen.findByLabelText("Capacity (pts) for Alice");
    expect((alice as HTMLInputElement).value).toBe("8");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("8 pts")).toBeTruthy();
    expect(within(dialog).getByText(/Planned story points per member/)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/hrs|hours/);
  });

  it("labels capacity in hours in a non-software project", async () => {
    setMembers([ALICE]);
    installFetch({ planning: planning("hours"), capacity: [ROW("u1", "Alice", 8)] });
    renderDialog();

    const alice = await screen.findByLabelText("Capacity (hrs) for Alice");
    expect((alice as HTMLInputElement).value).toBe("8");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("8 hrs")).toBeTruthy();
    expect(within(dialog).getByText(/Planned hours per member/)).toBeTruthy();
  });

  it("saves the typed number unchanged, and Start Sprint reads it back in the same unit", async () => {
    setMembers([ALICE]);
    const fetchMock = installFetch({ planning: planning("points"), capacity: [] });
    const onClose = vi.fn();
    renderDialog({ onClose });

    const input = await screen.findByLabelText("Capacity (pts) for Alice");
    await userEvent.type(input, "13");
    await userEvent.click(screen.getByRole("button", { name: "Save capacity" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    const put = capacityPutBody(fetchMock);
    expect(put).toEqual({ entries: [{ userId: "u1", capacity: 13 }] });
    cleanup();

    // Start Sprint gets the saved rows back as `current` from /planning.
    const current = Object.fromEntries(
      put.entries.map((e: { userId: string; capacity: number }) => [e.userId, e.capacity]),
    );
    installFetch({ planning: planning("points", current) });
    render(
      <StartSprintDialog
        orgId="o1"
        projectId="p1"
        interval={{ id: "c1", name: "Sprint 5", goal: null }}
        onClose={() => {}}
        onStarted={() => {}}
      />,
    );

    const base = await screen.findByLabelText("Capacity (pts) for Alice");
    expect((base as HTMLInputElement).value).toBe("13");
    expect(screen.getByText("20 / 13 pts")).toBeTruthy();
    expect(screen.getByText(/Over capacity by 7 pts/)).toBeTruthy();
  });

  it.each([
    ["planning", { planning: {}, planningStatus: 500, capacity: [ROW("u1", "Alice", 8)] }],
    ["capacity", { planning: planning("points"), capacity: {}, capacityStatus: 500 }],
  ] as const)("blocks editing and saving when %s fails to load", async (_name, setup) => {
    setMembers([ALICE]);
    const fetchMock = installFetch(setup);
    renderDialog();

    expect(await screen.findByText(/Couldn't load capacity/)).toBeTruthy();
    expect(notifyError).toHaveBeenCalled();

    const save = screen.getByRole("button", { name: "Save capacity" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(save);

    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).not.toMatch(/pts|hrs|hours|story points/);
    expect(screen.queryByLabelText(/Capacity .* for Alice/)).toBeNull();
    expect(capacityPutBody(fetchMock)).toBeNull();
  });

  // The planning route answered 200 but with no unit, or one this dialog does
  // not know. Guessing "hours" here would save a software team's points as
  // hours, so it must be treated as a failed load.
  it.each([
    ["missing", { goal: "" }],
    ["unknown", { unit: "days" }],
  ] as const)("blocks editing and saving when the unit is %s", async (_name, plan) => {
    setMembers([ALICE]);
    const fetchMock = installFetch({ planning: plan, capacity: [ROW("u1", "Alice", 8)] });
    renderDialog();

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(notifyError).toHaveBeenCalled();

    const save = screen.getByRole("button", { name: "Save capacity" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(save);

    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).not.toMatch(/pts|hrs|hours|story points/);
    expect(screen.queryByLabelText(/Capacity .* for Alice/)).toBeNull();
    expect(capacityPutBody(fetchMock)).toBeNull();
  });

  it("announces a failed load and tells an editor why Save is off", async () => {
    setMembers([ALICE]);
    installFetch({ planning: {}, planningStatus: 500 });
    renderDialog();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Couldn't load capacity/);
    expect(alert.textContent).toMatch(/Saving is off until it loads/);
    expect(alert.textContent).toMatch(/Close this dialog and open it again/);
    // No button named in the text: editors see "Cancel", viewers "Close".
    expect(alert.textContent).not.toMatch(/Cancel/);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();

    const save = screen.getByRole("button", { name: "Save capacity" });
    expect(save.getAttribute("aria-describedby")).toBe(alert.id);
    expect(alert.id).not.toBe("");
  });

  it("shows a viewer the load error without talking about saving", async () => {
    setMembers([ALICE]);
    installFetch({ planning: {}, planningStatus: 500 });
    renderDialog({ canEdit: false });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Couldn't load capacity/);
    expect(alert.textContent).toMatch(/Close this dialog and open it again/);
    expect(alert.textContent).not.toMatch(/Sav/);
    // The footer button (the dialog's X is also named "Close").
    expect(
      screen.getAllByRole("button", { name: "Close" }).some((b) => b.textContent === "Close"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save capacity" })).toBeNull();
  });

  it("keeps other teams' saved rows when a team lead saves their own team", async () => {
    setMembers([ALICE, BOB]);
    vi.mocked(useProjectTeams).mockReturnValue({
      data: [
        {
          id: "tA",
          name: "Team A",
          key: null,
          members: [{ userId: "u1", displayName: "Alice", isLead: true }],
        },
        {
          id: "tB",
          name: "Team B",
          key: null,
          members: [{ userId: "u2", displayName: "Bob", isLead: false }],
        },
      ],
    } as unknown as ReturnType<typeof useProjectTeams>);
    const fetchMock = installFetch({
      planning: planning("points"),
      capacity: [ROW("u1", "Alice", 5), ROW("u2", "Bob", 9)],
    });
    const onClose = vi.fn();
    renderDialog({ viewerUserId: "u1", onClose });

    const alice = await screen.findByLabelText("Capacity (pts) for Alice");
    // Scoped to the lead's own team: Bob is not shown.
    expect(screen.queryByLabelText("Capacity (pts) for Bob")).toBeNull();
    await userEvent.clear(alice);
    await userEvent.type(alice, "6");
    await userEvent.click(screen.getByRole("button", { name: "Save capacity" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    expect(capacityPutBody(fetchMock).entries).toEqual(
      expect.arrayContaining([
        { userId: "u1", capacity: 6 },
        { userId: "u2", capacity: 9 },
      ]),
    );
  });
});

// USMCPO-96: a long team name must not widen the dialog. The select stops at
// its row (which can shrink inside the dialog grid) and its tooltip holds the
// picked team's name.
describe("CapacityDialog — long team name (USMCPO-96)", () => {
  const LONG = "W".repeat(80);
  it("the Team select stays in its row with the name in its tooltip", async () => {
    setMembers([ALICE, BOB]);
    vi.mocked(useProjectTeams).mockReturnValue({
      data: [
        { id: "tA", name: "Team A", key: null, members: [{ userId: "u1", displayName: "Alice", isLead: false }] },
        { id: "tL", name: LONG, key: null, members: [{ userId: "u2", displayName: "Bob", isLead: false }] },
      ],
    } as unknown as ReturnType<typeof useProjectTeams>);
    installFetch({ planning: planning("points"), capacity: [] });
    renderDialog();
    const select = await screen.findByLabelText("Team");
    expect(select).toHaveAttribute("title", "All teams");
    await userEvent.selectOptions(select, LONG);
    expect(select).toHaveAttribute("title", LONG);
    const c = (select.getAttribute("class") ?? "").split(/\s+/);
    expect(c).toEqual(expect.arrayContaining(["min-w-0", "max-w-full"]));
    expect((select.parentElement!.getAttribute("class") ?? "").split(/\s+/)).toContain("min-w-0");
  });
});
