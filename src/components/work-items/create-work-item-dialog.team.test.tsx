// @vitest-environment jsdom
// COSMOS-204, from a release train engineer: a story is handed to a TEAM
// before anyone on it picks it up, so "New work item" offers a Team picker that is
// separate from Assignees, and sends the choice with the create.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// The creator-as-default-assignee lookup needs React Query; these cases test
// other behaviour, so "no signed-in user yet" keeps the picker as it was.
vi.mock("@/lib/hooks/use-current-user", () => ({ useCurrentUserId: () => null }));
import { render, screen, waitFor, cleanup } from "@testing-library/react";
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

vi.mock("@/hooks/use-work-item-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-work-item-types")>()),
  useWorkItemTypes: vi.fn(),
}));
vi.mock("@/hooks/use-custom-fields", () => ({ useCustomFields: vi.fn() }));
vi.mock("@/lib/query/json-fetcher", () => ({ jsonFetch: vi.fn() }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CreateWorkItemDialog } from "./create-work-item-dialog";
import { useWorkItemTypes } from "@/hooks/use-work-item-types";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { jsonFetch } from "@/lib/query/json-fetcher";

const TEAMS = [
  { id: "team-cs", name: "Customer Success", members: [] },
  { id: "team-pl", name: "Platform", members: [] },
];

function postBody() {
  const call = vi
    .mocked(jsonFetch)
    .mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/work-items") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
  return call ? JSON.parse((call[1] as RequestInit).body as string) : null;
}

function mockApi(teams: unknown[]) {
  vi.mocked(jsonFetch).mockImplementation(((url: string, init?: RequestInit) => {
    if (url.endsWith("/teams")) return Promise.resolve(teams);
    if (url.endsWith("/boards")) {
      return Promise.resolve([{ id: "b1", columns: [{ key: "todo", name: "To Do" }] }]);
    }
    if (url.endsWith("/work-items") && init?.method === "POST") {
      return Promise.resolve({ id: "wi1", ticketNumber: 9 });
    }
    return Promise.resolve([]);
  }) as never);
}

beforeEach(() => {
  vi.mocked(useCustomFields).mockReturnValue({ fields: [] } as never);
  vi.mocked(useWorkItemTypes).mockReturnValue({
    types: [{ id: "t1", key: "software.task", name: "Task" }],
  } as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function fillRequired(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Title"), "Onboard the new region");
  await user.type(screen.getByLabelText(/planned start/i), "2026-07-01");
  await user.type(screen.getByLabelText(/planned end/i), "2026-07-15");
}

function renderDialog() {
  render(
    <CreateWorkItemDialog
      orgId="o1"
      open
      onOpenChange={vi.fn()}
      projects={[{ id: "p1", key: "ENG", name: "Engineering" }]}
      onCreated={vi.fn()}
    />,
  );
}

describe("CreateWorkItemDialog — Team (COSMOS-204)", () => {
  it("creates an item for a team with nobody assigned", async () => {
    mockApi(TEAMS);
    const user = userEvent.setup();
    renderDialog();

    const team = await screen.findByRole("combobox", { name: "Team" });
    await fillRequired(user);
    await user.selectOptions(team, "Customer Success");
    await user.click(screen.getByRole("button", { name: "Create work item" }));

    await waitFor(() => expect(postBody()).not.toBeNull());
    expect(postBody().teamId).toBe("team-cs");
    expect(postBody()).not.toHaveProperty("assigneeIds");
  });

  it("sends no team when none is picked", async () => {
    mockApi(TEAMS);
    const user = userEvent.setup();
    renderDialog();

    await screen.findByRole("combobox", { name: "Team" });
    await fillRequired(user);
    await user.click(screen.getByRole("button", { name: "Create work item" }));

    await waitFor(() => expect(postBody()).not.toBeNull());
    expect(postBody()).not.toHaveProperty("teamId");
  });

  it("hides the picker in a project with no teams", async () => {
    mockApi([]);
    renderDialog();

    await screen.findByLabelText("Title");
    await waitFor(() =>
      expect(vi.mocked(jsonFetch).mock.calls.some(([u]) => String(u).endsWith("/teams"))).toBe(true),
    );
    expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
  });
});

// USMCPO-58 1b-ii: Team layout seeds the picked team so a new item stays in the
// narrowed view. A seed only: editable, applied when the dialog opens, and
// never applied while it is open (that would wipe the half-filled form).
describe("CreateWorkItemDialog — initialTeamId seed (USMCPO-58)", () => {
  function renderSeeded(initialTeamId: string | undefined, open = true) {
    const ui = (team: string | undefined, isOpen: boolean) => (
      <CreateWorkItemDialog
        orgId="o1"
        open={isOpen}
        onOpenChange={vi.fn()}
        projects={[{ id: "p1", key: "ENG", name: "Engineering" }]}
        prefilledProjectId="p1"
        initialTeamId={team}
        onCreated={vi.fn()}
      />
    );
    const r = render(ui(initialTeamId, open));
    return { rerender: (team: string | undefined, isOpen = true) => r.rerender(ui(team, isOpen)) };
  }

  it("opens on the seeded team and sends it", async () => {
    mockApi(TEAMS);
    const user = userEvent.setup();
    renderSeeded("team-pl");
    const team = (await screen.findByRole("combobox", { name: "Team" })) as HTMLSelectElement;
    expect(team.value).toBe("team-pl");
    await fillRequired(user);
    await user.click(screen.getByRole("button", { name: "Create work item" }));
    await waitFor(() => expect(postBody()).not.toBeNull());
    expect(postBody().teamId).toBe("team-pl");
  });

  it("a new seed while open keeps the typed title and the team", async () => {
    mockApi(TEAMS);
    const user = userEvent.setup();
    const r = renderSeeded("team-pl");
    const team = (await screen.findByRole("combobox", { name: "Team" })) as HTMLSelectElement;
    await user.type(screen.getByLabelText("Title"), "Half typed");
    r.rerender("team-cs");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Half typed");
    expect(team.value).toBe("team-pl");
  });

  it("the next open uses the newest seed", async () => {
    mockApi(TEAMS);
    const r = renderSeeded("team-pl");
    await screen.findByRole("combobox", { name: "Team" });
    r.rerender("team-cs", false);
    r.rerender("team-cs", true);
    const team = (await screen.findByRole("combobox", { name: "Team" })) as HTMLSelectElement;
    await waitFor(() => expect(team.value).toBe("team-cs"));
  });
});

// USMCPO-96: the closed native select cuts a long name, so its tooltip holds
// the picked team's name ("No team" when none).
describe("CreateWorkItemDialog — long team name (USMCPO-96)", () => {
  const LONG = "W".repeat(80);
  it("the Team select's tooltip names the picked team", async () => {
    mockApi([...TEAMS, { id: "team-long", name: LONG, members: [] }]);
    const user = userEvent.setup();
    renderDialog();
    const team = await screen.findByRole("combobox", { name: "Team" });
    await waitFor(() => expect(team).toHaveAttribute("title", "No team"));
    await user.selectOptions(team, LONG);
    expect(team).toHaveAttribute("title", LONG);
  });
});
