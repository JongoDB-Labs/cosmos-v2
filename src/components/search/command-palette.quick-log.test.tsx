// @vitest-environment jsdom
//
// ⌘K, Enter, type, then Enter (a to-do) or ⌘Enter (logged as done): the whole
// flow through the real palette and form, from the title box, against a small
// fake API. The requests it receives are the evidence.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster, toast } from "sonner";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
  // @ts-expect-error — no-op pointer-capture stubs for jsdom
  Element.prototype[m] ??= () => {};
}
window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;

const nav = vi.hoisted(() => ({ push: vi.fn(), path: "/acme/projects/FSC/boards/b1" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(),
}));

import { CommandPalette } from "./command-palette";
import { splitTime } from "./quick-log";
import { localDateString } from "@/lib/time/local-date";
import { DrawerProvider } from "@/components/drawers/drawer-provider";
import { PermissionsProvider } from "@/components/providers/permissions-provider";
import { Permission, RolePermissions, permissionNames } from "@/lib/rbac/permissions";
import { setNewWorkItemContext } from "@/lib/boards/new-work-item-context";

const AAA = { id: "p-aaa", key: "AAA", name: "First" };
const FSC = { id: "p-fsc", key: "FSC", name: "Here" };
const ZED = { id: "p-zed", key: "ZED", name: "Other" };
const STATUSES = [
  { key: "todo", name: "To Do", sortOrder: 0, category: "TODO" },
  { key: "doing", name: "Doing", sortOrder: 1, category: "IN_PROGRESS" },
  { key: "dropped", name: "Dropped", sortOrder: 2, category: "CANCELLED" },
  // The done lane is deliberately not called "done".
  { key: "shipped", name: "Shipped", sortOrder: 3, category: "DONE" },
];

type Reply = { status: number; body: unknown };
type Handler = (url: string, init?: RequestInit) => unknown;
const ok = (body: unknown): Reply => ({ status: 200, body });
const problem = (status: number, detail: string): Reply => ({ status, body: { detail } });

/** Path tail (after the org) -> reply. A test overrides only what it is about. */
let api: Record<string, Handler>;
let sent: { method: string; url: string; body: Record<string, unknown> }[];
const items = () => sent.filter((r) => r.method === "POST" && r.url.endsWith("/work-items"));
const times = () => sent.filter((r) => r.method === "POST" && r.url.endsWith("/time-entries"));
const deletes = () => sent.filter((r) => r.method === "DELETE");

beforeEach(() => {
  nav.path = "/acme/projects/FSC/boards/b1";
  nav.push.mockClear();
  localStorage.clear();
  sent = [];
  api = {
    "GET /me": () => ok({ id: "u-me", email: "me@x.co", displayName: "Me Myself" }),
    "GET /projects": () => ok([AAA, FSC, ZED]),
    "GET /members": () => ok([{ userId: "u-me", user: { displayName: "Me Myself" } }, { userId: "u-2", user: { displayName: "Bo" } }]),
    "GET /work-item-types": () => ok([{ id: "t-task", key: "software.task", name: "Task", isBuiltIn: true, sortOrder: 0 }]),
    "GET /statuses": () => ok(STATUSES),
    "GET /boards": () => ok([{ id: "b0", columns: [] }, { id: "b1", columns: [{ key: "doing", sortOrder: 1 }, { key: "todo", sortOrder: 0 }] }]),
    "POST /work-items": (url, init) => {
      const body = JSON.parse(String(init!.body));
      return { status: 201, body: { id: `item-${items().length}`, ticketNumber: 122 + items().length, projectId: url.split("/projects/")[1].split("/")[0], assigneeId: body.assigneeId, title: body.title } };
    },
    "POST /time-entries": () => ({ status: 201, body: { id: "time-1" } }),
    "DELETE item": () => ({ status: 204, body: null }),
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : {} });
    const key = method === "DELETE" ? "DELETE item" : `${method} /${url.split("/").pop()}`;
    const reply = (await (api[key] ?? (() => ok([])))(url, init)) as Reply;
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status });
  }));
});
afterEach(() => {
  cleanup();
  toast.dismiss();
  setNewWorkItemContext(null);
  vi.unstubAllGlobals();
});

