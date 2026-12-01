// @vitest-environment jsdom
import { vi } from "vitest";
import { describeRefreshError } from "@/hooks/refresh-error-kit";

vi.mock("@/lib/errors/notify", () => ({ notifyError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/milestones",
  useParams: () => ({ orgSlug: "acme" }),
}));
const toasts = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", async (orig) => {
  const real = (await orig()) as { toast: (...a: unknown[]) => unknown };
  return { ...(real as object), toast: Object.assign((...a: unknown[]) => real.toast(...a), real.toast, toasts) };
});

import { MilestonesTimeline } from "./milestones-timeline";

const MILESTONE = {
  id: "m1", orgId: "o1", projectId: "p1", title: "Loaded milestone", description: null,
  dueDate: "2026-12-01T12:00:00.000Z", status: "UPCOMING", autoStatus: false, completedAt: null,
  ownerId: null, sortOrder: 0, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
  links: [],
};

describeRefreshError({
  name: "MilestonesTimeline",
  view: () => <MilestonesTimeline orgId="o1" projectId="p1" />,
  content: "Loaded milestone",
  reads: { milestones: (u) => u.endsWith("/milestones") },
  respond: (u) => (u.endsWith("/milestones") ? [MILESTONE] : []),
  toasts,
});
