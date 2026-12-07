// @vitest-environment jsdom
//
// The panel's side of the Confirm / Cancel buttons: it reads each preview's
// state for the open conversation only, cancels through its own endpoint,
// and after a Confirm whose reply never arrived it keeps reading the state
// until it settles, then reloads the conversation.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, act } from "@testing-library/react";

vi.mock("@/components/drawers/drawer-provider", () => ({ useDrawers: () => ({ seed: null, minimized: false }) }));
vi.mock("@/lib/hooks/use-dictation", () => ({ useDictation: () => ({ supported: false, listening: false, start: vi.fn(), stop: vi.fn() }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/acme" }));
vi.mock("@/lib/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("@/components/mentions/hooks", () => ({ useEntitySearch: () => ({ data: [], isFetching: false }) }));

import { AssistantPanel } from "./assistant-panel";

const future = new Date(Date.now() + 120_000).toISOString();
const conv = (id: string, title: string) => ({ id, title, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
const proposalMessage = (conversationId: string, confirmationId: string) => ({
  id: `m-${confirmationId}`, conversationId, role: "ASSISTANT", content: "Shall I?", toolCallId: null, createdAt: new Date().toISOString(),
  toolCalls: [{
    id: `tc-${confirmationId}`, name: "delete_note", arguments: { noteId: "n1" },
    result: { status: "confirmation_required", tool: "delete_note", change: { noteId: "n1" }, targetCount: 1, targetIds: ["n1"], expiresAt: future },
    proposal: { confirmationId, expiresAt: future, clickable: true },
  }],
});
const view = (id: string, state: string) => ({ id, state, clickable: true, toolName: "delete_note", args: { noteId: "n1" }, targets: [{ id: "n1", label: "Plan" }], expiresAt: future });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;
let routes: [RegExp, Handler][] = [];
const calls: { url: string; method: string; body?: string }[] = [];

beforeEach(() => {
  routes = [];
  calls.length = 0;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    // A route written with the `m` flag answers POST; any other, GET.
    for (const [re, h] of routes) if (re.test(url) && (init?.method ?? "GET") === (re.flags.includes("m") ? "POST" : "GET")) return h(url, init);
    return json({});
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const on = (re: RegExp, h: Handler) => routes.push([re, h]);

describe("AssistantPanel — proposal buttons", () => {
  it("reads the state of the open conversation's proposals and shows the buttons; Cancel posts to its endpoint and shows the decision", async () => {
    on(/\/assistant\/conversations$/, () => json([conv("c1", "First")]));
    on(/\/c1\/messages$/, () => json([proposalMessage("c1", "p1")]));
    on(/\/c1\/confirmations\?ids=p1$/, () => json([view("p1", "pending")]));
    on(/\/c1\/confirmations\/p1\/cancel$/m, () => json({ state: "cancelled", messageId: "r1", content: "Cancelled: delete note" }));
    render(<AssistantPanel orgId="o1" />);
    fireEvent.click(await screen.findByText("First"));
    const cancel = await screen.findByRole("button", { name: "Cancel delete note" });
    expect(screen.getByTestId("tool-call-chip").textContent).toContain("Plan (n1)");

    routes.unshift([/\/c1\/confirmations\?ids=p1$/, () => json([view("p1", "cancelled")])]);
    fireEvent.click(cancel);
    await screen.findByText("Cancelled: delete note");
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/c1/confirmations/p1/cancel"))).toBe(true);
    await waitFor(() => expect(screen.getByTestId("proposal-state").textContent).toBe("Cancelled"));
  });

  it("a state that arrives after the user switched conversations is dropped", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    on(/\/assistant\/conversations$/, () => json([conv("c1", "First"), conv("c2", "Second")]));
    on(/\/c1\/messages$/, () => json([proposalMessage("c1", "p1")]));
    on(/\/c2\/messages$/, () => json([proposalMessage("c2", "p1")]));
    on(/\/c1\/confirmations\?ids=p1$/, async () => {
      await gate;
      return json([view("p1", "pending")]);
    });
    on(/\/c2\/confirmations\?ids=p1$/, () => new Promise<Response>(() => {})); // never answers
    render(<AssistantPanel orgId="o1" />);
    fireEvent.click(await screen.findByText("First"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/c1/confirmations?ids=p1"))).toBe(true));
    fireEvent.click(screen.getByText("Second"));
    await screen.findByTestId("tool-call-chip");
    await act(async () => {
      release();
      await gate;
    });
    // c2's chip must not take c1's answer.
    expect(screen.queryByRole("button", { name: "Confirm delete note" })).toBeNull();
    expect(screen.getByTestId("proposal-controls").textContent).toBe("Loading…");
  });

  it("after a Confirm whose stream broke, it keeps reading the state until it settles, then reloads the conversation", async () => {
    let state = "pending";
    on(/\/assistant\/conversations$/, () => json([conv("c1", "First")]));
    let messageLoads = 0;
    on(/\/c1\/messages$/, () => {
      messageLoads++;
      return json([proposalMessage("c1", "p1")]);
    });
    on(/\/c1\/confirmations\?ids=p1$/, () => json([view("p1", state)]));
    on(/\/c1\/messages$/m, () => {
      state = "approved";
      // The stream closes without a `done`.
      return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
    render(<AssistantPanel orgId="o1" />);
    fireEvent.click(await screen.findByText("First"));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm delete note" }));
    const confirmPost = () => calls.find((c) => c.method === "POST" && c.url.endsWith("/c1/messages"));
    await waitFor(() => expect(confirmPost()).toBeDefined());
    expect(JSON.parse(confirmPost()!.body!)).toEqual({ confirmationId: "p1", decision: "confirm" });
    await waitFor(() => expect(screen.getByTestId("proposal-state").textContent).toBe("Confirming…"));
    const loadsBefore = messageLoads;
    state = "confirmed";
    await waitFor(() => expect(screen.getByTestId("proposal-state").textContent).toBe("Confirmed"), { timeout: 5_000 });
    await waitFor(() => expect(messageLoads).toBeGreaterThan(loadsBefore));
  });

  it.each([
    ["a 500", () => json({ error: "down" }, 500)],
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
  ] as const)("a failed state read (%s) is not retried on every render: a few spaced retries, then a typed-reply fallback", async (_l, fail) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    on(/\/assistant\/conversations$/, () => json([conv("c1", "First")]));
    on(/\/c1\/messages$/, () => json([proposalMessage("c1", "p1")]));
    on(/\/c1\/confirmations\?ids=p1$/, fail);
    const reads = () => calls.filter((c) => c.url.includes("/c1/confirmations?ids=")).length;
    render(<AssistantPanel orgId="o1" />);
    fireEvent.click(await screen.findByText("First"));
    await waitFor(() => expect(reads()).toBe(1));
    // Renders keep coming (the panel is live), but no new read before the retry is due.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(reads()).toBe(1);
    expect(screen.getByTestId("proposal-controls").textContent).toBe("Loading…");
    // Retries at 2 s, 4 s and 8 s, then none.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(reads()).toBe(4);
    expect(screen.getByTestId("proposal-controls").textContent).toBe("Couldn't load this proposal. Reply yes to confirm, or no to cancel.");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(reads()).toBe(4);
  });

  it("a read that fails once and then succeeds shows the buttons", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    on(/\/assistant\/conversations$/, () => json([conv("c1", "First")]));
    on(/\/c1\/messages$/, () => json([proposalMessage("c1", "p1")]));
    on(/\/c1\/confirmations\?ids=p1$/, () => (n++ === 0 ? json({}, 503) : json([view("p1", "pending")])));
    render(<AssistantPanel orgId="o1" />);
    fireEvent.click(await screen.findByText("First"));
    await waitFor(() => expect(n).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    expect(await screen.findByRole("button", { name: "Confirm delete note" })).toBeTruthy();
    expect(n).toBe(2);
  });

  it("a reply that leaves a proposal out is not re-asked on every state change", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    on(/\/assistant\/conversations$/, () => json([conv("c1", "First")]));
    on(/\/c1\/messages$/, () => json([proposalMessage("c1", "p1"), proposalMessage("c1", "p2")]));
    // Only p2 comes back, every time.
    on(/\/c1\/confirmations\?ids=/, () => json([view("p2", "pending")]));
    const asksFor = (id: string) => calls.filter((c) => /\/c1\/confirmations\?ids=/.test(c.url) && c.url.split("ids=")[1].split(",").includes(id)).length;
    render(<AssistantPanel orgId="o1" />);
    fireEvent.click(await screen.findByText("First"));
    await screen.findByRole("button", { name: "Confirm delete note" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(asksFor("p1")).toBe(4);
    expect(asksFor("p2")).toBe(1);
  });
});
