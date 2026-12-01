// @vitest-environment jsdom
// The pipeline loads once per mount (no background refresh), so the only error
// it can show is a first-load one: the shared LoadError with "Try again".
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
vi.mock("./contact-detail-sheet", () => ({ ContactDetailSheet: () => null }));
vi.mock("./contact-card", () => ({ ContactCard: ({ contact }: { contact: { name: string } }) => <div>{contact.name}</div> }));

import { PipelineBoard } from "./pipeline-board";

const CONTACT = {
  id: "c1", orgId: "o1", name: "Loaded contact", email: null, phone: null, company: null, title: null,
  stage: "LEAD", dealValue: null, ownerId: null, notes: null, customFields: {}, sortOrder: 0,
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
};

let contactsStatus = 200;
beforeEach(() => {
  contactsStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith("/crm/contacts")) {
        return contactsStatus === 200
          ? new Response(JSON.stringify([CONTACT]), { status: 200 })
          : new Response(JSON.stringify({ error: `HTTP ${contactsStatus}` }), { status: contactsStatus });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const tryAgain = () => screen.queryByRole("button", { name: "Try again" });

describe("PipelineBoard: a failed load", () => {
  for (const status of [500, 403]) {
    it(`a ${status} on first load is a LoadError, and Try again recovers`, async () => {
      contactsStatus = status;
      render(<PipelineBoard orgId="o1" />);
      await vi.waitFor(() => expect(tryAgain()).not.toBeNull(), { timeout: 5000 });
      expect(screen.getByText("Failed to load pipeline")).toBeTruthy();

      contactsStatus = 200;
      fireEvent.click(tryAgain()!);
      await screen.findByText("Loaded contact", {}, { timeout: 5000 });
      expect(tryAgain()).toBeNull();
    });
  }
});
