/**
 * Team layout (USMCPO-58): a per-project switch, `settings.teamLayout`, that
 * only a project manager or org admin may change (see the project PUT route).
 * Default off. Anything other than a stored `true` reads as off.
 */

/** A JSON object: not null, not an array. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Whether Team layout is on for this project. */
export function isTeamLayout(project: { settings: unknown }): boolean {
  return isPlainObject(project.settings) && project.settings.teamLayout === true;
}

// ── Team layout navigation (USMCPO-58 1b) ───────────────────────────────────
// Pure functions, no server imports: the header reruns them in the browser so
// the slot tabs follow the team picker at once.

/** The five board tabs, in header order. */
export const SLOTS = ["backlog", "sprint", "planning", "review", "dashboard"] as const;
export type SlotKey = (typeof SLOTS)[number];

/** The board type each slot opens. */
export const SLOT_BOARD_TYPE: Record<SlotKey, string> = {
  backlog: "BACKLOG",
  sprint: "SCRUM",
  planning: "SPRINT_PLANNING",
  review: "SPRINT_REVIEW",
  dashboard: "DASHBOARD",
};

export const SLOT_LABEL: Record<SlotKey, string> = {
  backlog: "Backlog",
  sprint: "Sprint",
  planning: "Planning",
  review: "Review & Retro",
  dashboard: "Dashboard",
};

const SLOT_TYPES = new Set(Object.values(SLOT_BOARD_TYPE));

/** Whether a board of this type fills one of the five slots. */
export function isSlotBoardType(type: string | null | undefined): boolean {
  return typeof type === "string" && SLOT_TYPES.has(type);
}

/** The slot a board type fills, if any. */
export function slotForBoardType(type: string | null | undefined): SlotKey | null {
  return SLOTS.find((s) => SLOT_BOARD_TYPE[s] === type) ?? null;
}

export function isSlotKey(v: string): v is SlotKey {
  return (SLOTS as readonly string[]).includes(v);
}

/**
 * A feature key's route segment, for a `feature:<key>` default. Moved here from
 * the project root page (same values) so Team layout resolves defaults the same way.
 */
export const FEATURE_ROUTES: Record<string, string> = {
  "pm-dashboard": "pm-dashboard",
  okr: "okrs",
  goal: "goals",
  kpi: "kpis",
  milestone: "milestones",
  roadmap: "roadmap",
  files: "files",
  interval: "intervals",
};

/** A board as the Team layout header sees it. Never carries `ownerId`. */
export interface LayoutBoard {
  id: string;
  name: string;
  type: string;
  slug: string | null;
  teamId: string | null;
  sortOrder: number;
}

export interface LayoutDefaults {
  userDefaultTab: string | null;
  userDefaultBoardId: string | null;
  projectDefaultTab: string | null;
  projectDefaultBoardId: string | null;
}

export const NO_DEFAULTS: LayoutDefaults = {
  userDefaultTab: null,
  userDefaultBoardId: null,
  projectDefaultTab: null,
  projectDefaultBoardId: null,
};

export interface LayoutTabsInput {
  /** `/${orgSlug}/projects/${projectKey}` */
  base: string;
  /** Already narrowed to what the viewer may open; [] without BOARD_READ. */
  boards: LayoutBoard[];
  /** Includes the synthetic "filters" when the query language is on. */
  enabledFeatures: string[];
  /** Read only, for labels. */
  featureTabLabels: Record<string, string>;
  /** null = All teams. */
  headerTeamId: string | null;
  layoutHiddenIds: string[];
  layoutMoreOrder: string[];
  defaults: LayoutDefaults;
}

export interface SlotTab {
  key: SlotKey;
  label: string;
  href: string;
  board: LayoutBoard | null;
  /** The board has its own team and it is not the header's. */
  fallback: boolean;
}

export interface MoreEntry {
  token: string;
  label: string;
  href: string;
  /** Active on any sub-path too. */
  prefix?: boolean;
  board?: LayoutBoard;
}

