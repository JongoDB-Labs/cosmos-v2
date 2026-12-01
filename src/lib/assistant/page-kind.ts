/**
 * What kind of page the user has open, as a fixed label for the assistant.
 *
 * Derived from the route PATTERN, never sent as the raw path: the path carries
 * the org slug, a project key and board slugs, which are names. The label says
 * only "the user is on a board" or "on settings". Client-safe and pure; the
 * server accepts only these values (`lib/ai/page-context.ts`).
 */
export const PAGE_KINDS = [
  "home",
  "projects",
  "project",
  "board",
  "project-settings",
  "project-members",
  "sprints",
  "work-items",
  "meetings",
  "notes",
  "files",
  "inbox",
  "settings",
  "other",
] as const;

export type PageKind = (typeof PAGE_KINDS)[number];

const TOP_LEVEL: Partial<Record<string, PageKind>> = {
  projects: "projects",
  "work-items": "work-items",
  meetings: "meetings",
  notes: "notes",
  files: "files",
  inbox: "inbox",
  settings: "settings",
};

const IN_PROJECT: Partial<Record<string, PageKind>> = {
  settings: "project-settings",
  members: "project-members",
  intervals: "sprints",
};

/** `/acme/projects/FAL/boards/kanban` → `"board"`. */
export function pageKindFor(pathname: string): PageKind {
  const [, section, projectKey, sub, subId] = pathname.split("?")[0].split("/").filter(Boolean);
  if (!section) return "home";
  if (section === "projects" && projectKey) {
    if (sub === "boards" && subId) return "board";
    return (sub && IN_PROJECT[sub]) || "project";
  }
  return TOP_LEVEL[section] ?? "other";
}
