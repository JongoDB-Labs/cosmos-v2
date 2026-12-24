import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PeopleView } from "./people-view";
import type { PortfolioPerson } from "@/lib/pm/portfolio-types";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

const projects = [
  { projectId: "pa", key: "A", name: "Alpha" },
  { projectId: "pb", key: "B", name: "Bravo" },
];
const person = (over: Partial<PortfolioPerson>): PortfolioPerson => ({
  orgMemberId: over.userId ?? "x",
  userId: "x",
  name: "X",
  total: 0,
  anySet: false,
  projects: [],
  other: 0,
  teamIds: [],
  ...over,
});
const people: PortfolioPerson[] = [
  person({
    userId: "u230",
    name: "Big",
    total: 230,
    anySet: true,
    projects: [{ projectId: "pa", key: "A", name: "Alpha", percent: 200 }],
    other: 30,
    teamIds: ["t-eng-a"],
  }),
  person({
    userId: "u101",
    name: "Just over",
    total: 101,
    anySet: true,
    projects: [
      { projectId: "pa", key: "A", name: "Alpha", percent: 101 },
      { projectId: "pb", key: "B", name: "Bravo", percent: 0 },
    ],
    teamIds: ["t-eng-b"],
  }),
  person({
    userId: "u100",
    name: "Full",
    total: 100,
    anySet: true,
    projects: [{ projectId: "pb", key: "B", name: "Bravo", percent: 100 }],
  }),
  person({
    userId: "u0",
    name: "Zero",
    total: 0,
    anySet: false,
    projects: [{ projectId: "pa", key: "A", name: "Alpha", percent: null }],
  }),
];
const teams = [
  { teamId: "t-eng-a", name: "Engineering", projectKey: "A" },
  { teamId: "t-eng-b", name: "Engineering", projectKey: "B" },
];

function setup() {
  return render(<PeopleView orgSlug="acme" projects={projects} people={people} teams={teams} />);
}
const row = (userId: string) => screen.getByTestId(`portfolio-person-${userId}`);

describe("PeopleView (USMCPO-60)", () => {
  it("shows the summary, and red text plus an icon only above 100%", () => {
    setup();
    expect(screen.getByRole("status").textContent).toContain("2 people over 100%");
    expect(within(row("u230")).getByRole("img", { name: "Over 100%" })).toBeTruthy();
    expect(within(row("u101")).getByRole("img", { name: "Over 100%" })).toBeTruthy();
    expect(within(row("u100")).queryByRole("img", { name: "Over 100%" })).toBeNull();
    expect(within(row("u0")).getByText("not set")).toBeTruthy();
    expect(within(row("u100")).getByText("100%")).toBeTruthy();
    // Red text: the over rows' totals use the danger colour; 100% does not.
    expect(within(row("u230")).getByText("230%").style.color).toBe("var(--danger, #dc2626)");
    expect(within(row("u101")).getByText("101%").style.color).toBe("var(--danger, #dc2626)");
    expect(within(row("u100")).getByText("100%").style.color).toBe("");
  });

  it("one shared scale: 0 to max(150%, the highest total), with the part past 100% outlined", () => {
    setup();
    // Highest total 230, so 100% sits at 100/230 of the bar for every row.
    const fill = (id: string) => (row(id).querySelector('[role="img"][aria-label$="in total"] > div') as HTMLElement).style.width;
    expect(fill("u230")).toBe("100%");
    expect(parseFloat(fill("u100"))).toBeCloseTo((100 / 230) * 100, 5);
    expect(within(row("u230")).getByTestId("over-part")).toBeTruthy();
    expect(within(row("u100")).queryByTestId("over-part")).toBeNull();
    expect(row("u230").querySelector('[data-segment="other"]')).not.toBeNull();
  });

  it("links every named project, 0% and not set too, to its staffing screen with the person's drawer; Other has no link", () => {
    setup();
    const link = within(row("u101")).getByRole("link", { name: "Bravo 0%" });
    expect(link.getAttribute("href")).toBe("/acme/projects/B/pm-dashboard/staffing?member=u101");
    expect(within(row("u0")).getByRole("link", { name: "Alpha not set" })).toBeTruthy();
    expect(within(row("u230")).getByText(/Other 30%/).closest("a")).toBeNull();
  });

  it("filters by team (two teams named Engineering, told apart by project), over only, and name", () => {
    setup();
    const team = screen.getByRole("combobox");
    expect(within(team).getByRole("option", { name: "Engineering (A)" })).toBeTruthy();
    expect(within(team).getByRole("option", { name: "Engineering (B)" })).toBeTruthy();
    fireEvent.change(team, { target: { value: "t-eng-b" } });
    expect(screen.queryByTestId("portfolio-person-u230")).toBeNull();
    expect(row("u101")).toBeTruthy();
    fireEvent.change(team, { target: { value: "" } });

    fireEvent.click(screen.getByRole("checkbox", { name: "Over 100% only" }));
    expect(screen.queryByTestId("portfolio-person-u100")).toBeNull();
    expect(row("u230")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Over 100% only" }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search by name" }), { target: { value: "ful" } });
    expect(row("u100")).toBeTruthy();
    expect(screen.queryByTestId("portfolio-person-u230")).toBeNull();
  });

  it("a new key (another project picked) resets the team filter", () => {
    const { rerender } = render(<PeopleView key="A" orgSlug="acme" projects={projects} people={people} teams={teams} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "t-eng-a" } });
    expect(screen.queryByTestId("portfolio-person-u101")).toBeNull();
    rerender(<PeopleView key="B" orgSlug="acme" projects={projects} people={people} teams={teams} />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("");
    expect(row("u101")).toBeTruthy();
  });

  it("legend names every nameable project, plus Other", () => {
    setup();
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(legend.textContent).toBe("AlphaBravoOther");
  });
});