type Role = "ADMIN" | "MEMBER";
function app(role: Role, without: bigint = 0n) {
  const orgs = [{ id: "org-1", slug: "acme" }, { id: "org-2", slug: "globex" }];
  return (
    <PermissionsProvider orgs={orgs.map((o) => ({ ...o, role, permissions: permissionNames(RolePermissions[role] & ~without) }))}>
      <DrawerProvider>
        <CommandPalette orgs={orgs} />
        <Toaster />
      </DrawerProvider>
    </PermissionsProvider>
  );
}
function renderApp(role: Role = "ADMIN", without: bigint = 0n) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(app(role, without), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { user: userEvent.setup(), rerender: () => view.rerender(app(role, without)) };
}
type User = ReturnType<typeof userEvent.setup>;

const titleBox = () => screen.getByPlaceholderText("Work item title…");
/** ⌘K, Enter, type: the keyboard only, as a person does it. */
async function openAndType(user: User, title: string) {
  await user.keyboard("{Meta>}k{/Meta}");
  await screen.findByPlaceholderText(/Search everything/);
  await user.keyboard("{Enter}");
  expect(titleBox()).toHaveFocus();
  await user.keyboard(title);
}
const ENTER = "{Enter}";
const CMD_ENTER = "{Meta>}{Enter}{/Meta}";
const tick = (ms = 60) => act(() => new Promise((r) => setTimeout(r, ms)));
/** A reply the test lets go of when it likes. */
function held(reply: Reply) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  return { handler: () => gate.then(() => reply), release };
}