export interface RoadmapGoalsLink {
  feature: string;
  label: string;
  href: string;
  prefix?: boolean;
}

export interface LayoutTabs {
  /** Always 5, in SLOTS order. */
  slots: SlotTab[];
  roadmapGoals: { href: string; links: RoadmapGoalsLink[] } | null;
  /** Ordered, not hidden; without the roadmap boards below. */
  more: MoreEntry[];
  /** ROADMAP boards, ordered, not hidden, when the roadmap feature is on: they
   *  sit in Roadmap & Goals instead of More (USMCPO-98). */
  roadmapBoards: MoreEntry[];
  /** Every More token, visible and hidden, in resolved order. */
  moreSequence: string[];
  hidden: MoreEntry[];
  defaultHref: string;
}

export function boardHref(base: string, board: { id: string; slug: string | null }): string {
  return `${base}/boards/${board.slug ?? board.id}`;
}

function bySortOrder(a: LayoutBoard, b: LayoutBoard): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The board a slot opens: among the visible boards of the slot's type (by
 * `sortOrder`, ties by id), the header team's board, else the first shared
 * board, else the first. With All teams (null) the first step is skipped.
 */
export function slotBoard(
  boards: LayoutBoard[],
  slot: SlotKey,
  headerTeamId: string | null,
): LayoutBoard | null {
  const ofType = boards.filter((b) => b.type === SLOT_BOARD_TYPE[slot]).sort(bySortOrder);
  if (ofType.length === 0) return null;
  if (headerTeamId) {
    const own = ofType.find((b) => b.teamId === headerTeamId);
    if (own) return own;
  }
  return ofType.find((b) => b.teamId === null) ?? ofType[0];
}

function slotTab(input: LayoutTabsInput, key: SlotKey): SlotTab {
  const board = slotBoard(input.boards, key, input.headerTeamId);
  return {
    key,
    label: SLOT_LABEL[key],
    href: board ? boardHref(input.base, board) : `${input.base}/slot/${key}`,
    board,
    fallback: !!board && board.teamId !== null && board.teamId !== input.headerTeamId,
  };
}

/** Roadmap & Goals, in this order, with the old strip's routes and labels. */
const ROADMAP_GOALS: { feature: string; label: string; segment: string; prefix?: boolean }[] = [
  { feature: "roadmap", label: "Roadmap", segment: "roadmap", prefix: true },
  { feature: "okr", label: "OKRs", segment: "okrs" },
  { feature: "goal", label: "Goals / Objectives", segment: "goals" },
  { feature: "milestone", label: "Milestones", segment: "milestones" },
];

/** The old strip's other feature tabs, in its build order (board-tabs.tsx). */
const MORE_FEATURES: { feature: string; label: string; segment: string; prefix?: boolean }[] = [
  { feature: "pm-dashboard", label: "PM Dashboard", segment: "pm-dashboard", prefix: true },
  { feature: "kpi", label: "KPIs", segment: "kpis" },
  { feature: "dependencies", label: "Dependencies", segment: "dependencies" },
  { feature: "files", label: "Files", segment: "files", prefix: true },
  { feature: "filters", label: "Filters", segment: "filters" },
];

/** The More feature keys, for the token drop rule. */
export const MORE_FEATURE_KEYS: readonly string[] = MORE_FEATURES.map((f) => f.feature);

/**
 * Resolve the Team layout header: five slots, Roadmap & Goals, More (visible
 * and hidden) and the landing href. Hiding never touches slots; it only
 * filters More.
 */
