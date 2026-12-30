// @vitest-environment jsdom
//
// USMCPO-110: the ⟳ glyph on a node in a dependency cycle is red text, so it
// uses --danger (readable on every ground), not the #EF4444 fill.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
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
    // Two separate cycles: 1 <-> 2 and 3 <-> 4. Selecting node 1 puts only 1
    // and 2 in the chain, so 3 and 4 are dimmed (USMCPO-117).
    if (url.endsWith("/work-items")) return Promise.resolve([node(1), node(2), node(3), node(4)]);
    if (url.endsWith("/work-item-links")) {
      return Promise.resolve([link("l1", 1, 2), link("l2", 2, 1), link("l3", 3, 4), link("l4", 4, 3)]);
    }
    return Promise.resolve([]);
  }),
}));

import { DependencyMap } from "./dependency-map";

afterEach(cleanup);

const renderMap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <DependencyMap orgId="o1" projectId="p1" projectKey="FSC" />
    </QueryClientProvider>,
  );
};

/** A node's svg group: the <g> whose title line reads `title`. */
const nodeGroup = (title: string) => {
  const text = [...document.querySelectorAll("svg text")].find((t) => t.textContent === title);
  expect(text, `no node titled ${title}`).toBeDefined();
  return text!.closest("g")!;
};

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
    expect(glyphs.length).toBe(4);
    for (const g of glyphs) expect(g.getAttribute("fill")).toBe("var(--danger)");
  });
});

// USMCPO-117 B: a node outside the selected chain fades its SHAPES, not its
// text. The whole group at opacity 0.28 took the text and the ⟳ under 4.5:1.
// An opaque --bg rect goes first so no edge shows through; the box, type
// stripe, highlight underline and status dot fade over it; both text lines
// turn --text-muted; the ⟳ keeps --danger.
describe("DependencyMap dimmed nodes (USMCPO-117)", () => {
  const children = (g: Element) => [...g.children];
  const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);

  it("a dimmed node keeps its text readable and fades only its shapes", async () => {
    renderMap();
    await screen.findAllByText("Item 1");
    fireEvent.click(nodeGroup("Item 1"));

    const g = nodeGroup("Item 3");
    const glyph = children(g).find((c) => c.tagName === "text" && c.textContent?.trim() === "⟳");
    // No vacuous pass: node 3 is drawn, and it has its ⟳.
    expect(glyph).toBeDefined();

    // No opacity on the group or anything above it, up to the svg.
    for (let el: Element | null = g; el && el.tagName !== "svg"; el = el.parentElement) {
      expect(el.getAttribute("opacity"), `<${el.tagName}> opacity`).toBeNull();
    }
    const [backing, box, stripe, underline, keyLine, titleLine, dot] = children(g);
    expect(backing.tagName).toBe("rect");
    expect(classes(backing)).toContain("fill-[var(--bg)]");
    expect(backing.getAttribute("opacity")).toBeNull();
    expect(classes(box)).toContain("fill-[var(--surface)]");
    for (const [name, el] of [["box", box], ["stripe", stripe], ["underline", underline], ["status dot", dot]] as const) {
      expect(el.getAttribute("opacity"), name).toBe("0.28");
    }
    expect(dot.tagName).toBe("circle");
    expect(keyLine.textContent).toBe("FSC-3");
    expect(titleLine.textContent).toBe("Item 3");
    for (const line of [keyLine, titleLine]) {
      expect(classes(line)).toContain("fill-[var(--text-muted)]");
      expect(classes(line)).not.toContain("fill-[var(--text)]");
      expect(line.getAttribute("opacity")).toBeNull();
    }
    expect(glyph!.getAttribute("fill")).toBe("var(--danger)");
    expect(glyph!.getAttribute("opacity")).toBeNull();
  });

  it("CONTROL: a node in the selected chain keeps today's look", async () => {
    renderMap();
    await screen.findAllByText("Item 1");
    fireEvent.click(nodeGroup("Item 1"));
    for (const title of ["Item 1", "Item 2"]) {
      const g = nodeGroup(title);
      expect(g.getAttribute("opacity"), title).toBeNull();
      expect(g.querySelector(".fill-\\[var\\(--bg\\)\\]"), title).toBeNull();
      const [box] = children(g);
      expect(classes(box)).toContain("fill-[var(--surface)]");
      expect(children(g).filter((c) => c.getAttribute("opacity") !== null), title).toEqual([]);
      const titleLine = children(g).find((c) => c.textContent === title)!;
      expect(classes(titleLine)).toContain("fill-[var(--text)]");
    }
  });
});
