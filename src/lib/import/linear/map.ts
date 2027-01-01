/**
 * Linear issue → Cosmos work item, as pure functions: no database, no clock.
 *
 * Everything Cosmos has no column for is written where a reader can see it (the
 * block under the description) rather than dropped.
 */
import { createHash } from "node:crypto";
import type { ColumnCategory, LinkType, Priority } from "@prisma/client";
import type { LinearIssue, LinearProject } from "@/lib/openapi/schemas/linear-import";

/** What marks an imported row, in `WorkItem.externalSource`. */
export const LINEAR_SOURCE = "linear";

const CATEGORY: Record<string, ColumnCategory> = {
  triage: "TODO",
  backlog: "TODO",
  unstarted: "TODO",
  started: "IN_PROGRESS",
  completed: "DONE",
  canceled: "CANCELLED",
  duplicate: "CANCELLED",
};
const TYPE_ORDER = Object.keys(CATEGORY);

/** The status key for a Linear state name. Linear spells it "Canceled"; Cosmos's own key is `cancelled`. */
export function statusKey(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "status";
  return slug === "canceled" ? "cancelled" : slug;
}

/** A team's states as board columns, in Linear's order: by type, then position. */
export function statusColumns(states: readonly { name: string; type: string; position?: number; color?: string | null }[]) {
  const seen = new Set<string>();
  return [...states]
    .sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || (a.position ?? 0) - (b.position ?? 0))
    .map((s) => ({ key: statusKey(s.name), name: s.name, color: s.color ?? undefined, category: CATEGORY[s.type] ?? "TODO" }))
    .filter((c) => !seen.has(c.key) && seen.add(c.key));
}

/**
 * Linear's 0 is "no priority"; Cosmos has no such value, and MEDIUM is what its
 * own items get when nobody picks one. The item's text says none was set.
 */
export const PRIORITY: readonly Priority[] = ["MEDIUM", "CRITICAL", "HIGH", "MEDIUM", "LOW"];

/** `duplicate` and `blocks` read source → target in both products. */
export const LINK_TYPE: Record<string, LinkType> = { blocks: "BLOCKS", related: "RELATES", duplicate: "DUPLICATES" };

export function labelNames(issue: Pick<LinearIssue, "labels">): string[] {
  // A grouped label means little without its group ("Owner: Design", not "Design").
  const names = issue.labels.map((l) => (l.parent?.name ? `${l.parent.name}: ${l.name}` : l.name).trim()).filter(Boolean);
  return [...new Map(names.map((n) => [n.toLowerCase(), n])).values()].sort((a, b) => a.localeCompare(b));
}

/** A name to show for someone. Linear falls back to the email as the name; an address is never published. */
export function displayName(p: { name?: string | null } | null | undefined): string {
  const name = p?.name?.trim();
  return name ? name.split("@")[0] : "someone";
}

const clean = (s: string) => s.replaceAll("\u0000", "");
const webUrl = (u: string) => /^https?:\/\//i.test(u);
const mdLink = (label: string, url: string) =>
  `[${label.replace(/\s+/g, " ").replace(/([[\]\\])/g, "\\$1")}](${url.replaceAll("(", "%28").replaceAll(")", "%29").replace(/\s/g, "%20")})`;

const teamOf = (identifier: string) => identifier.slice(0, identifier.lastIndexOf("-"));
const FORWARD: Record<string, string> = { blocks: "Blocks", related: "Related to", duplicate: "Duplicate of" };
const BACKWARD: Record<string, string> = { blocks: "Blocked by", related: "Related to", duplicate: "Duplicated by" };

/**
 * Parents and relations in another team. Work-item links join two items of ONE
 * project (the links API returns both titles to anyone who can read either), so
 * these become text, and by number only: a title could belong to a project the
 * reader can't open.
 */
export function otherTeamRefs(issue: Pick<LinearIssue, "identifier" | "parent" | "relations" | "inverseRelations">): string[] {
  const own = teamOf(issue.identifier);
  const lines = new Map<string, Set<string>>();
  const add = (label: string | undefined, other: string) => {
    if (!label || teamOf(other) === own) return;
    lines.set(label, (lines.get(label) ?? new Set()).add(other));
  };
  if (issue.parent) add("Parent", issue.parent.identifier);
  for (const r of issue.relations) add(FORWARD[r.type], r.relatedIssue.identifier);
  for (const r of issue.inverseRelations) add(BACKWARD[r.type], r.issue.identifier);
  return [...lines].map(([label, ids]) => `${label} (in Linear): ${[...ids].sort().join(", ")}`);
}

export function describe(issue: LinearIssue, creatorKnown: boolean): string {
  const notes: string[] = [];
  if (issue.previousIdentifiers.length) notes.push(`Earlier numbers: ${issue.previousIdentifiers.join(", ")}`);
  if (!creatorKnown) notes.push(`Created by ${displayName(issue.creator)}`);
  if (issue.priority === 0) notes.push("No priority was set in Linear");
  if (issue.cycle) notes.push(`Cycle: ${issue.cycle.name || issue.cycle.number}`);
  if (issue.archivedAt) notes.push(`Archived in Linear on ${issue.archivedAt.slice(0, 10)}`);
  notes.push(...otherTeamRefs(issue));
  for (const a of issue.attachments) if (webUrl(a.url)) notes.push(mdLink(a.title || a.url, a.url));
  const source = `Imported from Linear: ${webUrl(issue.url) ? mdLink(issue.identifier, issue.url) : issue.identifier}`;
  return clean([issue.description?.trimEnd() ?? "", ["---", "", source, ...(notes.length ? ["", ...notes.map((n) => `- ${n}`)] : [])].join("\n")].filter(Boolean).join("\n\n"));
}

