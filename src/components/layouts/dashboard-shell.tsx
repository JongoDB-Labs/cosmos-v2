"use client";

import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import {
  useHashAnchorScroll,
  useMainScrollRestorer,
} from "@/lib/hooks/use-main-scroll";
import { usePathname } from "next/navigation";
import { AppSidebar } from "./app-sidebar";
import { Topbar } from "./topbar";
import { MobileBottomNav } from "./mobile-bottom-nav";
import { FloatingAgentBubble } from "./floating-agent-bubble";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { WakeWordProvider } from "@/components/wake-word/wake-word-provider";
import { DrawerProvider } from "@/components/drawers/drawer-provider";
import { TourProvider } from "@/components/tour/tour-provider";
import { TourCard } from "@/components/tour/tour-card";
import { DockedDrawer } from "@/components/drawers/docked-drawer";
import { SIDEBAR_WIDTH_COLLAPSED, SIDEBAR_WIDTH_OPEN } from "./sidebar-widths";

interface DashboardShellProps {
  user: {
    id: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
  };
  orgs: {
    id: string;
    name: string;
    slug: string;
    plan: string;
    logoUrl: string | null;
    role: string;
    /** Per-org enabled module allowlist (null = all modules enabled). */
    enabledModules?: string[] | null;
    /** Walkthrough/demo tenant — surfaces a "demo data" banner. */
    isDemo?: boolean;
  }[];
  /** Platform/system admin (INTERNAL_ADMINS) — surfaces the System Admin menu. */
  isSystemAdmin?: boolean;
  children: React.ReactNode;
}

