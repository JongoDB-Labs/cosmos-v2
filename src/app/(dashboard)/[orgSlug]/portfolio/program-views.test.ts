import { describe, expect, it } from "vitest";
import { DEFAULT_VIEW, parsePortfolioView, portfolioHref, type PortfolioView } from "./program-views";

describe("Portfolio views (USMCPO-60)", () => {
  it("the default is Projects", () => {
    expect(DEFAULT_VIEW).toBe("projects");
  });

  it("named views parse as named; anything else is the default", () => {
    for (const v of ["projects", "people", "overview", "calendar"]) expect(parsePortfolioView(v)).toBe(v);
    expect(parsePortfolioView(undefined)).toBe(DEFAULT_VIEW);
    expect(parsePortfolioView("gantt")).toBe(DEFAULT_VIEW);
    expect(parsePortfolioView(["people", "overview"])).toBe(DEFAULT_VIEW);
  });

  it("every view round-trips through the link", () => {
    for (const v of ["projects", "people", "overview", "calendar"] as PortfolioView[]) {
      const href = portfolioHref("acme", v, "OPN");
      const q = new URL(href, "https://x.test").searchParams;
      expect(parsePortfolioView(q.get("view") ?? undefined)).toBe(v);
      expect(q.get("project")).toBe("OPN");
    }
  });

  it("writes view= for every view but the default, unless asked", () => {
    expect(portfolioHref("acme", "projects", null)).toBe("/acme/portfolio");
    expect(portfolioHref("acme", "people", null)).toBe("/acme/portfolio?view=people");
    expect(portfolioHref("acme", "projects", null, { explicitView: true })).toBe("/acme/portfolio?view=projects");
    expect(portfolioHref("acme", "overview", "A&B", { explicitView: true })).toBe("/acme/portfolio?project=A%26B&view=overview");
  });
});
