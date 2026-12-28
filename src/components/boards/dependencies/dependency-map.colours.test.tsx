// @vitest-environment jsdom
//
// USMCPO-110: the ⟳ glyph on a node in a dependency cycle is red text, so it
// uses --danger (readable on every ground), not the #EF4444 fill.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "acme" }),
  usePathname: () => "/acme/projects/FSC/boards/b1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const node = (n: number) => ({
  id: `i${n}`,
  ticketNumber: n,
  title: `Item ${n}`,
  columnKey: "todo",
  workItemType: { key: "TASK", name: "Task" },
  priority: "MEDIUM",
  dueDate: null,
  completedAt: null,
  tags: [],
});
const link = (id: string, from: number, to: number) => ({
  id,
  type: "BLOCKS",
  sourceItemId: `i${from}`,
  targetItemId: `i${to}`,
  sourceTicketNumber: from,
  targetTicketNumber: to,
});

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn((url: string) => {
    if (url.endsWith("/work-items")) return Promise.resolve([node(1), node(2)]);
    if (url.endsWith("/work-item-links")) return Promise.resolve([link("l1", 1, 2), link("l2", 2, 1)]);
    return Promise.resolve([]);
  }),
}));

import { DependencyMap } from "./dependency-map";

afterEach(cleanup);

describe("DependencyMap colours (USMCPO-110)", () => {
  it("a node in a cycle marks it with ⟳ in --danger", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <DependencyMap orgId="o1" projectId="p1" projectKey="FSC" />
      </QueryClientProvider>,
    );
    await screen.findAllByText("Item 1");
    const glyphs = [...document.querySelectorAll("text")].filter((t) => t.textContent?.trim() === "⟳");
    expect(glyphs.length).toBe(2);
    for (const g of glyphs) expect(g.getAttribute("fill")).toBe("var(--danger)");
  });
});
