// @vitest-environment jsdom
// USMCPO-96: "A team" in the Save filter dialog. A long team name (80
// characters, no spaces) made the trigger as wide as the name, and the dialog
// scrolled sideways. Now the trigger stops at the form (which can shrink in the
// dialog's grid) with the full name in its tooltip.
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const LONG = "W".repeat(80);

vi.mock("@/components/providers/permissions-provider", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  usePermissions: () => ({ can: () => true }),
}));
vi.mock("@/hooks/use-project-teams", () => ({
  useProjectTeams: (_org: string, projectId: string) => ({
    data: projectId ? [{ id: "t-al", name: "Alpha" }, { id: "t-long", name: LONG }] : [],
    isLoading: false,
  }),
}));
vi.mock("./use-saved-filters", () => ({
  apiErrorText: () => "error",
  useSavedFilterMutations: () => ({ create: { mutateAsync: vi.fn(), isPending: false }, update: { mutateAsync: vi.fn(), isPending: false } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SaveFilterDialog } from "./save-filter-dialog";

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
    // @ts-expect-error no-op pointer-capture stubs for jsdom
    if (!Element.prototype[m]) Element.prototype[m] = () => {};
  }
});
afterEach(cleanup);

const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);

describe("SaveFilterDialog — long team name (USMCPO-96)", () => {
  it("the team picker stops at the form with the full name in its tooltip", async () => {
    render(
      <SaveFilterDialog
        orgId="o1"
        open
        onOpenChange={vi.fn()}
        cql="assignee = me"
        projects={[{ id: "p1", key: "LT", name: "Long teams" }]}
        members={[]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /A team/ }));
    await user.click(screen.getByLabelText("Project"));
    await user.click(await screen.findByRole("option", { name: "LT · Long teams" }));
    const team = await screen.findByLabelText("Team");
    await user.click(team);
    await user.click(await screen.findByRole("option", { name: LONG }));
    await waitFor(() => expect(team.querySelector("span[title]")).toHaveAttribute("title", LONG));
    expect(cls(team)).toContain("max-w-full");
    expect(cls(screen.getByLabelText("Project"))).toContain("max-w-full");
    expect(cls(team.closest("form"))).toContain("min-w-0");
  });
});
