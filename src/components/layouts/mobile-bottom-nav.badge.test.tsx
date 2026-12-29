// @vitest-environment jsdom
//
// USMCPO-110: the unread badge is white text on a solid red, so the red is
// --danger-fill (white on it 8.31:1), not bg-destructive (#EF4444, 3.76:1).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/acme" }));
vi.mock("@/hooks/use-total-unread", () => ({ useTotalUnread: () => 3 }));

import { MobileBottomNav } from "./mobile-bottom-nav";
import { DrawerProvider } from "@/components/drawers/drawer-provider";
import { PermissionsProvider } from "@/components/providers/permissions-provider";
import { RolePermissions, permissionNames } from "@/lib/rbac/permissions";

afterEach(cleanup);

describe("MobileBottomNav unread badge (USMCPO-110)", () => {
  it("is opaque white on the dark red fill", () => {
    render(
      <PermissionsProvider orgs={[{ id: "org-1", slug: "acme", role: "MEMBER", permissions: permissionNames(RolePermissions.MEMBER) }]}>
        <DrawerProvider>
          <MobileBottomNav orgSlug="acme" orgId="org-1" />
        </DrawerProvider>
      </PermissionsProvider>,
    );
    const nav = screen.getByRole("navigation", { name: "Primary (mobile)" });
    const badge = within(nav).getByText("3");
    const classes = badge.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["bg-[var(--danger-fill)]", "text-white"]));
    expect(classes.filter((c) => c.startsWith("text-white/") || c.includes("destructive"))).toEqual([]);
  });
});
