import { z } from "zod";
import { Uuid } from "./common";

/**
 * The body and answer of the Linear import (`POST /orgs/{orgId}/import/linear`).
 * The shapes are what `tools/linear-import/export.py` writes, so a team's file
 * can be sent as it is, a slice of its issues at a time. Fields the importer
 * doesn't use are dropped by these schemas, never stored.
 */
const text = (max: number) => z.string().max(max);
/** What an INTEGER column holds. */
const INT32 = 2 ** 31 - 1;
const when = z.iso.datetime({ offset: true });
const person = z.object({ name: text(300).nullish(), email: text(320).nullish() });
const ref = z.object({ id: text(64), identifier: text(40) });

export const LinearIssue = z.object({
  id: text(64),
  identifier: text(40),
  number: z.number().int().positive().max(INT32),
  title: text(1000),
  description: text(400_000).nullish(),
  url: text(2000),
  priority: z.number().int().min(0).max(4),
  estimate: z.number().min(-INT32).max(INT32).nullish(),
  dueDate: z.iso.date().nullish(),
  createdAt: when,
  updatedAt: when,
  startedAt: when.nullish(),
  completedAt: when.nullish(),
  canceledAt: when.nullish(),
  archivedAt: when.nullish(),
  previousIdentifiers: z.array(text(40)).max(100).default([]),
  state: z.object({ name: text(200), type: text(40) }),
  assignee: person.nullish(),
  creator: person.nullish(),
  parent: ref.nullish(),
  project: z.object({ name: text(500) }).nullish(),
  projectMilestone: z.object({ name: text(500) }).nullish(),
  cycle: z.object({ number: z.number().int(), name: text(300).nullish() }).nullish(),
  labels: z.array(z.object({ name: text(200), parent: z.object({ name: text(200) }).nullish() })).max(100).default([]),
  comments: z
    .array(
      z.object({
        id: text(64),
        body: text(400_000),
        createdAt: when,
        editedAt: when.nullish(),
        user: person.nullish(),
        botActor: z.object({ name: text(300).nullish() }).nullish(),
        externalUser: z.object({ name: text(300).nullish() }).nullish(),
        parent: z.object({ id: text(64) }).nullish(),
      }),
    )
    .max(5000)
    .default([]),
  relations: z.array(z.object({ id: text(64), type: text(40), relatedIssue: ref })).max(1000).default([]),
  inverseRelations: z.array(z.object({ id: text(64), type: text(40), issue: ref })).max(1000).default([]),
  attachments: z.array(z.object({ title: text(1000).nullish(), url: text(4000) })).max(500).default([]),
});
export type LinearIssue = z.output<typeof LinearIssue>;

export const LinearProject = z.object({
  id: text(64),
  name: text(500),
  description: text(20_000).nullish(),
  content: text(1_000_000).nullish(),
  url: text(2000).nullish(),
  startDate: z.iso.date().nullish(),
  targetDate: z.iso.date().nullish(),
  status: z.object({ name: text(200) }).nullish(),
  lead: person.nullish(),
  projectMilestones: z
    .array(z.object({ name: text(500), description: text(50_000).nullish(), targetDate: z.iso.date().nullish() }))
    .max(500)
    .default([]),
  documents: z.array(z.object({ id: text(64), title: text(500), content: text(1_000_000).nullish(), url: text(2000).nullish() })).max(500).default([]),
  projectUpdates: z.array(z.object({ body: text(200_000), health: text(40).nullish(), createdAt: when, user: person.nullish() })).max(1000).default([]),
});
export type LinearProject = z.output<typeof LinearProject>;

export const LinearImportBody = z.object({
  mode: z.enum(["validate", "commit"]).describe("`validate` reports what would happen and writes nothing."),
  step: z
    .enum(["items", "relations", "documents"])
    .describe("Send every slice of issues as `items` first, then every slice again as `relations`, then the projects as `documents`."),
  project: z.object({
    key: z.string().min(2).max(10).regex(/^[A-Z][A-Z0-9]*$/, "Key must be uppercase alphanumeric"),
    name: z.string().min(1).max(100),
    teamScopedAccess: z.boolean().describe("True makes the project visible only to its members (and org admins), from the moment it exists."),
  }),
  team: z.object({
    id: text(64),
    key: text(20),
    states: z.array(z.object({ name: text(200), type: text(40), position: z.number().optional(), color: text(30).nullish() })).min(1).max(100),
    members: z.array(person).max(1000).default([]),
  }),
  people: z
    .record(z.string().max(320), z.string().max(320))
    .default({})
    .describe("Linear email to Cosmos email, for people who sign in to the two with different addresses."),
  labels: z
    .enum(["catalog", "field"])
    .optional()
    .describe(
      "Where Linear labels go: the org's label catalogue, or a text field on this project only. Label names in the catalogue are " +
        "visible to the whole org, so a members-only project defaults to `field`.",
    ),
  issues: z.array(LinearIssue).max(500).default([]),
  projects: z.array(LinearProject).max(200).default([]),
});
export type LinearImportBody = z.output<typeof LinearImportBody>;

const note = z.object({ issue: z.string(), reason: z.string() });
export const LinearImportReport = z.object({
  mode: z.enum(["validate", "commit"]),
  step: z.enum(["items", "relations", "documents"]),
  project: z.object({ id: Uuid.nullable(), key: z.string(), created: z.boolean() }),
  items: z.object({ created: z.number(), updated: z.number(), unchanged: z.number() }),
  comments: z.object({ created: z.number(), updated: z.number() }),
  relations: z.object({
    parentsSet: z.number(),
    linksCreated: z.number(),
    otherProject: z.number().describe("Parents and relations to an issue outside this project: written as text on the item, since links stay inside a project."),
  }),
  documents: z.object({ created: z.number(), existing: z.number() }),
  conflicts: z.array(note).describe("Items changed in Cosmos since the import: left alone."),
  errors: z.array(note),
  warnings: z.array(note),
  unmappedPeople: z.array(z.string()).describe("People in the Linear data with no Cosmos member; their work is attributed by name in the text."),
  linearUploads: z.array(z.object({ issue: z.string(), count: z.number() })).describe("Items that embed files stored at Linear, which stop opening once that workspace closes."),
});
export type LinearImportReport = z.output<typeof LinearImportReport>;