export function DashboardShell({ user, orgs, isSystemAdmin = false, children }: DashboardShellProps) {
  const isMobile = useMediaQuery("(max-width: 767px)");
  const [sidebarOpen, setSidebarOpen] = useState(!isMobile);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();
  // A tap on a drawer link navigates but used to leave the drawer covering the
  // page it opened. Close it whenever the route changes — adjusted during
  // render (React's "reset state on change" pattern), not in an effect.
  const [drawerPath, setDrawerPath] = useState(pathname);
  if (drawerPath !== pathname) {
    setDrawerPath(pathname);
    setMobileOpen(false);
  }
  const orgSlug = pathname.split("/")[1];
  const currentOrg = orgs.find((o) => o.slug === orgSlug);
  const currentOrgId = currentOrg?.id;
  const mainRef = useRef<HTMLElement>(null);

  useMainScrollRestorer(mainRef);
  useHashAnchorScroll(mainRef);

  // Lock the document/viewport scroller while the dashboard shell is mounted so
  // <main> is the ONLY scroll surface. Without this, a page whose content
  // overflows <main> (e.g. Settings, long lists) also leaves the *viewport*
  // scrollable in Chromium — a nested overflow:auto scroller propagates its
  // overflow to the documentElement even though every app-level ancestor
  // (h-screen root, body) is correctly clipped at 100vh. The visible symptom:
  // wheeling over the fixed topbar scrolls the whole page "into nothingness".
  // Scoped to the dashboard (this client shell) so login/marketing pages, which
  // legitimately rely on document scroll, are unaffected; cleanup restores the
  // prior value on unmount.
  useEffect(() => {
    const html = document.documentElement;
    const prevHtml = html.style.overflow;
    const prevBody = document.body.style.overflow;
    html.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevHtml;
      document.body.style.overflow = prevBody;
    };
  }, []);

  return (
    <DrawerProvider>
      <TourProvider>
    {/* The whole shell reflows LEFT when a docked drawer is open: the
        right padding (published as --cosmos-drawer-w by DockedDrawer: the
        width it covers, narrowed to fit the window; 0 on mobile / when
        closed) opens a gap the fixed drawer fills, so the page stays fully
        visible and interactive beside it — no overlay, no blur. Not
        animated: the drawer's own width changes at once, so an animated
        padding would let the page dip for a moment. */}
    <div
      // data-app-canvas: a stable hook a product skin can target. The atelier
      // skin makes this transparent so its fixed drafting-grid backdrop shows
      // through the work area. Inert for cosmos (no skin rule matches).
      data-app-canvas
      className="flex h-screen overflow-hidden bg-[var(--bg)] dark:bg-transparent"
      style={{ paddingRight: "var(--cosmos-drawer-w, 0px)" }}
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-[var(--primary)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:shadow-lg"
      >
        Skip to content
      </a>
      <WakeWordProvider />
      {!isMobile && (
        <AppSidebar
          open={sidebarOpen}
          onToggle={() => setSidebarOpen(!sidebarOpen)}
          orgs={orgs}
          user={user}
          isSystemAdmin={isSystemAdmin}
        />
      )}

      {isMobile && (
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          {/* showCloseButton={false}: the AppSidebar's own collapse control
              (wired to close the drawer on mobile) is the single close
              affordance — the Sheet's built-in X would be a duplicate. */}
          <SheetContent side="left" className="w-72 p-0" showCloseButton={false}>
            <AppSidebar
              open={true}
              onToggle={() => setMobileOpen(false)}
              orgs={orgs}
              user={user}
              isSystemAdmin={isSystemAdmin}
              // Surface the topbar-only destinations (Notes/Chat/Team/Meetings +
              // Feedback) in the drawer — on mobile the topbar nav is hidden, so
              // this is the only place they're reachable (item 2).
              showMovedNav
            />
          </SheetContent>
        </Sheet>
      )}

      <div className="flex flex-1 flex-col overflow-hidden">
        <Topbar
          orgs={orgs}
          sidebarExpanded={isMobile ? mobileOpen : sidebarOpen}
          onToggleSidebar={() =>
            isMobile ? setMobileOpen(!mobileOpen) : setSidebarOpen(!sidebarOpen)
          }
        />
        {currentOrg?.isDemo && (
          <div className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1 text-center text-xs text-amber-700 dark:text-amber-300">
            <span className="font-medium">Demo / walkthrough data</span>
            <span className="opacity-70">— sample content for the product tour; safe to remove on install.</span>
          </div>
        )}
        <main
          ref={mainRef}
          id="main"
          // min-h-0 is REQUIRED: as a flex-1 child its default min-height:auto
          // makes it grow to content height, so the overflow-hidden column clips
          // tall pages instead of letting main scroll. min-h-0 lets it shrink to
          // the flex-allocated height so overflow-y-auto actually scrolls.
          // Bottom padding (and matching scroll padding, so a focused control is
          // scrolled clear too) keeps the page's last row out from under the
          // corner assistant button, which never moves (see
          // FloatingAgentBubble's --cosmos-launcher-clear). Phones add the
          // bottom nav's height. On a Team layout board on desktop, BoardRenderer
          // marks this element and globals.css moves the room into the board's
          // own scroll box (`main[data-team-board]`).
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-[calc(4rem+env(safe-area-inset-bottom)+var(--cosmos-launcher-clear,0px))] scroll-pb-[calc(4rem+env(safe-area-inset-bottom)+var(--cosmos-launcher-clear,0px))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--primary)] md:pb-[var(--cosmos-launcher-clear,0px)] md:scroll-pb-[var(--cosmos-launcher-clear,0px)]"
          // Focusable because it is the page's scroll container: a long page
          // with nothing focusable in view could not be scrolled from the
          // keyboard at all (axe scrollable-region-focusable). One tab stop,
          // never focused automatically, and where "Skip to content" lands.
          tabIndex={0}
        >
          {children}
        </main>
      </div>

      <MobileBottomNav orgSlug={orgSlug} orgId={currentOrgId} />

      {/* Persistent COSMOS Agent overlay (item 9). */}
      <FloatingAgentBubble orgId={currentOrgId} />

      {/* The single NON-MODAL docked drawer (Assistant / Chat / Notes /
          Meetings / Feedback), opened from the topbar. It docks on the right
          and the shell reflows beside it (see paddingRight above) — no
          backdrop, no blur, page stays interactive for true multitasking.
          It narrows to leave the page room, so it is told the sidebar's
          target width (none on phones). */}
      <DockedDrawer
        orgId={currentOrgId}
        orgSlug={orgSlug}
        userId={user.id}
        sidebarWidth={isMobile ? 0 : sidebarOpen ? SIDEBAR_WIDTH_OPEN : SIDEBAR_WIDTH_COLLAPSED}
      />
    </div>
      </TourProvider>
    </DrawerProvider>
  );
}
