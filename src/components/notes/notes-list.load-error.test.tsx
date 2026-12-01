// @vitest-environment jsdom
// The notes list loads once per mount (no background refresh), so the only
// error it can show is a first-load one: the shared LoadError with "Try again".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("./note-editor", () => ({ NoteEditor: () => null }));
vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ orgId: "o1", orgSlug: "acme", role: "ADMIN", permissions: 0n, can: () => true }),
}));

import { NotesList } from "./notes-list";

const NOTE = {
  id: "n1", orgId: "o1", projectId: null, authorId: "u1", title: "Loaded note", content: "Body",
  visibility: "ORG", createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
};

let status = 200;
beforeEach(() => {
  status = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      status === 200
        ? new Response(JSON.stringify([NOTE]), { status: 200 })
        : new Response(JSON.stringify({ error: `HTTP ${status}` }), { status }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const tryAgain = () => screen.queryByRole("button", { name: "Try again" });

describe("NotesList: a failed load", () => {
  for (const s of [500, 403]) {
    it(`a ${s} on first load is a LoadError, and Try again recovers`, async () => {
      status = s;
      render(<NotesList orgId="o1" />);
      await vi.waitFor(() => expect(tryAgain()).not.toBeNull(), { timeout: 5000 });
      expect(screen.getByText("Failed to load notes")).toBeTruthy();

      status = 200;
      fireEvent.click(tryAgain()!);
      await screen.findByText("Loaded note", {}, { timeout: 5000 });
      expect(tryAgain()).toBeNull();
    });
  }
});
