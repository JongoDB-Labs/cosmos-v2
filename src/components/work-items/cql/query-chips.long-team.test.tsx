// @vitest-environment jsdom
// USMCPO-96: a long team name in a query chip. The Team values picker turns on
// `longLabels` (tooltip, wrapping list) and is capped at 192px; the chip row
// can shrink so the chip's `max-w-full` holds. Other fields (Label) keep
// today's look.
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/query/json-fetcher", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn(async () => ({ items: [] })) };
});

import { QueryChips } from "./query-chips";
import { FIELDS } from "@/lib/query/fields";
import { FUNCTIONS } from "@/lib/query/functions";
import type { CqlClientSchema } from "./use-cql";
import type { Chip } from "@/lib/query/basic";

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const SCHEMA = {
  version: 1,
  fields: FIELDS.map((f) => ({ ...f, sortable: !!f.sortable, groupable: !!f.groupable })),
  customFields: [],
  functions: [...FUNCTIONS],
} as CqlClientSchema;
const LONG = "W".repeat(80);
const CHIPS = [
  { kind: "cmp", field: { kind: "sys", id: "team" }, cmp: "eq", value: { t: "str", v: LONG } },
  { kind: "cmp", field: { kind: "sys", id: "label" }, cmp: "eq", value: { t: "str", v: "urgent" } },
] as Chip[];
const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);

function renderChips() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <QueryChips orgId="o1" schema={SCHEMA} chips={CHIPS} matchAny={false} onChange={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe("QueryChips — long team names (USMCPO-96)", () => {
  it("the chip row can shrink", () => {
    renderChips();
    expect(cls(screen.getByTestId("query-chips"))).toContain("min-w-0");
  });

  it("the Team values picker is capped, can shrink, and has the full name as its tooltip", () => {
    renderChips();
    const team = screen.getByLabelText("Team values");
    expect(cls(team)).toEqual(expect.arrayContaining(["max-w-48", "min-w-0"]));
    expect(cls(team)).not.toContain("min-w-24");
    expect(team.querySelector("span[title]")).toHaveAttribute("title", LONG);
  });

  // USMCPO-106: every values picker now has the value tooltip; the Label chip
  // keeps its own width rules (no cap).
  it("a Label chip keeps its width rules (no cap) and gets the value tooltip", () => {
    renderChips();
    const label = screen.getByLabelText("Label values");
    expect(cls(label)).not.toContain("max-w-48");
    expect(cls(label)).toContain("min-w-24");
    expect(label.querySelector("span[title]")).toHaveAttribute("title", "urgent");
  });
});
