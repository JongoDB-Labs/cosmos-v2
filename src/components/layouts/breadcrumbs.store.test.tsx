// @vitest-environment jsdom
//
// USMCPO-98 item 1: the breadcrumb reads the tab-name map that the Team layout
// header publishes, with owner-checked clears.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { useLayoutEffect } from "react";

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { Breadcrumbs } from "./breadcrumbs";
import { useCrumbTail } from "@/lib/navigation/crumb-tail-store";

const ORGS = [{ slug: "acme", name: "Acme" }];
const P = "/acme/projects/TLDEMO";
const last = () => screen.getByRole("navigation", { name: "Breadcrumb" }).lastElementChild?.textContent;

beforeEach(() => {
  useCrumbTail.setState({ tail: null });
  nav.pathname = `${P}/boards/main-sprint`;
});
afterEach(cleanup);

describe("Breadcrumbs with the crumb-tail store", () => {
  it("shows the published tab name", () => {
    render(<Breadcrumbs orgs={ORGS} />);
    expect(last()).toBe("Main Sprint");
    act(() => useCrumbTail.getState().publish({ owner: Symbol("a"), labels: { [`${P}/boards/main-sprint`]: "Sprint" } }));
    expect(last()).toBe("Sprint");
  });

  it("the first commit after a pathname change already shows the new tab name", () => {
    const commits: (string | null | undefined)[] = [];
    function Probe() {
      useLayoutEffect(() => {
        commits.push(document.querySelector('nav[aria-label="Breadcrumb"]')?.lastElementChild?.textContent);
      });
      return null;
    }
    const labels = { [`${P}/boards/main-sprint`]: "Sprint", [`${P}/boards/team-dash`]: "Dashboard" };
    useCrumbTail.getState().publish({ owner: Symbol("a"), labels });
    const { rerender } = render(
      <>
        <Breadcrumbs orgs={ORGS} />
        <Probe />
      </>,
    );
    nav.pathname = `${P}/boards/team-dash`;
    commits.length = 0;
    rerender(
      <>
        <Breadcrumbs orgs={ORGS} />
        <Probe />
      </>,
    );
    expect(commits[0]).toBe("Dashboard");
  });

  it("a clear by the owner brings back today's crumbs", () => {
    const owner = Symbol("a");
    useCrumbTail.getState().publish({ owner, labels: { [`${P}/boards/main-sprint`]: "Sprint" } });
    render(<Breadcrumbs orgs={ORGS} />);
    expect(last()).toBe("Sprint");
    act(() => useCrumbTail.getState().clear(owner));
    expect(last()).toBe("Main Sprint");
  });

  it("a clear by an older owner after a newer publish keeps the newer map", () => {
    const older = Symbol("old");
    const newer = Symbol("new");
    useCrumbTail.getState().publish({ owner: older, labels: { [`${P}/boards/main-sprint`]: "Old" } });
    useCrumbTail.getState().publish({ owner: newer, labels: { [`${P}/boards/main-sprint`]: "Sprint" } });
    render(<Breadcrumbs orgs={ORGS} />);
    act(() => useCrumbTail.getState().clear(older));
    expect(last()).toBe("Sprint");
  });
});
