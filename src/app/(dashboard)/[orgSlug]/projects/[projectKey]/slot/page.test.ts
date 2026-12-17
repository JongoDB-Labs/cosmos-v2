// /slot index redirect: the target stays on this site whatever the params hold.
import { describe, it, expect, vi } from "vitest";

const redirect = vi.fn();
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import SlotIndexPage from "./page";

const go = (orgSlug: string, projectKey: string) =>
  SlotIndexPage({ params: Promise.resolve({ orgSlug, projectKey }) });

describe("/slot index page", () => {
  it("redirects to the project page", async () => {
    await go("acme", "FSC");
    expect(redirect).toHaveBeenLastCalledWith("/acme/projects/FSC");
  });

  it("encodes decoded params, so the target cannot become another host", async () => {
    for (const slug of ["/evil.com", "\\evil.com"]) {
      await go(slug, "x");
      const to = redirect.mock.lastCall?.[0] as string;
      expect(to.startsWith("//")).toBe(false);
      expect(to.startsWith("/\\")).toBe(false);
      expect(to).toBe(`/${encodeURIComponent(slug)}/projects/x`);
    }
  });
});
