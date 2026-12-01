// @vitest-environment jsdom
import { vi } from "vitest";
import { describeRefreshError } from "@/hooks/refresh-error-kit";

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/goals",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ orgSlug: "acme" }),
}));
vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  return { ...(real as object), toast: Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts) };
});

import { GoalsBoard } from "./goals-board";

const GOAL = {
  id: "g1", orgId: "o1", projectId: "p1", title: "Loaded goal", description: null, status: "ON_TRACK",
  progress: 30, progressMode: "MANUAL", targetDate: null, ownerId: null, sortOrder: 0,
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", links: [],
};

describeRefreshError({
  name: "GoalsBoard",
  view: () => <GoalsBoard orgId="o1" projectId="p1" />,
  content: "Loaded goal",
  reads: { goals: (u) => u.endsWith("/goals") },
  respond: (u) => (u.endsWith("/goals") ? [GOAL] : []),
  toasts,
});
