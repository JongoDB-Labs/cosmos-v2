/**
 * Whether a record may be quoted is decided on the WHOLE record, never on the
 * part a tool happened to return.
 *
 * Tools return titles, snippets, one page of a document, a meeting without its
 * transcript. The marking tripwire (`detectMarkings`) reads what is leaving, so
 * a banner in the part left behind says nothing about the part that goes. Here
 * every record named in a result is looked up and judged in full, and one that
 * is marked keeps its ids, numbers and dates and loses its text. The rest of
 * the result is untouched: one marked ticket doesn't blank a list.
 *
 * Applied to every tool result inside `executeTool`, so the assistant, the
 * channel bots and the MCP endpoint all get it, and a new tool is covered by
 * returning rows with their ids, as they all do.
 */
import { EXPOSABLE_FIELDS } from "@/lib/ai/egress/projection";
import { isMarkingLevel, type ClassificationLevel } from "@/lib/classification/levels";
import { detectMarkings, GAP_SQL, MARKING_GUARD_SQL } from "@/lib/classification/markings";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
/** Both ends of a link, whose titles ride on the link's own row. */
const LINK_ENDS = ["sourceItemId", "targetItemId"];
/**
 * Where an executor says which records a piece of text names when the caller may
 * not be told: a saved query can name a project they can't see. Read here and
 * taken off before anything is judged or returned (`idsIn`). A symbol, so that
 * it couldn't be written out as JSON even if it were missed.
 */
export const NAMES_RECORDS = Symbol("the records this text names");
type About = Map<object, string[]>;

/** Every record an object points at, field by field: its own `id`, and each field named like `projectId`. */
const pointers = (o: Record<string, unknown>): [string, string][] =>
  Object.entries(o).filter((e): e is [string, string] => (e[0] === "id" || e[0].endsWith("Id")) && isUuid(e[1]));
/**
 * The records an object's text belongs to. Its own, when it has an id: a ticket
 * in a marked project isn't marked by that. With none (a person's projects, as
 * `{ projectId, name }`), whatever its other ids name.
 */
export const recordsOf = (o: Record<string, unknown>): string[] =>
  pointers(o).filter(([k]) => !isUuid(o.id) || k === "id" || LINK_ENDS.includes(k)).map(([, id]) => id);
/** `projectName` beside `projectId` is that project's text, on whoever's row it sits. */
const borrowedFrom = (key: string, o: Record<string, unknown>) => {
  const owner = /^(\w+)(?:Name|Title|Text|Key|Label|Description)$/.exec(key)?.[1];
  return owner && isUuid(o[`${owner}Id`]) ? (o[`${owner}Id`] as string) : null;
};
const NO_ID = "This record could not be checked for a classification marking. Open it in Cosmos.";
const TEXT_WITHHELD = "This record carries a classification marking. Open it in Cosmos.";

/** `classification` is the level a person set on a comment or a register entry. */
type Row = { id: string; classification?: ClassificationLevel | null };
type Where = { where: { orgId: string; id: { in: string[] } } };

/**
 * Every kind of record a tool can return. Whole rows, not a list of fields: a
 * column added later is judged without anyone remembering to add it here.
 */