export function layoutTabs(input: LayoutTabsInput): LayoutTabs {
  const { base, boards, enabledFeatures, featureTabLabels } = input;
  const label = (key: string, fallback: string) => featureTabLabels[key] ?? fallback;

  const slots = SLOTS.map((key) => slotTab(input, key));

  const rgLinks: RoadmapGoalsLink[] = ROADMAP_GOALS.filter((f) => enabledFeatures.includes(f.feature)).map((f) => ({
    feature: f.feature,
    label: label(f.feature, f.label),
    href: `${base}/${f.segment}`,
    ...(f.prefix && { prefix: true }),
  }));
  const roadmapGoals = rgLinks.length > 0 ? { href: rgLinks[0].href, links: rgLinks } : null;

  // More: every visible board not chosen for a slot (by sortOrder), then the
  // other feature tabs in the old strip's build order.
  const inSlot = new Set(slots.flatMap((s) => (s.board ? [s.board.id] : [])));
  const build: MoreEntry[] = [
    ...[...boards]
      .sort(bySortOrder)
      .filter((b) => !inSlot.has(b.id))
      .map((b) => ({ token: `board:${b.id}`, label: b.name, href: boardHref(base, b), board: b })),
    ...MORE_FEATURES.filter((f) => enabledFeatures.includes(f.feature)).map((f) => ({
      token: `feature:${f.feature}`,
      label: label(f.feature, f.label),
      href: `${base}/${f.segment}`,
      ...(f.prefix && { prefix: true }),
    })),
  ];
  // Saved tokens first (in saved order), the rest in build order: the old
  // strip's rule (board-tabs.tsx, `allTabs`).
  const orderIndex = new Map<string, number>();
  input.layoutMoreOrder.forEach((t, i) => {
    if (!orderIndex.has(t)) orderIndex.set(t, i);
  });
  const ordered = build
    .map((entry, buildIdx) => ({ entry, buildIdx }))
    .sort((a, b) => {
      const ai = orderIndex.get(a.entry.token) ?? Infinity;
      const bi = orderIndex.get(b.entry.token) ?? Infinity;
      if (ai !== bi) return ai - bi;
      return a.buildIdx - b.buildIdx;
    })
    .map((x) => x.entry);
  const hiddenSet = new Set(input.layoutHiddenIds);
  // A roadmap board moves to Roadmap & Goals only while the feature is on, so
  // that menu (which then always holds the Roadmap link) is there to hold it.
  // It keeps its place in moreSequence, so saved order survives a toggle.
  const roadmapOn = enabledFeatures.includes("roadmap");
  const isRoadmapBoard = (e: MoreEntry) => roadmapOn && e.board?.type === "ROADMAP";
  const more = ordered.filter((e) => !hiddenSet.has(e.token) && !isRoadmapBoard(e));
  const roadmapBoards = ordered.filter((e) => !hiddenSet.has(e.token) && isRoadmapBoard(e));
  const hidden = ordered.filter((e) => hiddenSet.has(e.token));

  return {
    slots,
    roadmapGoals,
    more,
    roadmapBoards,
    moreSequence: ordered.map((e) => e.token),
    hidden,
    defaultHref: defaultHref(input, slots),
  };
}

function defaultHref(input: LayoutTabsInput, slots: SlotTab[]): string {
  const { base, boards, enabledFeatures, defaults } = input;
  const forBoard = (id: string): string | null => {
    const board = boards.find((b) => b.id === id);
    if (!board) return null;
    // A board of a slot type picks only the slot: the header team's board.
    const slot = slotForBoardType(board.type);
    if (slot) return slots.find((s) => s.key === slot)!.href;
    return boardHref(base, board);
  };
  const forToken = (token: string | null): string | null => {
    if (!token) return null;
    if (token.startsWith("feature:")) {
      const key = token.slice("feature:".length);
      const route = FEATURE_ROUTES[key];
      return route && enabledFeatures.includes(key) ? `${base}/${route}` : null;
    }
    if (token.startsWith("board:")) return forBoard(token.slice("board:".length));
    return null;
  };
  return (
    forToken(defaults.userDefaultTab) ??
    (defaults.userDefaultBoardId ? forBoard(defaults.userDefaultBoardId) : null) ??
    forToken(defaults.projectDefaultTab) ??
    (defaults.projectDefaultBoardId ? forBoard(defaults.projectDefaultBoardId) : null) ??
    slots.find((s) => s.key === "sprint")!.href
  );
}

