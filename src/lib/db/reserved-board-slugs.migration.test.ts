// @vitest-environment node
//
// (e2e DB) The 20261223120000_reserved_board_slugs migration (USMCPO-102), run
// for real: the migration.sql applied to the e2e database inside a transaction
// that is rolled back, so the shared database is left as it was found.
//
// `/boards/new` is the new-board page, a static route that wins over
// `[boardId]`, so a board whose slug is `new` can never be opened. The
// migration moves each such board to the first free `new-N` in its project.
//
// Every case builds its rows in an organisation of its own.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

const MIGRATION_SQL = readFileSync(
  path.join(process.cwd(), "prisma/migrations/20261223120000_reserved_board_slugs/migration.sql"),
  "utf8",
);

let client: pg.Client;

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await client.query(sql, params)).rows[0] as T;
}

/**
 * The migration rewrites matching boards in every org, including rows other
 * test files committed, so it needs the boards table to itself. Taken up front
 * and never waited for (NOWAIT), as in in-progress-spelling's test: a lock
 * waited for against another file holding locks in another order can deadlock.
 */
async function lockBoards() {
  const deadline = Date.now() + 20_000;
  for (;;) {
    await client.query("BEGIN");
    try {
      await client.query(`LOCK TABLE boards IN ACCESS EXCLUSIVE MODE NOWAIT`);
      await client.query(`SET LOCAL lock_timeout = '5s'`);
      return;
    } catch (e) {
      if ((e as { code?: string }).code !== "55P03") throw e; // lock_not_available
    }
    await client.query("ROLLBACK");
    if (Date.now() > deadline) throw new Error("could not take the boards lock in 20s");
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
  }
}

const stamp = () => Math.random().toString(36).slice(2, 8).toUpperCase();

async function makeOrg(): Promise<string> {
  const s = stamp();
  return (
    await one<{ id: string }>(`INSERT INTO organizations (name, slug, updated_at) VALUES ($1, $2, now()) RETURNING id`, [
      `Reserved slugs ${s}`,
      `reserved-slugs-${s.toLowerCase()}`,
    ])
  ).id;
}

async function makeProject(orgId: string): Promise<string> {
  const s = stamp();
  return (
    await one<{ id: string }>(
      `INSERT INTO projects (org_id, name, key, updated_at) VALUES ($1, $2, $3, now()) RETURNING id`,
      [orgId, `Reserved test ${s}`, `RS${s}`],
    )
  ).id;
}

async function makeBoard(orgId: string, projectId: string, slug: string, name = "New"): Promise<string> {
  return (
    await one<{ id: string }>(
      `INSERT INTO boards (org_id, project_id, name, slug, type, config, sort_order)
       VALUES ($1, $2, $3, $4, 'TABLE', '{"k":1}', 3) RETURNING id`,
      [orgId, projectId, name, slug],
    )
  ).id;
}

const slugOf = async (id: string) => (await one<{ slug: string }>(`SELECT slug FROM boards WHERE id = $1`, [id])).slug;

/** Every column of the board. */
const rowOf = async (id: string) => one<Record<string, unknown>>(`SELECT * FROM boards WHERE id = $1`, [id]);

beforeEach(async () => {
  client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await lockBoards();
});

afterEach(async () => {
  await client.query("ROLLBACK");
  await client.end();
});

describe("reserved_board_slugs: shape", () => {
  it("is one DO block, so `prisma migrate deploy` cannot split it and the lock lasts until the update", () => {
    const code = MIGRATION_SQL.replace(/--[^\n]*/g, "").trim();
    expect(code.startsWith("DO $$")).toBe(true);
    expect(code.endsWith("END $$;")).toBe(true);
    expect(code.split("$$")).toHaveLength(3);
    const at = (needle: string) => {
      expect(code, needle).toContain(needle);
      return code.indexOf(needle);
    };
    expect(at("SET LOCAL lock_timeout = '10s'")).toBeLessThan(at("LOCK TABLE boards IN SHARE ROW EXCLUSIVE MODE"));
    expect(at("LOCK TABLE boards")).toBeLessThan(at("UPDATE boards"));
  });
});

describe("reserved_board_slugs (e2e DB)", () => {
  it("moves `new` to `new-2`, and keeps the name, id and every other column", async () => {
    const org = await makeOrg();
    const a = await makeProject(org);
    const board = await makeBoard(org, a, "new");
    const before = await rowOf(board);

    await client.query(MIGRATION_SQL);

    expect(await rowOf(board)).toEqual({ ...before, slug: "new-2" });
  });

  it("skips a `new-N` the project already has, and leaves that board alone", async () => {
    const org = await makeOrg();
    const b = await makeProject(org);
    const reserved = await makeBoard(org, b, "new");
    const two = await makeBoard(org, b, "new-2", "New");
    const twoBefore = await rowOf(two);

    await client.query(MIGRATION_SQL);

    expect(await slugOf(reserved)).toBe("new-3");
    expect(await rowOf(two)).toEqual(twoBefore);
  });

  it("finds a free `new-N` past a run of taken ones", async () => {
    const org = await makeOrg();
    const f = await makeProject(org);
    const reserved = await makeBoard(org, f, "new");
    for (const s of ["new-2", "new-3", "new-4"]) await makeBoard(org, f, s);

    await client.query(MIGRATION_SQL);

    expect(await slugOf(reserved)).toBe("new-5");
  });

  it("leaves slugs that only start with `new` alone", async () => {
    const org = await makeOrg();
    const c = await makeProject(org);
    const ids = [await makeBoard(org, c, "newsletter", "Newsletter"), await makeBoard(org, c, "new-board", "New board")];
    const before = await Promise.all(ids.map(rowOf));

    await client.query(MIGRATION_SQL);

    expect(await Promise.all(ids.map(rowOf))).toEqual(before);
  });

  it("counts a slug as taken only in the same project", async () => {
    const org = await makeOrg();
    const d = await makeProject(org);
    const e = await makeProject(org);
    const dTwo = await makeBoard(org, d, "new-2");
    const eNew = await makeBoard(org, e, "new");

    await client.query(MIGRATION_SQL);

    expect(await slugOf(eNew)).toBe("new-2");
    expect(await slugOf(dTwo)).toBe("new-2");
  });

  it("leaves no board in the org on `new`, and a second run changes nothing", async () => {
    const org = await makeOrg();
    for (let i = 0; i < 3; i++) await makeBoard(org, await makeProject(org), "new");

    await client.query(MIGRATION_SQL);
    const snapshot = async () =>
      (await client.query(`SELECT id, slug FROM boards ORDER BY id`)).rows as { id: string; slug: string | null }[];
    const after = await snapshot();
    const { c } = await one<{ c: number }>(`SELECT count(*)::int AS c FROM boards WHERE org_id = $1 AND slug = 'new'`, [org]);
    expect(c).toBe(0);
    expect(after.some((r) => r.slug === "new")).toBe(false);

    await client.query(MIGRATION_SQL);

    expect(await snapshot()).toEqual(after);
  });
});