const RECORDS: Record<string, { table: string; load: (w: Where) => Promise<Row[]> }> = {
  work_item: { table: "work_items", load: (w) => prisma.workItem.findMany(w) },
  comment: { table: "comments", load: (w) => prisma.comment.findMany(w) },
  note: { table: "notes", load: (w) => prisma.note.findMany(w) },
  meeting: { table: "sync_meetings", load: (w) => prisma.syncMeeting.findMany({ ...w, include: { attendees: true } }) },
  contract: { table: "contracts", load: (w) => prisma.contract.findMany(w) },
  risk: { table: "risks", load: (w) => prisma.risk.findMany(w) },
  blocker: { table: "blockers", load: (w) => prisma.blocker.findMany(w) },
  deliverable: { table: "deliverables", load: (w) => prisma.deliverable.findMany(w) },
  change_request: { table: "change_requests", load: (w) => prisma.changeRequest.findMany(w) },
  feedback: { table: "feedback_items", load: (w) => prisma.feedbackItem.findMany(w) },
  objective: { table: "objectives", load: (w) => prisma.objective.findMany(w) },
  key_result: { table: "key_results", load: ({ where: { orgId, id } }) => prisma.keyResult.findMany({ where: { id, objective: { orgId } } }) },
  goal: { table: "goals", load: (w) => prisma.goal.findMany(w) },
  milestone: { table: "milestones", load: (w) => prisma.milestone.findMany(w) },
  kpi: { table: "kpis", load: (w) => prisma.kpi.findMany(w) },
  interval: { table: "intervals", load: (w) => prisma.interval.findMany(w) },
  // SCOPING NOTE: only projects the result already names, and only to take text out of it.
  project: { table: "projects", load: (w) => prisma.project.findMany(w) },
  compliance_control: { table: "compliance_controls", load: (w) => prisma.complianceControl.findMany(w) },
  saved_view: { table: "saved_views", load: (w) => prisma.savedView.findMany(w) },
  time_entry: { table: "time_entries", load: (w) => prisma.timeEntry.findMany(w) },
};
/** Which kinds these ids are, asked once, so that a list of tickets reads tickets and not every table. */
async function kindsOf(ids: string[]): Promise<Set<string>> {
  const tables = [...Object.entries(RECORDS).map(([kind, r]) => [kind, r.table]), ["document", "documents"]];
  const rows = await prisma.$queryRaw<{ kind: string }[]>(Prisma.join(
    tables.map(([kind, table]) => Prisma.sql`SELECT ${kind} AS kind WHERE EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE id = ANY(${ids}::uuid[]))`),
    " UNION ALL ",
  ));
  return new Set(rows.map((r) => r.kind));
}

/** What is judged in full: the test holds every tool's records to being here, or to having nothing left behind. */
export const JUDGED_WHOLE = new Set([...Object.keys(RECORDS), "document"]);

/** Long enough for hundreds of megabytes, short enough not to hold a caller. Each of the two stages has it. */
const SCAN_MS = 5_000;
/** Text that stops partway through a marking. */
const CUT = /(?:CONTROLLED(?: UNCLASSIFIED)?|LAW(?: ENFORCEMENT)?|\/\/) ?$/i;
/** White space, however much and however written, as one space: what is compared is words, not their distance. */
const closeUp = (text: string) => text.replace(/\\(?:[bfnrt]|u[0-9a-fA-F]{4})/g, " ").replace(/\s+/g, " ");

/** Whether any of these blocks of a document is marked, alone or with the text that follows it. Past `deadline`, yes. */
async function markedBlocks(documentId: string, ids: string[], deadline: number): Promise<boolean> {
  const late = () => Date.now() > deadline;
  const cut: { ordinal: number; end: string }[] = [];
  for (let at = 0; at < ids.length; at += 1_000) {
    if (late()) return true;
    const blocks = await prisma.documentBlock.findMany({ where: { documentId, id: { in: ids.slice(at, at + 1_000) } }, select: { ordinal: true, text: true, html: true, data: true } });
    for (const b of blocks) {
      if (detectMarkings(b.text) || detectMarkings(b.html ?? "") || detectMarkings(b.data ?? "")) return true;
      const end = closeUp(b.text).slice(-200);
      if (CUT.test(end)) cut.push({ ordinal: b.ordinal, end });
    }
  }
  // No marking is longer than three words, so two more pieces with words in them settle it.
  for (let at = 0; at < cut.length; at += 500) {
    if (late()) return true;
    const some = cut.slice(at, at + 500);
    const wanted = [...new Set(some.flatMap((c) => Array.from({ length: LOOK_ON }, (_, i) => c.ordinal + 1 + i)))];
    const rows = await prisma.$queryRaw<{ ordinal: number; start: string }[]>`
      SELECT ordinal, left(regexp_replace(text, ${`${GAP_SQL}+`}, ' ', 'g'), 200) AS start
      FROM document_blocks WHERE document_id = ${documentId}::uuid AND ordinal = ANY(${wanted}::int[])`;
    const next = new Map(rows.map((r) => [r.ordinal, r.start]));
    for (const { ordinal, end } of some) {
      const pieces: string[] = [];
      let blank = 0;
      for (let i = 1; i <= LOOK_ON; i++) {
        const piece = next.get(ordinal + i);
        if (piece?.trim()) pieces.push(piece);
        else if (piece !== undefined) blank++;
      }
      // Nothing but empty pieces for as far as this looks: not judged, so not shown.
      if (detectMarkings([end, ...pieces].join(" ")) || (pieces.length < 2 && pieces.length + blank === LOOK_ON)) return true;
    }
  }
  return false;
}
const LOOK_ON = 8;

