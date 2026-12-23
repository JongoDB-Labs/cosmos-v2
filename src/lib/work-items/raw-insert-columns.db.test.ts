// @vitest-environment node
//
// The raw bulk inserts a batch commit runs under the ticket lock name their
// columns by hand (USMCPO-86). Prisma would pick up a new column on its own;
// these would not. So for each one, every column of the table must be either
// written by the INSERT or listed below as left to the database, with a
// reason. A column a later migration adds fails here until someone decides.
//
// A text check of the source, not proof the SQL runs: the row-equality and
// time tests (write.server.raw.db.test.ts, raw-writes.db.test.ts) cover that.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/db/client";

const ROOT = join(__dirname, "../../..");

/** Each raw insert: its table, the file that holds it, the function that runs it. */
const INSERTS = [
  { table: "work_items", file: "src/lib/work-items/write.server.ts", writer: "createWorkItemRows" },
  { table: "domain_events", file: "src/lib/work-items/events.server.ts", writer: "recordEventsInOneStatement" },
  { table: "work_item_assignees", file: "src/lib/work-items/batch/rows.server.ts", writer: "insertAssigneeRows" },
  { table: "activities", file: "src/lib/work-items/batch/rows.server.ts", writer: "insertCreatedActivities" },
  { table: "audit_logs", file: "src/lib/audit.ts", writer: "logAuditMany" },
] as const;

type Table = (typeof INSERTS)[number]["table"];

/** Columns the insert leaves out on purpose, so the database fills them (default or NULL), as Prisma left them out. */
const LEFT_TO_DB: Record<Table, Record<string, string>> = {
  work_items: {
    custom_fields: "a batch sets no custom fields; default '{}'",
    work_category: "a batch sets no category; default BUSINESS",
    completed_at: "set by a status change, never at create",
    actual_start: "set by a status change, never at create",
    archived_at: "a new item is not archived",
    cancel_reason: "set by a status change, never at create",
    cancel_note: "set by a status change, never at create",
    merged_into_id: "set by a merge, never at create",
    highlight: "search output, not stored by a create",
    search_vector: "not written by any create",
    embedding: "written after the commit by storeEmbedding",
    external_source: "import fields; a batch is not an import",
    external_id: "import fields; a batch is not an import",
    external_key: "import fields; a batch is not an import",
    source_status: "import fields; a batch is not an import",
    resolution: "set when an item is closed",
    close_evidence_note: "set when an item is closed",
    source_record: "import fields; a batch is not an import",
    remaining_estimate: "a batch sets the original estimate only",
    time_spent: "logged later, never at create",
  },
  domain_events: {
    id: "sequence; ids follow input order",
    processed_at: "set by the outbox worker",
  },
  work_item_assignees: { id: "gen_random_uuid()" },
  activities: {
    id: "gen_random_uuid()",
    field: "a 'created' activity names no field",
    old_value: "a 'created' activity has no values",
    new_value: "a 'created' activity has no values",
    subject_type: "a work item's activity names it in work_item_id",
    subject_id: "a work item's activity names it in work_item_id",
  },
  audit_logs: {
    id: "gen_random_uuid()",
    seq: "identity, assigned in insert order",
    row_hash: "filled by the hash-chain trigger",
    prev_hash: "filled by the hash-chain trigger",
  },
};

/**
 * Non-null columns left to the database: their defaults, pinned, so a changed
 * default shows up as a change here. `prisma` is the schema's own static
 * @default literal, which Prisma sent itself before; it must say the same.
 */
const PINNED: Record<Table, Record<string, { db: string; prisma?: string }>> = {
  work_items: {
    custom_fields: { db: "'{}'::jsonb", prisma: '"{}"' },
    work_category: { db: `'BUSINESS'::"WorkCategory"`, prisma: "BUSINESS" },
  },
  domain_events: { id: { db: "nextval('domain_events_id_seq'::regclass)" } },
  work_item_assignees: { id: { db: "gen_random_uuid()" } },
  activities: { id: { db: "gen_random_uuid()" } },
  audit_logs: { id: { db: "gen_random_uuid()" } },
};

/**
 * Fields whose value Prisma makes in Node (@updatedAt, now(), uuid()…) that an
 * insert leaves to the database anyway. Each needs a reason and a test that
 * shows the two are the same. Empty: none is.
 */
const CLIENT_VALUE_LEFT_TO_DB: Record<string, string> = {};

export interface DbColumn {
  name: string;
  nullable: boolean;
  default: string | null;
  identity: boolean;
}
export interface SchemaField {
  column: string;
  /** Prisma fills it in Node when not given: @updatedAt, now(), uuid(), cuid(), nanoid(), ulid(). */
  clientValue: boolean;
  /** The text of a static @default(…) (not a function), else null. */
  staticDefault: string | null;
}