describe("the two keys, from the title box", () => {
  it("Enter creates a to-do: first open status, assigned to me, no completion, no label", async () => {
    const { user } = renderApp();
    await openAndType(user, "Call the vendor");
    await user.keyboard(ENTER);
    expect(await screen.findByText(/^Created/)).toBeInTheDocument();
    expect(items()).toHaveLength(1);
    expect(items()[0].body).toEqual({
      title: "Call the vendor", workItemTypeId: "t-task", columnKey: "todo", assigneeId: "u-me", dueDate: null,
    });
  });

  it.each([["⌘Enter", CMD_ENTER], ["Ctrl+Enter", "{Control>}{Enter}{/Control}"]])(
    "%s logs it as done now, under the done status whatever it's called",
    async (_name, keys) => {
      const before = Date.now();
      const { user } = renderApp();
      await openAndType(user, "Fixed the login page");
      await user.keyboard(keys);
      expect(await screen.findByText(/^Logged/)).toBeInTheDocument();
      expect(items()).toHaveLength(1);
      const { completedAt, ...body } = items()[0].body;
      expect(body).toEqual({
        title: "Fixed the login page", workItemTypeId: "t-task", columnKey: "shipped", assigneeId: "u-me", dueDate: null,
        tags: ["unplanned"], closeEvidenceNote: "Logged after the fact",
      });
      expect(Date.parse(String(completedAt))).toBeGreaterThanOrEqual(before);
      expect(Date.parse(String(completedAt))).toBeLessThanOrEqual(Date.now());
    },
  );

  it("on a Timeline, which offers its own full dialog too, still logs done work", async () => {
    // A Timeline publishes "New work item in FSC timeline…" (the full dialog).
    // Quick capture stays first, so the same keys work there; the dialog is next.
    setNewWorkItemContext({ scopeLabel: "FSC timeline", orgId: "org-1", projectId: "p-fsc", projectKey: "FSC", boardId: "b1" });
    const { user } = renderApp();
    await user.keyboard("{Meta>}k{/Meta}");
    await screen.findByPlaceholderText(/Search everything/);
    const rows = screen.getAllByRole("option").map((o) => o.textContent);
    expect(rows.slice(0, 2)).toEqual(["Create work item…", "New work item in FSC timeline…"]);
    await user.keyboard("{Enter}");
    expect(titleBox()).toHaveFocus();
    await user.keyboard("Fixed the login page");
    await user.keyboard(CMD_ENTER);
    expect(await screen.findByText(/^Logged/)).toBeInTheDocument();
    expect(items()).toHaveLength(1);
    expect(items()[0].body).toMatchObject({ columnKey: "shipped", tags: ["unplanned"] });
  });

  it("closes the palette, stays on the page, and links the item", async () => {
    const { user } = renderApp();
    await openAndType(user, "Fixed it");
    await user.keyboard(CMD_ENTER);
    const link = await screen.findByRole("link", { name: "FSC-123" });
    expect(link).toHaveAttribute("href", "/acme/work-items?item=FSC-123");
    // Its countdown bar lasts as long as it does, so Undo never looks expired early.
    expect(link.closest<HTMLElement>("[data-sonner-toast]")!.style.getPropertyValue("--toast-duration")).toBe("8000ms");
    await waitFor(() => expect(screen.queryByPlaceholderText("Work item title…")).toBeNull());
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("doesn't take what was typed to find the action as the title", async () => {
    const { user } = renderApp();
    await user.keyboard("{Meta>}k{/Meta}");
    await screen.findByPlaceholderText(/Search everything/);
    await user.keyboard(">create{Enter}");
    expect(titleBox()).toHaveValue("");
    await user.keyboard(ENTER);
    await tick();
    expect(items()).toHaveLength(0);
  });

  it("says what each key does", async () => {
    const { user } = renderApp();
    await openAndType(user, "x");
    expect(screen.getByText(/↵ creates a to-do · Ctrl\+↵ logs it as done now, labelled “unplanned”/)).toBeInTheDocument();
  });

  it("leaves Enter to an input method that is composing text", async () => {
    const { user } = renderApp();
    await openAndType(user, "x");
    fireEvent.keyDown(titleBox(), { key: "Enter", isComposing: true });
    await tick();
    expect(items()).toHaveLength(0);
  });
});

describe("the project", () => {
  const savedTo = () => items()[0].url;

  it("is the one you're in, even though the list arrives later with another first", async () => {
    const projects = held(ok([AAA, FSC, ZED]));
    api["GET /projects"] = projects.handler;
    const { user } = renderApp();
    await openAndType(user, "x");
    projects.release();
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue(FSC.id));
    await user.keyboard(ENTER);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(savedTo()).toContain("/projects/p-fsc/");
  });

  it("off a project page, is the last one saved to in this org, else the first", async () => {
    nav.path = "/acme";
    const { user } = renderApp();
    await openAndType(user, "one");
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue(AAA.id));
    await user.selectOptions(screen.getByLabelText("Project"), ZED.id);
    await user.click(titleBox());
    await user.keyboard(CMD_ENTER);
    await screen.findByText(/^Logged/);
    expect(savedTo()).toContain("/projects/p-zed/");

    await openAndType(user, "two");
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue(ZED.id));
    await user.keyboard(CMD_ENTER);
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(items()[1].url).toContain("/projects/p-zed/");
  });

  it("is remembered per org, and one org's projects are never offered in another", async () => {
    nav.path = "/acme";
    localStorage.setItem("cosmos:quick-log:last-project:org-1", ZED.id);
    api["GET /projects"] = (url) => ok(url.includes("org-2") ? [{ id: "g-1", key: "GLO", name: "G" }, { ...ZED, name: "Same id" }] : [AAA, ZED]);
    const { user, rerender } = renderApp();
    await openAndType(user, "x");
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue(ZED.id));
    await user.keyboard("{Escape}");
    nav.path = "/globex";
    rerender();
    await openAndType(user, "x");
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue("g-1"));
    expect(screen.queryByText(/AAA/)).toBeNull();
  });

  it("on a project page can still be changed", async () => {
    const { user } = renderApp();
    await openAndType(user, "x");
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue(FSC.id));
    await user.selectOptions(screen.getByLabelText("Project"), AAA.id);
    await user.click(titleBox());
    await user.keyboard(ENTER);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(savedTo()).toContain("/projects/p-aaa/");
  });

  it("with no done status says so instead of guessing, and keeps the text", async () => {
    api["GET /statuses"] = () => ok(STATUSES.filter((s) => s.category !== "DONE"));
    const { user } = renderApp();
    await openAndType(user, "Fixed it");
    await user.keyboard(CMD_ENTER);
    expect(await screen.findByRole("alert")).toHaveTextContent("FSC has no done status");
    expect(items()).toHaveLength(0);
    expect(titleBox()).toHaveValue("Fixed it");
  });

  it("whose boards have no columns still takes a to-do, in its first open status", async () => {
    api["GET /boards"] = () => ok([{ id: "b0", columns: [] }, { id: "retro", columns: [{ key: "went-well", sortOrder: 0 }] }]);
    const { user } = renderApp();
    await openAndType(user, "x");
    await user.keyboard(ENTER);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(items()[0].body.columnKey).toBe("todo");
  });
});