// USMCPO-96: a long team name must not push the row. The select is capped at
// 192px (its label can shrink) and its tooltip holds the picked option's text.
describe("PeopleView — long team name (USMCPO-96)", () => {
  const LONG = "W".repeat(80);
  it("the Team select is capped, with the option text in its tooltip", () => {
    render(<PeopleView orgSlug="acme" projects={projects} people={people} teams={[...teams, { teamId: "t-long", name: LONG, projectKey: "A" }]} />);
    const team = screen.getByRole("combobox");
    expect(team).toHaveAttribute("title", "All teams");
    fireEvent.change(team, { target: { value: "t-long" } });
    expect(team).toHaveAttribute("title", `${LONG} (A)`);
    expect((team.getAttribute("class") ?? "").split(/\s+/)).toEqual(expect.arrayContaining(["min-w-0", "max-w-48"]));
    expect((team.closest("label")!.getAttribute("class") ?? "").split(/\s+/)).toContain("min-w-0");
  });
});

// USMCPO-90: the summary, the empty state and the legend match what is shown.
describe("PeopleView — summary, empty state and legend (USMCPO-90)", () => {
  const status = () => screen.getByRole("status").textContent;

  it("the over-100% count follows the team and name filters (shown rows only)", () => {
    setup();
    expect(status()).toContain("2 people over 100%");
    // Engineering (B) hides Big (230%): only Just over is shown and over.
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "t-eng-b" } });
    expect(status()).toContain("1 person over 100%");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    // "ful" shows only Full (100%): nobody shown is over.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search by name" }), { target: { value: "ful" } });
    expect(status()).toContain("0 people over 100%");
    expect(screen.getByRole("status").style.color).toBe("");
  });

  it("with nobody at all, says no one is on these projects yet", () => {
    render(<PeopleView orgSlug="acme" projects={projects} people={[]} teams={teams} />);
    expect(screen.getByText("No people to show")).toBeTruthy();
    expect(screen.getByText("No one is on these projects yet.")).toBeTruthy();
    expect(screen.queryByText("No one here matches these filters.")).toBeNull();
  });

  it("with no projects the viewer can see, says so (not that the projects are empty)", () => {
    render(<PeopleView orgSlug="acme" projects={[]} people={[]} teams={[]} />);
    expect(screen.getByText("No people to show")).toBeTruthy();
    expect(screen.getByText("There are no projects here you can see.")).toBeTruthy();
    expect(screen.queryByText("No one is on these projects yet.")).toBeNull();
  });

  it("with people hidden by the filters, says no one matches", () => {
    setup();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search by name" }), { target: { value: "nobody-by-this-name" } });
    expect(screen.getByText("No one here matches these filters.")).toBeTruthy();
    expect(screen.queryByText("No one is on these projects yet.")).toBeNull();
  });

  it("legend has no Other when nobody has an Other share", () => {
    const noOther = people.map((p) => ({ ...p, other: 0 }));
    render(<PeopleView orgSlug="acme" projects={projects} people={noOther} teams={teams} />);
    expect(screen.getByRole("list", { name: "Legend" }).textContent).toBe("AlphaBravo");
  });

  it("legend keeps Other while a search hides the person who has it", () => {
    setup();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search by name" }), { target: { value: "ful" } });
    expect(screen.getByRole("list", { name: "Legend" }).textContent).toBe("AlphaBravoOther");
  });

  it("legend shows Other alone when no project can be named but someone has an Other share", () => {
    render(<PeopleView orgSlug="acme" projects={[]} people={[person({ userId: "o", name: "O", total: 50, anySet: true, other: 50 })]} teams={[]} />);
    expect(screen.getByRole("list", { name: "Legend" }).textContent).toBe("Other");
  });
});
