import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { ProjectCards } from "./project-cards";
import type { PortfolioCard } from "@/lib/pm/portfolio-types";
import { sprintHealth } from "@/lib/pm/portfolio-health";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
afterEach(cleanup);

const base: PortfolioCard = {
  key: "A",
  name: "Alpha",
  counts: { open: 5, inProgress: 2, done: 3, cancelled: 1, overdue: 4 },
  load: { people: 3, fte: 1.2, notSet: 1, over: 1 },
  sprintAccess: true,
  pi: { name: "PI 26.1", startDate: "2026-01-05T00:00:00.000Z", endDate: "2026-03-27T00:00:00.000Z", moreActive: 1 },
  sprint: {
    name: "Sprint 4",
    startDate: "2026-03-02T00:00:00.000Z",
    endDate: "2026-03-15T00:00:00.000Z",
    day: 3,
    days: 14,
    total: 3,
    done: 1,
    points: { done: 5, total: 13 },
    health: "behind",
  },
};

describe("ProjectCards (USMCPO-60)", () => {
  it("shows the PI, sprint line, counts and load", () => {
    render(<ProjectCards orgSlug="acme" cards={[base]} />);
    const card = screen.getByTestId("portfolio-card-A");
    expect(within(card).getByRole("link", { name: "Alpha" }).getAttribute("href")).toBe("/acme/projects/A");
    expect(card.textContent).toContain("PI 26.1");
    expect(card.textContent).toContain("+1 more active PI");
    expect(card.textContent).toContain("Day 3 of 14");
    expect(card.textContent).toContain("1 of 3 items");
    expect(card.textContent).toContain("5 of 13 pts");
    expect(card.textContent).toContain("Behind");
    expect(card.textContent).toContain("3 people · 1.2 FTE");
    expect(card.textContent).toContain("1 not set");
    expect(card.textContent).toContain("1 over 100%");
    // Each count sits under its own label; distinct values, so a swap fails.
    const count = (label: string) => within(card).getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
    expect(count("Open")).toBe("5");
    expect(count("In progress")).toBe("2");
    expect(count("Done")).toBe("3");
    expect(count("Overdue")).toBe("4");
  });

  it("an ended sprint with inverted dates shows no Day label", () => {
    render(
      <ProjectCards
        orgSlug="acme"
        cards={[{ ...base, sprint: { ...base.sprint!, day: null, days: null, health: "ended", points: null } }]}
      />,
    );
    const card = screen.getByTestId("portfolio-card-A");
    expect(card.textContent).not.toContain("Day ");
    expect(card.textContent).not.toContain("pts");
    expect(card.textContent).toContain("Ended");
  });

  it("without sprint access says so, and shows no PI or sprint", () => {
    render(<ProjectCards orgSlug="acme" cards={[{ ...base, sprintAccess: false, pi: null, sprint: null }]} />);
    const card = screen.getByTestId("portfolio-card-A");
    expect(card.textContent).toContain("Sprint data not available to you");
    expect(card.textContent).not.toContain("No active PI");
  });

  it("no PI and no sprint read as such; no over-100 text at 0", () => {
    render(<ProjectCards orgSlug="acme" cards={[{ ...base, pi: null, sprint: null, load: { ...base.load, over: 0 } }]} />);
    const card = screen.getByTestId("portfolio-card-A");
    expect(card.textContent).toContain("No active PI");
    expect(card.textContent).toContain("No active sprint");
    expect(card.textContent).not.toContain("over 100%");
  });
});

// USMCPO-91: the day line and the health label for each sprint state.
describe("ProjectCards — sprint day and health (USMCPO-91)", () => {
  const cardWith = (sprint: PortfolioCard["sprint"]) => {
    render(<ProjectCards orgSlug="acme" cards={[{ ...base, sprint }]} />);
    return screen.getByTestId("portfolio-card-A");
  };

  it("a sprint that has not started shows Not started and no Day line (built from sprintHealth)", () => {
    const h = sprintHealth({
      start: new Date("2026-03-02T00:00:00.000Z"),
      end: new Date("2026-03-15T00:00:00.000Z"),
      total: 3,
      done: 0,
      now: new Date("2026-02-27T12:00:00.000Z"),
    });
    const card = cardWith({ ...base.sprint!, day: h.day, days: h.days, health: h.health, done: 0 });
    expect(card.textContent).toContain("Not started");
    expect(card.textContent).not.toContain("Day ");
  });

  it.each([
    ["on_track", "On track"],
    ["behind", "Behind"],
    ["ended", "Ended"],
    ["empty", "No items"],
    ["not_started", "Not started"],
  ] as const)("health %s reads %s", (health, label) => {
    const card = cardWith({ ...base.sprint!, health });
    expect(within(card).getByText(label)).toBeTruthy();
  });
});