/** Everything wrong with one insert's column list. Empty when it is right. */
export function columnProblems(input: {
  table: string;
  writer: string;
  written: readonly string[];
  leftToDb: readonly string[];
  db: readonly DbColumn[];
  schema: readonly SchemaField[];
  pinned: Readonly<Record<string, { db: string; prisma?: string }>>;
  clientValueLeftToDb?: Readonly<Record<string, string>>;
}): string[] {
  const { table, writer, written, leftToDb, db, schema, pinned } = input;
  const problems: string[] = [];
  const dupes = (list: readonly string[]) => list.filter((c, i) => list.indexOf(c) !== i);
  for (const c of dupes(written)) problems.push(`${table}.${c} is written twice`);
  for (const c of dupes(leftToDb)) problems.push(`${table}.${c} is listed twice in LEFT_TO_DB`);
  for (const c of written) if (leftToDb.includes(c)) problems.push(`${table}.${c} is both written and in LEFT_TO_DB`);
  const dbNames = db.map((c) => c.name);
  for (const c of dbNames) {
    if (!written.includes(c) && !leftToDb.includes(c)) {
      problems.push(`${table}.${c} is new: write it in ${writer}' INSERT, or add it to LEFT_TO_DB with a reason`);
    }
  }
  for (const c of [...written, ...leftToDb]) if (!dbNames.includes(c)) problems.push(`${table}.${c} is not a column of the table`);
  for (const col of db) {
    if (!leftToDb.includes(col.name)) continue;
    if (!col.nullable && col.default === null && !col.identity) {
      problems.push(`${table}.${col.name} is NOT NULL with no default: the insert must write it`);
    }
    const pin = pinned[col.name];
    if (!col.nullable && !col.identity && col.default !== null && !pin) {
      problems.push(`${table}.${col.name} is left to its default ${col.default}: pin it in PINNED`);
    }
    if (pin && pin.db !== col.default) problems.push(`${table}.${col.name} default is ${col.default}, pinned ${pin.db}`);
  }
  for (const f of schema) {
    if (!leftToDb.includes(f.column)) continue;
    if (f.clientValue && !(input.clientValueLeftToDb ?? {})[`${table}.${f.column}`]) {
      problems.push(`${table}.${f.column} gets its value from Prisma (in Node), so the insert must write it`);
    }
    if (f.staticDefault !== null && pinned[f.column]?.prisma !== f.staticDefault) {
      problems.push(`${table}.${f.column} has Prisma default ${f.staticDefault}, pinned ${pinned[f.column]?.prisma ?? "nothing"}`);
    }
  }
  return problems;
}

/** The column list of the one `INSERT INTO <table> (…)` in a source file. */
export function insertedColumns(source: string, table: string): string[] {
  const found = [...source.matchAll(new RegExp(`INSERT\\s+INTO\\s+${table}\\s*\\(([^)]*)\\)`, "g"))];
  if (found.length !== 1) throw new Error(`expected one INSERT INTO ${table}, found ${found.length}`);
  return found[0][1].split(",").map((c) => c.trim()).filter(Boolean);
}

/** The fields of the model mapped to `table`, by column name, from schema.prisma. Relation fields are skipped. */
export function schemaFields(schema: string, table: string): SchemaField[] {
  const models = new Set([...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]));
  const model = [...schema.matchAll(/^model\s+\w+\s*\{([\s\S]*?)^\}/gm)].find((m) => m[1].includes(`@@map("${table}")`));
  if (!model) throw new Error(`no model mapped to ${table}`);
  const fields: SchemaField[] = [];
  for (const raw of model[1].split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    const m = /^(\w+)\s+(\w+)(?:\([^)]*\))?(?:\[\])?\??\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, name, type, attrs] = m;
    if (models.has(type) || attrs.includes("@relation")) continue;
    const column = /@map\("([^"]+)"\)/.exec(attrs)?.[1] ?? name;
    const dflt = /@default\(((?:[^()]|\([^()]*\))*)\)/.exec(attrs)?.[1] ?? null;
    const fn = dflt !== null && /^\w+\(/.test(dflt) ? dflt.slice(0, dflt.indexOf("(")) : null;
    const clientValue = attrs.includes("@updatedAt") || (fn !== null && ["now", "uuid", "cuid", "nanoid", "ulid"].includes(fn));
    fields.push({ column, clientValue, staticDefault: dflt !== null && fn === null ? dflt : null });
  }
  return fields;
}

async function dbColumns(table: string): Promise<DbColumn[]> {
  const rows = await prisma.$queryRaw<{ name: string; nullable: string; dflt: string | null; identity: string }[]>`
    SELECT column_name AS name, is_nullable AS nullable, column_default AS dflt, is_identity AS identity
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ${table}
    ORDER BY ordinal_position`;
  return rows.map((r) => ({ name: r.name, nullable: r.nullable === "YES", default: r.dflt, identity: r.identity === "YES" }));
}

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("raw inserts name every column", () => {
  const schema = read("prisma/schema.prisma");
  for (const { table, file, writer } of INSERTS) {
    it(`${table} (${writer})`, async () => {
      const written = insertedColumns(read(file), table);
      const db = await dbColumns(table);
      expect(db.length).toBeGreaterThan(0);
      expect(
        columnProblems({
          table, writer, written, leftToDb: Object.keys(LEFT_TO_DB[table]), db,
          schema: schemaFields(schema, table), pinned: PINNED[table], clientValueLeftToDb: CLIENT_VALUE_LEFT_TO_DB,
        }),
      ).toEqual([]);
    });
  }
});

