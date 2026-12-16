// @vitest-environment jsdom
//
// USMCPO-58 1b: the Team layout toggle on project settings. Shown only to
// those who may change it; saves `{ settings: { teamLayout } }` through the
// project PUT and refreshes; rolls back on a refusal.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const { refresh, toastError, toastSuccess } = vi.hoisted(() => ({ refresh: vi.fn(), toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
  usePathname: () => "/acme/projects/APL/settings",
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("@/components/providers/permissions-provider", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, usePermissions: () => ({ can: () => true }) };
});

import { ProjectSettingsClient } from "./project-settings-client";

function renderSettings(over: { teamLayout?: boolean; canManageTeamLayout?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProjectSettingsClient
        orgId="o1"
        orgSlug="acme"
        projectId="p1"
        projectName="Apollo"
        projectKey="APL"
        projectDescription=""
        enabledFeatures={[]}
        disabledBoardTypes={[]}
        boards={[]}
        hiddenBoardIds={[]}
        krLinkTypeId={null}
        objectiveLinkTypeId={null}
        teamScopedAccess={false}
        closingRule={null}
        {...over}
      />
    </QueryClientProvider>,
  );
}

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  vi.clearAllMocks();
});

/** Every PUT to the project, by body. */
function stubFetch(projectPutStatus = 200) {
  const puts: unknown[] = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/v1/orgs/o1/projects/p1" && init?.method === "PUT") {
      puts.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify(projectPutStatus === 200 ? {} : { error: "Only a project manager or org admin can turn Team layout on or off." }), {
        status: projectPutStatus,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return puts;
}

describe("Team layout toggle", () => {
  it("is not shown without canManageTeamLayout", () => {
    stubFetch();
    renderSettings();
    expect(screen.queryByRole("switch", { name: "Use Team layout" })).toBeNull();
    expect(screen.queryByText("Team layout")).toBeNull();
  });

  it("on success PUTs { settings: { teamLayout: true } } and refreshes", async () => {
    const puts = stubFetch();
    renderSettings({ canManageTeamLayout: true });
    const toggle = screen.getByRole("switch", { name: "Use Team layout" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(puts).toEqual([{ settings: { teamLayout: true } }]);
    expect(toastSuccess).toHaveBeenCalledWith("Team layout on");
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("turning it off PUTs false", async () => {
    const puts = stubFetch();
    renderSettings({ canManageTeamLayout: true, teamLayout: true });
    await userEvent.setup().click(screen.getByRole("switch", { name: "Use Team layout" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(puts).toEqual([{ settings: { teamLayout: false } }]);
  });

  it("on 403 rolls back and shows the error", async () => {
    const puts = stubFetch(403);
    renderSettings({ canManageTeamLayout: true });
    const toggle = screen.getByRole("switch", { name: "Use Team layout" });
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(puts).toHaveLength(1);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(refresh).not.toHaveBeenCalled();
  });

  // #1511 review fix 5: under Team layout, "Default Boards" only seeds More's
  // hidden list; a board turned off still opens from its team tab.
  describe("Default Boards help text", () => {
    const teamText = /With Team layout on, this only sets which boards start hidden in the More menu/;
    const stripText = /Turning one off hides the tab/;

    it("switch off: today's text", () => {
      stubFetch();
      renderSettings();
      expect(screen.getByText(stripText)).toBeInTheDocument();
      expect(screen.queryByText(teamText)).toBeNull();
    });

    it("switch on: the Team layout text, also for someone who cannot change the switch", () => {
      stubFetch();
      renderSettings({ teamLayout: true });
      expect(screen.getByText(teamText)).toHaveTextContent("still opens from its Sprint, Backlog");
      expect(screen.queryByText(stripText)).toBeNull();
    });

    it("follows the toggle at once", async () => {
      stubFetch();
      renderSettings({ canManageTeamLayout: true });
      await userEvent.setup().click(screen.getByRole("switch", { name: "Use Team layout" }));
      expect(screen.getByText(teamText)).toBeInTheDocument();
    });
  });
});
