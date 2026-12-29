// @vitest-environment jsdom
//
// USMCPO-110: the plugins panel's sector warning and its required-field "*"
// named tokens no stylesheet defines (`--warning`, `--critical`), so only
// their hex fallbacks showed. They now use the readable inks.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/settings/plugins",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const plugin = (over: Record<string, unknown>) => ({
  slug: "p",
  name: "Plugin",
  description: "d",
  version: "1.0.0",
  minCosmosVersion: null,
  sectors: ["defense"],
  modules: [],
  configFields: [],
  recommendedSkinId: null,
  sectorCompatible: true,
  enabled: false,
  config: {},
  enabledAt: null,
  enabledVersion: null,
  ...over,
});

vi.mock("@/lib/query/json-fetcher", () => ({
  jsonFetch: vi.fn(() =>
    Promise.resolve({
      plugins: [
        plugin({ slug: "off", name: "Wrong sector", sectorCompatible: false }),
        plugin({
          slug: "on",
          name: "Configured",
          enabled: true,
          configFields: [{ key: "url", label: "Endpoint", type: "url", required: true }],
        }),
      ],
    }),
  ),
}));

import { PluginsPanel } from "./plugins-panel";

afterEach(cleanup);

const hasClass = (el: Element, c: string) => el.className.split(/\s+/).includes(c);

describe("PluginsPanel colours (USMCPO-110)", () => {
  it("the 'Requires the … sector' line is the amber text ink, and a required field's * is --danger", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PluginsPanel orgId="o1" />
      </QueryClientProvider>,
    );
    const warn = await screen.findByText(/Requires the defense sector/);
    expect(hasClass(warn, "text-[var(--status-blocked-text)]")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Configure" }));
    const star = screen.getByText("*", { exact: false, selector: "span" });
    expect(hasClass(star, "text-danger")).toBe(true);
  });
});