/** Cap on each saved More list (the tab-prefs route refuses longer ones). */
export const MAX_LAYOUT_TOKENS = 2000;

/** Whether a More token names something live: a visible board, or an enabled More feature. */
export function isLiveMoreToken(token: string, boards: LayoutBoard[], enabledFeatures: string[]): boolean {
  if (token.startsWith("board:")) {
    const id = token.slice("board:".length);
    return boards.some((b) => b.id === id);
  }
  if (token.startsWith("feature:")) {
    const key = token.slice("feature:".length);
    return MORE_FEATURE_KEYS.includes(key) && enabledFeatures.includes(key);
  }
  return false;
}

/**
 * The `layoutMoreOrder` to write after moving one visible More entry up or
 * down. Starts from `moreSequence` (so the first move from empty prefs works),
 * swaps the entry with its visible neighbour, then re-inserts every saved token
 * whose board fills a slot right now at its saved index, so it keeps its place
 * when it comes back to More. Dead tokens are dropped; the result is capped.
 * Returns null when the move is not possible (first up, last down, unknown).
 */
export function moreOrderAfterMove(
  input: LayoutTabsInput,
  token: string,
  dir: "up" | "down",
): string[] | null {
  const lt = layoutTabs(input);
  const visible = lt.more.map((e) => e.token);
  const i = visible.indexOf(token);
  const j = dir === "up" ? i - 1 : i + 1;
  if (i === -1 || j < 0 || j >= visible.length) return null;
  const seq = [...lt.moreSequence];
  const a = seq.indexOf(visible[i]);
  const b = seq.indexOf(visible[j]);
  [seq[a], seq[b]] = [seq[b], seq[a]];

  const slotBoardTokens = new Set(lt.slots.flatMap((s) => (s.board ? [`board:${s.board.id}`] : [])));
  input.layoutMoreOrder.forEach((t, savedIdx) => {
    if (slotBoardTokens.has(t) && !seq.includes(t)) seq.splice(Math.min(savedIdx, seq.length), 0, t);
  });
  return seq
    .filter((t) => isLiveMoreToken(t, input.boards, input.enabledFeatures))
    .slice(0, MAX_LAYOUT_TOKENS);
}

/**
 * The `layoutHiddenIds` to write after hiding or showing one More entry. A
 * token is dropped only when it names no visible board and no enabled More
 * feature: a hidden board that fills a slot right now keeps its token.
 */
export function moreHiddenAfter(
  input: LayoutTabsInput,
  token: string,
  hide: boolean,
): string[] {
  const rest = input.layoutHiddenIds.filter((t) => t !== token);
  const next = hide ? [...rest, token] : rest;
  return [...new Set(next)]
    .filter((t) => isLiveMoreToken(t, input.boards, input.enabledFeatures))
    .slice(0, MAX_LAYOUT_TOKENS);
}

/** The viewer's own Team layout prefs for one project, as the provider seeds them. */
export interface TeamLayoutPrefs {
  /** The resolved header team; null = All teams. */
  teamId: string | null;
  standup: boolean;
  layoutHiddenIds: string[];
  layoutMoreOrder: string[];
}

export const EMPTY_TEAM_LAYOUT_PREFS: TeamLayoutPrefs = {
  teamId: null,
  standup: false,
  layoutHiddenIds: [],
  layoutMoreOrder: [],
};

/** Whether the team step is on for a view, and which team it uses. */
export type EffectiveTeam = { active: false } | { active: true; teamId: string | null; locked: boolean };

/**
 * The single "is the team step on" rule: Team layout on, and a board of one of
 * the five slot types. Then the board's own team wins, else the header value
 * (null = All teams).
 */
export function effectiveTeam(a: {
  teamLayout: boolean;
  boardType: string | null;
  boardTeamId: string | null;
  headerTeamId: string | null;
}): EffectiveTeam {
  if (!a.teamLayout || !isSlotBoardType(a.boardType)) return { active: false };
  return { active: true, teamId: a.boardTeamId ?? a.headerTeamId, locked: a.boardTeamId !== null };
}