describe("columnProblems", () => {
  const col = (name: string, over: Partial<DbColumn> = {}): DbColumn => ({ name, nullable: false, default: null, identity: false, ...over });
  const field = (column: string, over: Partial<SchemaField> = {}): SchemaField => ({ column, clientValue: false, staticDefault: null, ...over });
  const check = (over: Partial<Parameters<typeof columnProblems>[0]>) =>
    columnProblems({
      table: "t", writer: "w", written: ["a", "b"], leftToDb: ["id"],
      db: [col("id", { default: "gen_random_uuid()" }), col("a"), col("b")],
      schema: [field("id"), field("a"), field("b")], pinned: { id: { db: "gen_random_uuid()" } },
      ...over,
    });

  it("passes a complete list", () => {
    expect(check({})).toEqual([]);
  });
  it("a new nullable column, or one with a default, fails until handled", () => {
    expect(check({ db: [col("id", { default: "gen_random_uuid()" }), col("a"), col("b"), col("c", { nullable: true })] })).toEqual([
      "t.c is new: write it in w' INSERT, or add it to LEFT_TO_DB with a reason",
    ]);
    expect(check({ db: [col("id", { default: "gen_random_uuid()" }), col("a"), col("b"), col("c", { default: "0" })] })).toEqual([
      "t.c is new: write it in w' INSERT, or add it to LEFT_TO_DB with a reason",
    ]);
  });
  it("a column both written and left to the database fails", () => {
    expect(check({ leftToDb: ["id", "a"] })).toContain("t.a is both written and in LEFT_TO_DB");
  });
  it("a name twice fails", () => {
    expect(check({ written: ["a", "b", "a"] })).toContain("t.a is written twice");
    expect(check({ leftToDb: ["id", "id"] })).toContain("t.id is listed twice in LEFT_TO_DB");
  });
  it("a NOT NULL column with no default cannot be left to the database", () => {
    expect(check({ written: ["a"], leftToDb: ["id", "b"] })).toContain("t.b is NOT NULL with no default: the insert must write it");
  });
  it("an @updatedAt field left to the database fails, even with a database default", () => {
    const db = [col("id", { default: "gen_random_uuid()" }), col("a"), col("b"), col("u", { default: "CURRENT_TIMESTAMP" })];
    expect(check({ db, leftToDb: ["id", "u"], schema: [field("u", { clientValue: true })], pinned: { id: { db: "gen_random_uuid()" }, u: { db: "CURRENT_TIMESTAMP" } } })).toEqual([
      "t.u gets its value from Prisma (in Node), so the insert must write it",
    ]);
  });
  it("a @default(now()) field left to the database with CURRENT_TIMESTAMP fails, unless listed with a reason", () => {
    const db = [col("id", { default: "gen_random_uuid()" }), col("a"), col("b"), col("created_at", { default: "CURRENT_TIMESTAMP" })];
    const over = { db, leftToDb: ["id", "created_at"], schema: schemaFields('model M {\n  createdAt DateTime @default(now()) @map("created_at")\n  @@map("t")\n}', "t"), pinned: { id: { db: "gen_random_uuid()" }, created_at: { db: "CURRENT_TIMESTAMP" } } };
    expect(check(over)).toEqual(["t.created_at gets its value from Prisma (in Node), so the insert must write it"]);
    expect(check({ ...over, clientValueLeftToDb: { "t.created_at": "equal because …" } })).toEqual([]);
  });
  it("a dbgenerated field left to the database is fine", () => {
    const schema = schemaFields('model M {\n  id String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid\n  a Int\n  b Int\n  @@map("t")\n}', "t");
    expect(schema[0]).toEqual({ column: "id", clientValue: false, staticDefault: null });
    expect(check({ schema })).toEqual([]);
  });
  it("a changed database default, or a Prisma default that differs from the pin, fails", () => {
    expect(check({ db: [col("id", { default: "uuid_generate_v4()" }), col("a"), col("b")] })).toEqual([
      "t.id default is uuid_generate_v4(), pinned gen_random_uuid()",
    ]);
    const db = [col("id", { default: "gen_random_uuid()" }), col("a"), col("b"), col("k", { default: "'X'::\"K\"" })];
    const pinned = { id: { db: "gen_random_uuid()" }, k: { db: "'X'::\"K\"", prisma: "X" } };
    expect(check({ db, leftToDb: ["id", "k"], pinned, schema: [field("k", { staticDefault: "X" })] })).toEqual([]);
    expect(check({ db, leftToDb: ["id", "k"], pinned, schema: [field("k", { staticDefault: "Y" })] })).toEqual(["t.k has Prisma default Y, pinned X"]);
  });
  it("reads the INSERT column list from source text", () => {
    expect(insertedColumns("x`INSERT INTO t (a, b,\n  c)\nSELECT …`", "t")).toEqual(["a", "b", "c"]);
    expect(() => insertedColumns("INSERT INTO t (a) …; INSERT INTO t (b)", "t")).toThrow(/found 2/);
  });
});