describe("nothing typed is lost, and nothing is saved twice", () => {
  it.each(["GET /projects", "GET /members", "GET /me", "GET /work-item-types"])(
    "Enter before %s has loaded waits, then saves to the right project, assigned to me",
    async (slow) => {
      const gate = held((await api[slow]("")) as Reply);
      api[slow] = gate.handler;
      const { user } = renderApp();
      await openAndType(user, "Quick");
      await user.keyboard(CMD_ENTER);
      await tick();
      expect(items()).toHaveLength(0);
      gate.release();
      await screen.findByText(/^Logged/);
      expect(items()).toHaveLength(1);
      expect(items()[0].url).toContain("/projects/p-fsc/");
      expect(items()[0].body).toMatchObject({ title: "Quick", assigneeId: "u-me" });
    },
  );

  it("a second press and a held key make one item", async () => {
    const save = held(ok({ id: "i", ticketNumber: 1, projectId: FSC.id, assigneeId: "u-me" }));
    api["POST /work-items"] = save.handler;
    const { user } = renderApp();
    await openAndType(user, "Once");
    const box = titleBox();
    // One batch, so the second press lands before the first has rendered.
    act(() => {
      fireEvent.keyDown(box, { key: "Enter", metaKey: true });
      fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    });
    for (let i = 0; i < 5; i++) fireEvent.keyDown(box, { key: "Enter", metaKey: true, repeat: true });
    await waitFor(() => expect(items()).toHaveLength(1));
    fireEvent.keyDown(box, { key: "Enter" });
    save.release();
    await screen.findByText(/^Logged/);
    await tick();
    expect(items()).toHaveLength(1);
  });

  it("the Enter that opened the form, still held, doesn't save", async () => {
    const { user } = renderApp();
    await openAndType(user, "x");
    fireEvent.keyDown(titleBox(), { key: "Enter", repeat: true });
    await tick();
    expect(items()).toHaveLength(0);
  });

  it("a failed save keeps the text, shows the server's reason, and can be tried again", async () => {
    const works = api["POST /work-items"];
    api["POST /work-items"] = () => problem(400, "A Story needs a sprint.");
    const { user } = renderApp();
    await openAndType(user, "Precious words");
    await user.keyboard(CMD_ENTER);
    expect(await screen.findByRole("alert")).toHaveTextContent("A Story needs a sprint.");
    expect(titleBox()).toHaveValue("Precious words");
    expect(titleBox()).toHaveFocus();

    api["POST /work-items"] = works;
    await user.keyboard(CMD_ENTER);
    await screen.findByText(/^Logged/);
    expect(items()).toHaveLength(2);
    expect(items()[1].body.title).toBe("Precious words");
  });

  it("Escape and ⌘K can't close it mid-save, so a failure still has the text", async () => {
    const save = held(problem(500, ""));
    api["POST /work-items"] = save.handler;
    const { user } = renderApp();
    await openAndType(user, "Precious words");
    await user.keyboard(ENTER);
    await waitFor(() => expect(items()).toHaveLength(1));
    await user.keyboard("{Escape}{Meta>}k{/Meta}");
    save.release();
    await screen.findByRole("alert");
    expect(titleBox()).toHaveValue("Precious words");
  });

  it("projects that fail to load say so, and the next press tries again", async () => {
    const works = api["GET /projects"];
    api["GET /projects"] = () => problem(500, "");
    const { user } = renderApp();
    await openAndType(user, "Keep me");
    await user.keyboard(ENTER);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your projects");
    expect(titleBox()).toHaveValue("Keep me");
    api["GET /projects"] = works;
    await user.keyboard(ENTER);
    await screen.findByText(/^Created/);
    expect(items()[0].url).toContain("/projects/p-fsc/");
  });
});

