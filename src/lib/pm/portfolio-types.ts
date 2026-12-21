import type { PortfolioCounts } from "./portfolio-counts";
import type { SprintHealth } from "./portfolio-health";

/**
 * The shapes the Portfolio page (USMCPO-60) sends to the browser. Pure types,
 * so client components can use them without importing server code.
 */

/** One person's row, exactly as it is sent to the browser. */
export interface PortfolioPerson {
  orgMemberId: string;
  userId: string;
  name: string;
  total: number;
  anySet: boolean;
  /** Nameable projects only, by name. */
  projects: { projectId: string; key: string; name: string; percent: number | null }[];
  /** Sum of the %s of projects the viewer may not name. */
  other: number;
  /** Teams of projects in scope the person is on. */
  teamIds: string[];
}

/** A team filter option. Team names are unique only within a project. */
export interface PortfolioTeam {
  teamId: string;
  name: string;
  projectKey: string;
}

export interface PortfolioCardLoad {
  people: number;
  /** Sum of set project % ÷ 100, one decimal. */
  fte: number;
  notSet: number;
  over: number;
}

export interface PortfolioCardSprint {
  name: string;
  startDate: string;
  endDate: string;
  day: number | null;
  days: number | null;
  total: number;
  done: number;
  /** Null when no item in the sprint has an estimate. */
  points: { done: number; total: number } | null;
  health: SprintHealth;
}

export interface PortfolioCard {
  key: string;
  name: string;
  counts: PortfolioCounts;
  load: PortfolioCardLoad;
  /** False when the viewer may not read this project's sprints: no PI or sprint data is sent. */
  sprintAccess: boolean;
  pi: { name: string; startDate: string; endDate: string; moreActive: number } | null;
  sprint: PortfolioCardSprint | null;
}

