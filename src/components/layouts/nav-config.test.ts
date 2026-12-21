import { describe, expect, it } from "vitest";
import { applyAdminLayout, applyEntitlements, SIDEBAR_NAV } from "./nav-config";

const ids = (entries: { id: string }[]) => entries.map((e) => e.id);

describe("applyEntitlements", () => {
  it("returns everything when enabledModules is null (all on)", () => {
    expect(applyEntitlements(SIDEBAR_NAV, null)).toBe(SIDEBAR_NAV);
  });

  it("keeps only allowlisted modules plus the fixed anchors", () => {
    const out = applyEntitlements(SIDEBAR_NAV, ["crm"]);
    // overview + settings are FIXED (always kept); crm is allowlisted.
    expect(ids(out).sort()).toEqual(["crm", "overview", "settings"]);
  });

  it("drops a module that is not in the allowlist", () => {
    const out = applyEntitlements(SIDEBAR_NAV, ["projects"]);
    expect(ids(out)).not.toContain("analytics");
    expect(ids(out)).toContain("projects");
    expect(ids(out)).toContain("overview");
  });
});

// USMCPO-60: Program Management became Portfolio. The entry keeps its id, so an
// admin's saved sidebar order and hidden list still apply to it.
describe("the Portfolio entry", () => {
  const leaf = () => SIDEBAR_NAV.find((e) => e.id === "pm-dashboard") as { label: string; href: string } | undefined;

  it("is labelled Portfolio, at /portfolio, under its old id", () => {
    expect(leaf()).toMatchObject({ label: "Portfolio", href: "/portfolio" });
  });

  it("a saved layout hiding pm-dashboard hides it; one ordering it first shows it first", () => {
    expect(ids(applyAdminLayout(SIDEBAR_NAV, { hidden: ["pm-dashboard"] }))).not.toContain("pm-dashboard");
    const first = applyAdminLayout(SIDEBAR_NAV, { order: ["pm-dashboard"] })[0] as { id: string; label: string; href: string };
    expect(first).toMatchObject({ id: "pm-dashboard", label: "Portfolio", href: "/portfolio" });
  });
});
