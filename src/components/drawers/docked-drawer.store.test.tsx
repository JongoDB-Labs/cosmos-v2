// @vitest-environment jsdom
//
// The drawer writes the width it actually covers to a small store, so readers
// that are not CSS (the walkthrough card) follow the narrowed drawer, not the
// stored width (USMCPO-103).
import { describe, it, expect, vi, afterEach } from "vitest";
import { useEffect } from "react";
import { render, screen, cleanup, act } from "@testing-library/react";

vi.mock("@/lib/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("@/components/providers/permissions-provider", () => ({
  usePermissions: () => ({ can: () => true }),
}));
vi.mock("@/components/assistant/assistant-panel", () => ({ AssistantPanel: () => null }));
vi.mock("./panels/chat-panel", () => ({ ChatPanel: () => null }));
vi.mock("./panels/notes-panel", () => ({ NotesPanel: () => null }));
vi.mock("./panels/feedback-panel", () => ({ FeedbackPanel: () => null }));
vi.mock("./panels/meetings-panel", () => ({ MeetingsPanel: () => null }));

import { DrawerProvider, useDrawers } from "./drawer-provider";
import { DockedDrawer } from "./docked-drawer";
import { useDrawerShownWidth } from "./drawer-shown-width";

let api: ReturnType<typeof useDrawers>;
function Grab() {
  const d = useDrawers();
  useEffect(() => {
    api = d;
  });
  return null;
}
function Probe() {
  return <output data-testid="shown">{useDrawerShownWidth()}</output>;
}
const shownW = () => Number(screen.getByTestId("shown").textContent);

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true, writable: true });
});

describe("drawer shown-width store", () => {
  it("reads 320 at 920 / sidebar open / 460, 40 minimized, 0 after unmount", () => {
    Object.defineProperty(window, "innerWidth", { value: 920, configurable: true, writable: true });
    const { unmount } = render(
      <DrawerProvider>
        <Grab />
        <Probe />
        <DockedDrawer orgId="org-1" orgSlug="acme" userId="u1" sidebarWidth={256} />
      </DrawerProvider>,
    );
    act(() => api.open("assistant"));
    expect(shownW()).toBe(320);
    act(() => api.minimize());
    expect(shownW()).toBe(40);
    unmount();
    render(<Probe />);
    expect(shownW()).toBe(0);
  });
});
