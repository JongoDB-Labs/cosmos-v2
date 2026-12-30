// @vitest-environment jsdom
//
// The walkthrough card parks clear of the drawer. It used the drawer's STORED
// width, so once the drawer narrowed to fit a small window (USMCPO-103) the
// card kept 460px clear of a 320px drawer. It now reads what the drawer covers.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { TourProvider, useTour } from "../tour-provider";
import { TourCard } from "../tour-card";
import { setDrawerShownWidth } from "@/components/drawers/drawer-shown-width";
import type { Tour } from "@/lib/tours/types";

vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("@/lib/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("next/navigation", () => ({ usePathname: () => "/acme", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/providers/permissions-provider", () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock("@/components/drawers/drawer-provider", () => ({
  useDrawers: () => ({ isShown: true, minimized: false, width: 460 }),
}));

const TOUR: Tour = {
  id: "t1",
  name: "Test",
  summary: "",
  released: "2026-01-01",
  steps: [{ id: "a", title: "Step A", blurb: "", look: "" }],
};

function Starter() {
  const { start, tour } = useTour();
  return tour ? null : <button onClick={() => start(TOUR, 0)}>start</button>;
}

afterEach(() => {
  cleanup();
  act(() => setDrawerShownWidth(0));
});

describe("walkthrough card beside a narrowed drawer", () => {
  it("keeps clear of the width the drawer covers, not the stored width", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 204 }) as unknown as Response));
    act(() => setDrawerShownWidth(320));
    render(
      <TourProvider>
        <Starter />
        <TourCard orgId="o1" orgSlug="acme" />
      </TourProvider>,
    );
    fireEvent.click(screen.getByText("start"));
    const card = screen.getByRole("complementary", { name: /walkthrough, step 1 of 1/ });
    expect(card.style.right).toBe("336px");
  });
});