/** Files Linear hosts need a Linear sign-in, and go with the workspace. */
export function uploadCount(issue: LinearIssue): number {
  const all = [issue.description ?? "", ...issue.comments.map((c) => c.body), ...issue.attachments.map((a) => a.url)].join("\n");
  return all.split("uploads.linear.app").length - 1;
}

/** The fields an import owns, in one comparable form for a mapped issue and a stored row alike. */
export interface ImportedFields {
  title: string;
  description: string;
  columnKey: string;
  priority: string;
  assigneeId: string | null;
  storyPoints: number | null;
  dueDate: Date | null;
  actualStart: Date | null;
  completedAt: Date | null;
  labels: readonly string[];
  custom: Readonly<Record<string, unknown>>;
}

/** A fingerprint of those fields: how a re-run tells an edit made in Cosmos from a change made in Linear. */
export function fingerprint(f: ImportedFields): string {
  const day = (d: Date | null) => d?.toISOString() ?? null;
  const custom = Object.keys(f.custom).sort().filter((k) => f.custom[k] != null && f.custom[k] !== "").map((k) => [k, f.custom[k]]);
  return createHash("sha256")
    .update(
      JSON.stringify([
        f.title, f.description, f.columnKey, f.priority, f.assigneeId, f.storyPoints, day(f.dueDate), day(f.actualStart),
        day(f.completedAt), f.labels.map((l) => l.toLowerCase()).sort(), custom,
      ]),
    )
    .digest("hex");
}

export const textHash = (s: string) => createHash("sha256").update(s).digest("hex");

const date = (s: string | null | undefined) => (s ? new Date(s) : null);

/** Everything but the people, which need the org's members. */
export function mapIssue(issue: LinearIssue, who: { assigneeId: string | null; creatorKnown: boolean }) {
  const category = CATEGORY[issue.state.type] ?? "TODO";
  return {
    title: clean(issue.title).trim() || issue.identifier,
    description: describe(issue, who.creatorKnown),
    columnKey: statusKey(issue.state.name),
    priority: PRIORITY[issue.priority],
    assigneeId: who.assigneeId,
    storyPoints: issue.estimate == null ? null : Math.round(issue.estimate),
    dueDate: date(issue.dueDate),
    actualStart: date(issue.startedAt),
    // Set only for finished work, as Cosmos does: a cancelled item was not delivered.
    completedAt: category === "DONE" ? date(issue.completedAt ?? issue.updatedAt) : null,
  };
}

/** When the issue entered the state it is in now, as near as Linear says. */
export const enteredStateAt = (i: LinearIssue) =>
  new Date((i.state.type === "completed" ? i.completedAt : ["canceled", "duplicate"].includes(i.state.type) ? i.canceledAt : i.state.type === "started" ? i.startedAt : null) ?? i.createdAt);

/** What to keep of the original, without email addresses (the record is readable by anyone who can read the item). */
export function originalRecord(issue: LinearIssue) {
  return {
    id: issue.id,
    identifier: issue.identifier,
    url: issue.url,
    previousIdentifiers: issue.previousIdentifiers,
    creator: displayName(issue.creator),
    assignee: issue.assignee ? displayName(issue.assignee) : null,
    priority: issue.priority,
    estimate: issue.estimate ?? null,
    state: issue.state,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    canceledAt: issue.canceledAt ?? null,
    archivedAt: issue.archivedAt ?? null,
    project: issue.project?.name ?? null,
    milestone: issue.projectMilestone?.name ?? null,
    parent: issue.parent?.identifier ?? null,
  };
}

/** A comment's author and text. Someone with no Cosmos account is named in the text. */
export function mapComment(c: LinearIssue["comments"][number], authorId: string | null): string {
  const body = clean(c.body);
  return authorId ? body : `_${displayName(c.user ?? c.botActor ?? c.externalUser)} wrote in Linear:_\n\n${body}`;
}

/** A Linear project as one Markdown page: what it says, its milestones and its updates. */
export function projectPage(p: LinearProject): string {
  const facts = [
    p.status && `Status: ${p.status.name}`,
    p.lead && `Lead: ${displayName(p.lead)}`,
    p.startDate && `Start: ${p.startDate}`,
    p.targetDate && `Target: ${p.targetDate}`,
    p.url && webUrl(p.url) && `Linear: ${p.url}`,
  ].filter(Boolean);
  const parts = [`# ${p.name}`, facts.map((f) => `- ${f}`).join("\n"), p.description ?? "", p.content ?? ""];
  if (p.projectMilestones.length) {
    parts.push("## Milestones");
    for (const m of p.projectMilestones) parts.push(`### ${m.name}${m.targetDate ? ` (${m.targetDate})` : ""}`, m.description ?? "");
  }
  if (p.projectUpdates.length) {
    parts.push("## Updates");
    for (const u of p.projectUpdates) parts.push(`### ${u.createdAt.slice(0, 10)}, ${displayName(u.user)}${u.health ? ` (${u.health})` : ""}`, u.body);
  }
  return clean(parts.filter((x) => x.trim()).join("\n\n")) + "\n";
}
