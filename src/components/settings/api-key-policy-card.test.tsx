// @vitest-environment jsdom
//
// "Who can create API keys". Proves:
//   - a security admin saves the whole policy through PUT /api-keys/policy,
//     as one body (the switch and the blocked roles), then refreshes the page;
//   - Save is offered only once something changed;
//   - with the switch off, the role toggles can't be changed;
//   - a key admin without SECURITY_MANAGE sees it read-only: nothing to change, nothing to save;
//   - OWNER and ADMIN are fixed rows, never toggles.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiKeyPolicyCard, MEMBER_KEYS_SWITCH_LABEL, roleToggleLabel } from "./api-key-policy-card";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), usePathname: () => "/acme/settings/api-keys", useParams: () => ({ orgSlug: "acme" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));

const ORG_ID = "org-123";
const wrap = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

function mockFetch() {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => JSON.parse(String(init?.body ?? "{}")),
    text: async () => String(init?.body ?? "{}"),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ApiKeyPolicyCard, as a security admin", () => {
  it("turning Member off and saving PUTs the whole policy, then refreshes the page", async () => {
    const fetchMock = mockFetch();
    wrap(<ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: ["GUEST"] }} canEdit />);

    const save = screen.getByRole("button", { name: "Save API key policy" });
    expect(save).toBeDisabled(); // nothing changed yet

    const member = screen.getByRole("switch", { name: roleToggleLabel("MEMBER") });
    expect(member).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: roleToggleLabel("GUEST") })).toHaveAttribute("aria-checked", "false");
    fireEvent.click(member);
    expect(member).toHaveAttribute("aria-checked", "false");
    expect(save).toBeEnabled();

    fireEvent.click(save);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/v1/orgs/${ORG_ID}/api-keys/policy`);
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({
      memberApiKeysEnabled: true,
      blockedRoles: ["MEMBER", "GUEST"],
      // The policy the card was built on: the route refuses the save if it moved on.
      expected: { memberApiKeysEnabled: true, blockedRoles: ["GUEST"] },
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    // Saved: nothing left to save.
    await waitFor(() => expect(screen.getByRole("button", { name: "Save API key policy" })).toBeDisabled());
  });

  it("a 409 (the policy changed since the card loaded) shows the stored policy and drops the edit", async () => {
    const fetchMock = vi.fn(async () => {
      const body = { status: 409, code: "conflict", detail: "Someone changed it", current: { memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] } };
      return {
        ok: false,
        status: 409,
        statusText: "Conflict",
        headers: new Headers({ "content-type": "application/problem+json" }),
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    wrap(<ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: [] }} canEdit />);

    fireEvent.click(screen.getByRole("switch", { name: roleToggleLabel("MEMBER") }));
    fireEvent.click(screen.getByRole("button", { name: "Save API key policy" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: roleToggleLabel("VIEWER") })).toHaveAttribute("aria-checked", "false"));
    expect(screen.getByRole("switch", { name: roleToggleLabel("MEMBER") })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "Save API key policy" })).toBeDisabled();
    expect(refresh).toHaveBeenCalled();
  });

  it("with the switch off, the role toggles can't be changed", () => {
    wrap(<ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: [] }} canEdit />);
    const member = screen.getByRole("switch", { name: roleToggleLabel("MEMBER") });
    expect(member).toBeEnabled();
    fireEvent.click(screen.getByRole("switch", { name: MEMBER_KEYS_SWITCH_LABEL }));
    expect(member).toBeDisabled();
  });

  it("OWNER and ADMIN are fixed rows, not toggles", () => {
    wrap(<ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: [] }} canEdit />);
    // The master switch and one per blockable role.
    expect(screen.getAllByRole("switch")).toHaveLength(5);
    expect(screen.queryByRole("switch", { name: /owner|^admin/i })).toBeNull();
    expect(screen.getAllByText("Always")).toHaveLength(2);
  });
});

describe("ApiKeyPolicyCard, read-only for a key admin without SECURITY_MANAGE", () => {
  it("shows the policy with every toggle disabled and no Save", () => {
    wrap(<ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: ["VIEWER"] }} canEdit={false} />);
    for (const sw of screen.getAllByRole("switch")) expect(sw).toBeDisabled();
    expect(screen.getByRole("switch", { name: roleToggleLabel("VIEWER") })).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("button", { name: "Save API key policy" })).toBeNull();
    expect(screen.getByText("Ask a security admin to change this.")).toBeInTheDocument();
  });
});

describe("ApiKeyPolicyCard, when the parent loads a newer policy", () => {
  // The Security page keeps the card mounted while its settings reload after the
  // API keys page saved. A card stuck on the old values would PUT them back and
  // re-allow the role that was just blocked.
  const qcWrap = (qc: QueryClient, ui: ReactNode) => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;

  it("shows the newer policy, and Save sends it rather than the old one", async () => {
    const fetchMock = mockFetch();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      qcWrap(qc, <ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: [] }} canEdit />),
    );
    rerender(
      qcWrap(qc, <ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: ["MEMBER"] }} canEdit />),
    );
    expect(screen.getByRole("switch", { name: roleToggleLabel("MEMBER") })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: "Save API key policy" })).toBeDisabled();

    fireEvent.click(screen.getByRole("switch", { name: roleToggleLabel("GUEST") }));
    fireEvent.click(screen.getByRole("button", { name: "Save API key policy" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      memberApiKeysEnabled: true,
      blockedRoles: ["MEMBER", "GUEST"],
      // Judged against the newer policy, not the one the card first loaded.
      expected: { memberApiKeysEnabled: true, blockedRoles: ["MEMBER"] },
    });
  });

  it("drops unsaved edits made on top of the old policy", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      qcWrap(qc, <ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: [] }} canEdit />),
    );
    fireEvent.click(screen.getByRole("switch", { name: roleToggleLabel("VIEWER") }));
    rerender(
      qcWrap(qc, <ApiKeyPolicyCard orgId={ORG_ID} initial={{ memberApiKeysEnabled: true, blockedRoles: ["MEMBER"] }} canEdit />),
    );
    expect(screen.getByRole("switch", { name: roleToggleLabel("VIEWER") })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: roleToggleLabel("MEMBER") })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: "Save API key policy" })).toBeDisabled();
  });
});

describe("ApiKeyPolicyCard on the Security page", () => {
  it("saves without refreshing the page, so the Security form keeps its unsaved edits", async () => {
    const fetchMock = mockFetch();
    wrap(
      <ApiKeyPolicyCard
        orgId={ORG_ID}
        initial={{ memberApiKeysEnabled: true, blockedRoles: [] }}
        canEdit
        refreshPageOnSave={false}
      />,
    );
    fireEvent.click(screen.getByRole("switch", { name: roleToggleLabel("MEMBER") }));
    fireEvent.click(screen.getByRole("button", { name: "Save API key policy" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Save API key policy" })).toBeDisabled());
    expect(refresh).not.toHaveBeenCalled();
  });
});