describe("Undo", () => {
  it("deletes exactly the item just created", async () => {
    const { user } = renderApp("ADMIN");
    await openAndType(user, "Oops");
    await user.keyboard(CMD_ENTER);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Removed FSC-123")).toBeInTheDocument();
    expect(deletes().map((d) => d.url)).toEqual(["/api/v1/orgs/org-1/projects/p-fsc/work-items/item-1"]);
  });

  it("isn't offered to someone who may not delete", async () => {
    const { user } = renderApp("MEMBER");
    await openAndType(user, "Oops");
    await user.keyboard(CMD_ENTER);
    await screen.findByText(/^Logged/);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("that fails says the item is still there", async () => {
    api["DELETE item"] = () => { throw new TypeError("Failed to fetch"); };
    const { user } = renderApp("ADMIN");
    await openAndType(user, "Oops");
    await user.keyboard(CMD_ENTER);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Couldn't undo. FSC-123 is still there.")).toBeInTheDocument();
  });
});

describe("time at the end of a log", () => {
  it.each([
    ["fixed the login page 45m", "fixed the login page", 0.75],
    ["fixed it 1h 30m", "fixed it", 1.5],
    ["fixed it 1h30m", "fixed it", 1.5],
    ["fixed it 1.5h  ", "fixed it", 1.5],
    ["fixed it 20m", "fixed it", 0.33],
    ["measured 5m 45m", "measured 5m", 0.75],
  ])("%j is %j and %d h", (text, title, hours) => {
    expect(splitTime(text)).toEqual({ title, hours });
  });

  it.each(["fixed bug 45", "45m", "45m call with Bo", "drew it in 3D", "raised 5M", "planned the next 2w", "waited 30s", "nothing 0m", "ran 25h", "fixed v1.2m", "room B45m"])(
    "%j has no time in it",
    (text) => expect(splitTime(text)).toBeNull(),
  );

  it("is shown before saving, then logged for today on the item, billable, and out of the title", async () => {
    const { user } = renderApp();
    await openAndType(user, "Fixed the login page 45m");
    expect(screen.getByText("0.75 h today, billable")).toBeInTheDocument();
    await user.keyboard(CMD_ENTER);
    expect(await screen.findByText(/^Logged/)).toHaveTextContent("Logged FSC-123 with 0.75 h");
    expect(items()[0].body.title).toBe("Fixed the login page");
    expect(times().map((t) => t.body)).toEqual([{
      date: localDateString(), hours: 0.75, projectId: "p-fsc", workItemId: "item-1",
      description: "Fixed the login page", billableType: "BILLABLE",
    }]);
  });

  it("stays in a to-do's title: nothing has been done yet", async () => {
    const { user } = renderApp();
    await openAndType(user, "Call Bo 30m");
    await user.keyboard(ENTER);
    await screen.findByText(/^Created/);
    expect(items()[0].body.title).toBe("Call Bo 30m");
    expect(times()).toHaveLength(0);
  });

  it("stays in the title for someone who can't record time", async () => {
    const { user } = renderApp("MEMBER", Permission.TIME_CREATE);
    await openAndType(user, "Fixed it 45m");
    expect(screen.queryByText(/h today/)).toBeNull();
    await user.keyboard(CMD_ENTER);
    await screen.findByText(/^Logged/);
    expect(items()[0].body.title).toBe("Fixed it 45m");
    expect(times()).toHaveLength(0);
  });

  it("that can't be saved keeps the item and says so", async () => {
    api["POST /time-entries"] = () => problem(409, "That week is closed.");
    const { user } = renderApp();
    await openAndType(user, "Fixed it 45m");
    await user.keyboard(CMD_ENTER);
    expect(await screen.findByText(/^Logged/)).toHaveTextContent(
      "Logged FSC-123 but not its 0.75 h of time: That week is closed.",
    );
    expect(items()).toHaveLength(1);
    expect(deletes()).toHaveLength(0);
    // Undo then has only the item to remove.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Removed FSC-123");
    expect(deletes()).toHaveLength(1);
  });

  it("is removed by Undo too, with a reason, before the item", async () => {
    const { user } = renderApp();
    await openAndType(user, "Fixed it 45m");
    await user.keyboard(CMD_ENTER);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await screen.findByText("Removed FSC-123 and its time");
    expect(deletes().map((d) => [d.url.split("/org-1/")[1], d.body])).toEqual([
      ["time-entries/time-1", { reason: "Undone right after it was logged" }],
      ["projects/p-fsc/work-items/item-1", {}],
    ]);
  });

  it("that Undo can't remove keeps the item as well", async () => {
    api["DELETE item"] = (url) => (url.includes("time-entries") ? problem(400, "Only draft entries can be deleted") : { status: 204, body: null });
    const { user } = renderApp();
    await openAndType(user, "Fixed it 45m");
    await user.keyboard(CMD_ENTER);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await screen.findByText("Only draft entries can be deleted");
    expect(deletes()).toHaveLength(1);
  });

  it("says so when Undo removed the time but not the item", async () => {
    api["DELETE item"] = (url) => (url.includes("time-entries") ? { status: 204, body: null } : problem(403, "Access denied by policy"));
    const { user } = renderApp();
    await openAndType(user, "Fixed it 45m");
    await user.keyboard(CMD_ENTER);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await screen.findByText("The time was removed, but the item couldn't be deleted.");
  });

  it("takes away Undo from someone who may not remove time", async () => {
    const { user } = renderApp("ADMIN", Permission.TIME_DELETE);
    await openAndType(user, "Fixed it 45m");
    await user.keyboard(CMD_ENTER);
    await screen.findByText(/^Logged/);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});
