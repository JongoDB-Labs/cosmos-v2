// @vitest-environment jsdom
import { vi } from "vitest";
import { describeRefreshError } from "@/hooks/refresh-error-kit";

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
  useParams: () => ({ orgSlug: "acme" }),
}));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  return { ...(real as object), toast: Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts) };
});

import { CapacityPanel } from "./capacity-panel";

const PLANNING = {
  unit: "POINTS",
  goal: "Loaded sprint goal",
  committed: { total: 8, itemCount: 3 },
  current: { u1: 10 },
  suggestions: {},
  defaultCapacity: 10,
};

describeRefreshError({
  name: "Sprint Planning Capacity tab",
  view: () => <CapacityPanel orgId="o1" projectId="p1" intervalId="i1" />,
  content: "Loaded sprint goal",
  reads: { planning: (u) => u.includes("/intervals/i1/planning") },
  respond: () => PLANNING,
  toasts,
});