/** Reviewed: this only ever takes text away, so it needs no one's permission to look. */
export async function markedDocuments(orgId: string, ids: string[]): Promise<string[]> {
  const docs = await prisma.document.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, title: true, filename: true, classificationLevel: true } });
  const marked = new Set(docs.filter((d) => isMarkingLevel(d.classificationLevel) || detectMarkings([d.title, d.filename])).map((d) => d.id));
  const rest = docs.map((d) => d.id).filter((id) => !marked.has(id));
  if (rest.length === 0) return [...marked];
  // A file is mostly text with nothing in it, and can be many megabytes: the
  // database picks out the blocks worth reading, and those alone are read. Should
  // that take too long it throws, and a caller that can't judge shows no text.
  const [, hits] = await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('statement_timeout', ${String(SCAN_MS)}, true)`,
    prisma.$queryRaw<{ id: string; documentId: string }[]>`
      SELECT id, document_id AS "documentId" FROM document_blocks
      WHERE org_id = ${orgId}::uuid AND document_id = ANY(${rest}::uuid[])
        AND (text ~* ${MARKING_GUARD_SQL} OR html ~* ${MARKING_GUARD_SQL} OR data::text ~* ${MARKING_GUARD_SQL})
      ORDER BY document_id, ordinal`,
  ]);
  const byDocument = new Map<string, string[]>();
  for (const h of hits) {
    const blocks = byDocument.get(h.documentId);
    if (blocks) blocks.push(h.id); else byDocument.set(h.documentId, [h.id]);
  }
  const deadline = Date.now() + SCAN_MS;
  for (const [documentId, blocks] of byDocument) if (await markedBlocks(documentId, blocks, deadline)) marked.add(documentId);
  return [...marked];
}

/** Every id in a result, into `into`; what was said under NAMES_RECORDS moves to `about`, off the result. */
function idsIn(value: unknown, into: Set<string>, about: About): void {
  if (Array.isArray(value)) for (const v of value) idsIn(v, into, about);
  else if (value && typeof value === "object" && !(value instanceof Date)) {
    const o = value as Record<string, unknown>;
    const named = (o as { [NAMES_RECORDS]?: string[] })[NAMES_RECORDS];
    if (named) {
      about.set(o, named);
      delete (o as { [NAMES_RECORDS]?: string[] })[NAMES_RECORDS];
      for (const id of named) into.add(id);
    }
    for (const [, id] of pointers(o)) into.add(id);
    for (const v of Object.values(o)) idsIn(v, into, about);
  }
}

const structural = (o: Record<string, unknown>, entity: string, why: string) => {
  const keep = new Set(EXPOSABLE_FIELDS[entity] ?? []);
  const kept = Object.entries(o).filter(([k, v]) =>
    v === null || typeof v === "number" || typeof v === "boolean" || v instanceof Date
    // A level of "CUI" reads as a marking to the gate after this one, which would then blank the whole list.
    || (typeof v === "string" && (keep.has(k) || UUID.test(v)) && !detectMarkings(v)));
  return { ...Object.fromEntries(kept), textWithheld: why };
};

/**
 * `output` with the text of every marked record taken out; the same object when
 * there is none. `entity` is what the tool returns (egress `entityTypeForTool`):
 * a list of records judged here whose row carries no id can't be looked up, so
 * that row loses its text too.
 */
export async function withoutMarkedRecords(orgId: string, output: unknown, entity?: string): Promise<unknown> {
  const found = new Set<string>();
  const about: About = new Map();
  idsIn(output, found, about);
  const ids = [...found];
  const marked = new Map<string, string>();
  if (ids.length > 0) {
    const where = { where: { orgId, id: { in: ids } } };
    const kinds = await kindsOf(ids);
    await Promise.all([
      kinds.has("document") && markedDocuments(orgId, ids).then((docs) => docs.forEach((id) => marked.set(id, "document"))),
      ...Object.entries(RECORDS).filter(([kind]) => kinds.has(kind)).map(async ([kind, { load }]) => {
        for (const row of await load(where)) if ((row.classification && isMarkingLevel(row.classification)) || detectMarkings(row)) marked.set(row.id, kind);
      }),
    ]);
  }

  let changed = false;
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (!value || typeof value !== "object" || value instanceof Date) return value;
    const o = value as Record<string, unknown>;
    const kind = [...recordsOf(o), ...(about.get(o) ?? [])].map((id) => marked.get(id)).find((e) => e !== undefined);
    if (kind !== undefined) {
      changed = true;
      return structural(o, kind, TEXT_WITHHELD);
    }
    return Object.fromEntries(Object.entries(o).flatMap(([k, v]) => {
      const owner = typeof v === "string" ? borrowedFrom(k, o) : null;
      if (owner === null || !marked.has(owner)) return [[k, strip(v)]];
      changed = true;
      return [];
    }));
  };
  const named = (row: unknown): unknown => {
    if (!row || typeof row !== "object" || Array.isArray(row) || UUID.test(String((row as { id?: unknown }).id))) return strip(row);
    changed = true;
    return structural(row as Record<string, unknown>, entity!, NO_ID);
  };
  const judged = entity && JUDGED_WHOLE.has(entity) && !isError(output) ? eachRecord(output, named, strip) : strip(output);
  return changed ? judged : output;
}

const isError = (value: unknown) => !!value && typeof value === "object" && "error" in value;

/** Where a tool puts its records: a bare list, or a list inside its wrapper (see `projectResult`). */
function eachRecord(output: unknown, record: (row: unknown) => unknown, rest: (value: unknown) => unknown): unknown {
  if (Array.isArray(output)) return output.map(record);
  if (!output || typeof output !== "object") return output;
  if (UUID.test(String((output as { id?: unknown }).id))) return rest(output);
  return Object.fromEntries(Object.entries(output).map(([k, v]) => [k, Array.isArray(v) ? v.map(record) : rest(v)]));
}

const isWithheld = (v: unknown) => [TEXT_WITHHELD, NO_ID].includes(String((v as { textWithheld?: unknown } | null)?.textWithheld));

/** How many records in a judged result lost their text, for the egress log. */
export function withheldRecords(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + withheldRecords(v), 0);
  if (!value || typeof value !== "object" || value instanceof Date) return 0;
  const o = value as Record<string, unknown>;
  return isWithheld(o) ? 1 : Object.values(o).reduce<number>((n, v) => n + withheldRecords(v), 0);
}

/**
 * The original rows behind the records that lost their text, in the same
 * places, and nothing else: an opaque handle is minted for what was withheld,
 * never over a neighbour's text the model can already read.
 */
export function originalsOfMarked(judged: unknown, original: unknown): unknown {
  const one = (j: unknown, o: unknown) => (isWithheld(j) ? o : null);
  const list = (j: unknown[], o: unknown) => j.map((v, i) => one(v, (o as unknown[])[i]));
  if (Array.isArray(judged)) return list(judged, original);
  if (!judged || typeof judged !== "object") return null;
  return Object.fromEntries(Object.entries(judged).flatMap(([k, v]) => (Array.isArray(v) ? [[k, list(v, (original as Record<string, unknown>)[k])]] : [])));
}
