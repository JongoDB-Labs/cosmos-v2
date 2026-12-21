import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { SignInProvidersManager } from "./sign-in-providers-manager";

const PINNED = "11111111-1111-4111-8111-111111111111";
const PARTNER = "22222222-2222-4222-8222-222222222222";
const MS_STATUS = {
  configured: true,
  enabled: true,
  clientId: "00000000-0000-4000-8000-000000000001",
  tenant: PINNED,
  trustedDomains: ["home.example"],
  envTrustedDomains: [],
  partnerTenants: [PARTNER],
  partnerDomains: ["partner.example"],
  revision: "rev-1",
  warnings: ["Microsoft sign-in also admits these partner directories: " + PARTNER],
};

type Call = { method: string; body: Record<string, unknown> | null };
let calls: Call[];
let getOk: boolean;
let putStatus: number;

beforeEach(() => {
  calls = [];
  getOk = true;
  putStatus = 200;
  toast.success.mockReset();
  toast.error.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
      if (method === "GET") {
        return getOk
          ? new Response(JSON.stringify({ providers: { microsoft: MS_STATUS, google: { configured: false, enabled: false, clientId: null, tenant: null } } }))
          : new Response("no", { status: 500 });
      }
      return putStatus === 200
        ? new Response(JSON.stringify({ ok: true }))
        : new Response(JSON.stringify({ error: "The sign-in settings changed since this page loaded them. Reload the page and try again." }), {
            status: putStatus,
          });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const saveButton = () => screen.getByRole("button", { name: "Save Microsoft sign-in" });

describe("Admin → Sign-in providers: partner fields", () => {
  it("prefills both partner lists and the warnings, and saves them with the loaded revision", async () => {
    render(<SignInProvidersManager />);
    expect(await screen.findByLabelText("Partner directories (tenant IDs)")).toHaveValue(PARTNER);
    expect(screen.getByLabelText("Partner email domains")).toHaveValue("partner.example");
    expect(screen.getByText(/also admits these partner directories/)).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT")!.body!;
    expect(put).toMatchObject({ partnerTenants: [PARTNER], partnerDomains: ["partner.example"], revision: "rev-1" });
  });

  it("never sends a list the form didn't load (an empty field there would clear it)", async () => {
    getOk = false;
    render(<SignInProvidersManager />);
    const id = await screen.findByLabelText("Application (client) ID");
    fireEvent.change(id, { target: { value: MS_STATUS.clientId } });
    fireEvent.change(screen.getByLabelText("Tenant"), { target: { value: PINNED } });
    fireEvent.change(document.getElementById("ms-secret")!, { target: { value: "s" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT")!.body!;
    expect(put).not.toHaveProperty("partnerTenants");
    expect(put).not.toHaveProperty("partnerDomains");
    expect(put).not.toHaveProperty("trustedDomains");
  });

  it("shows the reload message when someone else saved first", async () => {
    putStatus = 409;
    render(<SignInProvidersManager />);
    await screen.findByLabelText("Partner directories (tenant IDs)");
    fireEvent.click(saveButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(toast.error.mock.calls[0][0])).toMatch(/Reload the page/);
  });
});
