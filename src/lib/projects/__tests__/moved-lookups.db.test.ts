// @vitest-environment node
//
// USMCPO-63: old ticket ids of a moved project open the moved ticket, in every
// place that looks up a typed ticket key, behind the viewer's usual read
// limits, and never by the bare number in another project.
//
// The marker is written straight to the database, as the move script writes
// it: `settings.movedTo = { projectId, offset, maxNumber }` on the old project,
// and the moved tickets numbered `offset + 1 .. offset + maxNumber` in the new
// one.
//
// The seven lookups, each driven here: the item deep link (row route),
// findReadableWorkItem, the CQL resolver (executeCql), editor suggestions,
// ⌘K / @ search, the batch parent search and the import's parent column.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { RolePermissions } from "@/lib/rbac/permissions";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { createWorkItemRow } from "@/lib/work-items/write.server";

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: async () => h.ctx, getCurrentUser: async () => null }));

import { GET as rowGET } from "@/app/api/v1/orgs/[orgId]/work-items/[itemId]/row/route";
import { findReadableWorkItem } from "@/lib/work-items/query/readable-item.server";
import { executeCql } from "@/lib/query/execute.server";
import { suggestValues } from "@/lib/query/suggest.server";
import { searchEntities } from "@/lib/mentions/registry.server";
import { searchParents } from "@/lib/work-items/batch/parents.server";
import { runImport } from "@/lib/import/import-engine";

const stamp = Math.random().toString(36).slice(2, 8);
const S = stamp.slice(0, 4).toUpperCase().replace(/^[0-9]/, "Q");

/** Project keys. OLD moved into NEW; ARC (archived) moved into NEW too; SOLD moved into the team-scoped SEC. */
const K = {
  OLD: `ACME${S}`,
  NEW: `NEW${S}`,
  ARC: `ARC${S}`,
  OTHER: `OTH${S}`,
  SOLD: `SOLD${S}`,
  SEC: `SEC${S}`,
  CASE: `CASE${S}`,
};
const OFF = { OLD: 100, ARC: 200, SOLD: 300, CASE: 400 };

let orgId = "";
let orgSlug = "";
let typeId = "";
const u = { insider: "", outsider: "" };
const p: Record<keyof typeof K | "caseLower", string> = { OLD: "", NEW: "", ARC: "", OTHER: "", SOLD: "", SEC: "", CASE: "", caseLower: "" };
/** Ticket ids by `KEY-n` (the key as stored). */
const t: Record<string, string> = {};

function session(who: keyof typeof u): AuthContext {
  const permissions = RolePermissions.MEMBER;
  return { userId: u[who], orgId, orgRole: "MEMBER", abacRules: [], basePermissions: permissions, permissions };
}
/** An API key of the insider's, limited to these projects. */
function apiKey(projectScope: string[]): AuthContext {
  return { ...session("insider"), isApiKey: true, scopes: ["read"], projectScope };
}

async function ticket(project: keyof typeof K | "caseLower", n: number, title: string, extra: Partial<Prisma.WorkItemUncheckedCreateInput> = {}) {
  const { id } = await createWorkItemRow(
    prisma,
    { data: { orgId, projectId: p[project], workItemTypeId: typeId, createdById: u.insider, title, columnKey: "todo", ticketNumber: n, ...extra } },
    { actorId: null, source: "SYSTEM" },
  );
  const key = project === "caseLower" ? K.CASE.toLowerCase() : K[project];
  t[`${key}-${n}`] = id;
  return id;
}

const marker = (to: string, offset: number, maxNumber: number) => ({ movedTo: { projectId: to, offset, maxNumber } });

beforeAll(async () => {
  orgSlug = `mv-${stamp}`;
  orgId = (await prisma.organization.create({ data: { name: `mv ${stamp}`, slug: orgSlug } })).id;
  const om: Record<string, string> = {};
  for (const k of Object.keys(u) as (keyof typeof u)[]) {
    u[k] = (await prisma.user.create({ data: { email: `${k}-${stamp}@mv.test`, displayName: `${k} ${stamp}` } })).id;
    om[k] = (await prisma.orgMember.create({ data: { orgId, userId: u[k], role: "MEMBER", permissions: "0" } })).id;
  }
  typeId = (await prisma.workItemType.findFirstOrThrow({ where: { orgId: null, isBuiltIn: true } })).id;
  const mk = async (name: keyof typeof K | "caseLower", key: string, data: Partial<Prisma.ProjectUncheckedCreateInput> = {}) => {
    p[name] = (await prisma.project.create({ data: { orgId, name: `${name} ${stamp}`, key, ...data } })).id;
    await ensureFixtureStatuses(p[name]);
  };
  await mk("NEW", K.NEW);
  await mk("SEC", K.SEC, { teamScopedAccess: true });
  await prisma.projectMember.create({ data: { projectId: p.SEC, orgMemberId: om.insider } });
  await mk("OTHER", K.OTHER);
  await mk("OLD", K.OLD, { settings: marker(p.NEW, OFF.OLD, 50) });
  await mk("ARC", K.ARC, { archived: true, settings: marker(p.NEW, OFF.ARC, 5) });
  await mk("SOLD", K.SOLD, { settings: marker(p.SEC, OFF.SOLD, 5) });
  await mk("CASE", K.CASE, { settings: marker(p.NEW, OFF.CASE, 5) });
  await mk("caseLower", K.CASE.toLowerCase());

  // NEW: native tickets, the moved ones, and plants that must never be found.
  await ticket("NEW", 1, "native one"); // the bare number of OLD-1
  await ticket("NEW", 51, "native fifty-one"); // the bare number of OLD-51
  await ticket("NEW", 101, "zz moved one"); // OLD-1
  await ticket("NEW", 102, `moved two ${K.OLD}-2`); // OLD-2, its own old id in the title
  await ticket("NEW", 103, "zz moved three"); // OLD-3
  await ticket("NEW", 104, "zz moved four archived", { archivedAt: new Date() }); // OLD-4
  await ticket("NEW", 150, "zz moved fifty"); // OLD-50 = maxNumber
  await ticket("NEW", 151, "zz new after the move"); // OLD-51 is out of range
  await ticket("NEW", 201, "zz moved from archived"); // ARC-1
  await ticket("NEW", 401, "zz moved case"); // CASE-1 (never reached: an unmarked `case…` exists)
  await ticket("NEW", 2, "child of moved one", { parentId: t[`${K.NEW}-101`] });
  // Elsewhere, the same bare numbers.
  // 101: the moved number of OLD-1, so an import into OTHER that wrongly
  // translated an old id that moved elsewhere would link it.
  for (const n of [1, 2, 3, 45, 51, 101]) await ticket("OTHER", n, `other ${n}`);
  await ticket("SEC", 301, "zz secret moved"); // SOLD-1
  await ticket("SEC", 1, "secret native");
  await ticket("caseLower", 1, "lower-case native");
  // More title matches for the old id than the search limit, all sorting first.
  for (let i = 0; i < 8; i++) await ticket("OTHER", 600 + i, `aa ${K.OLD}-1 mention ${i}`);
}, 60_000);

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: Object.values(u) } } }).catch(() => undefined);
});

const id = (key: string) => {
  const v = t[key];
  if (!v) throw new Error(`no fixture ticket ${key}`);
  return v;
};

// ── The lookups, each as one call that returns the ids it found ─────────────

async function rowLookup(ctx: AuthContext, ref: string): Promise<string[]> {
  h.ctx = ctx;
  const res = await rowGET(new NextRequest(`http://localhost/api/v1/orgs/${orgId}/work-items/${ref}/row`), {
    params: Promise.resolve({ orgId, itemId: ref }),
  });
  if (res.status === 404) return [];
  expect(res.status).toBe(200);
  return [((await res.json()) as { id: string }).id];
}

async function readableLookup(ctx: AuthContext, ref: string): Promise<string[]> {
  const r = await findReadableWorkItem(ctx, orgId, ref);
  return r ? [r.id] : [];
}

async function cqlLookup(ctx: AuthContext, ref: string): Promise<string[]> {
  try {
    const r = await executeCql(ctx, { cql: `key = ${ref}` }, { mode: "warn" });
    return r.data.map((x) => x.id);
  } catch {
    return [];
  }
}

async function suggestLookup(ctx: AuthContext, ref: string): Promise<string[]> {
  const rows = await suggestValues(ctx, { field: "key", prefix: ref, limit: 20 });
  const all = await prisma.workItem.findMany({ where: { orgId }, select: { id: true, projectId: true, ticketNumber: true } });
  const keyOf = new Map(Object.entries(K).map(([n, k]) => [p[n as keyof typeof K], k]));
  keyOf.set(p.caseLower, K.CASE.toLowerCase());
  const byKey = new Map(all.map((w) => [`${keyOf.get(w.projectId)}-${w.ticketNumber}`, w.id]));
  // Only suggestions that answer to exactly what was typed, as the editor filters.
  return rows
    .filter((s) => s.kind === "item" && (s.match ?? s.label).toLowerCase() === ref.toLowerCase())
    .map((s) => byKey.get(s.insert)!)
    .filter(Boolean);
}

async function searchLookup(ctx: AuthContext, ref: string, attributes = true): Promise<string[]> {
  const hits = await searchEntities({ ctx, orgSlug, query: ref, types: ["workItem"], perType: 6, attributes });
  return hits.map((x) => x.id);
}

const LOOKUPS: [string, (ctx: AuthContext, ref: string) => Promise<string[]>][] = [
  ["row route", rowLookup],
  ["findReadableWorkItem", readableLookup],
  ["CQL key =", cqlLookup],
  ["suggestions", suggestLookup],
];

// ── Each lookup ─────────────────────────────────────────────────────────────

describe.each(LOOKUPS)("%s", (name, lookup) => {
  it("an old id finds the moved ticket", async () => {
    expect(await lookup(session("insider"), `${K.OLD}-1`)).toEqual([id(`${K.NEW}-101`)]);
    expect(await lookup(session("insider"), `${K.OLD}-50`)).toEqual([id(`${K.NEW}-150`)]);
  });

  it("in lower case", async () => {
    expect(await lookup(session("insider"), `${K.OLD.toLowerCase()}-3`)).toEqual([id(`${K.NEW}-103`)]);
  });

  it("from an archived old project", async () => {
    expect(await lookup(session("insider"), `${K.ARC}-1`)).toEqual([id(`${K.NEW}-201`)]);
  });

  it("a number above maxNumber finds nothing, not the new ticket that took its place nor the bare number", async () => {
    expect(await lookup(session("insider"), `${K.OLD}-51`)).toEqual([]);
  });

  it("a viewer who can't read the new project gets nothing, and no planted ticket", async () => {
    expect(await lookup(session("outsider"), `${K.SOLD}-1`)).toEqual([]);
    // The insider, who can read it, gets the moved one.
    expect(await lookup(session("insider"), `${K.SOLD}-1`)).toEqual([id(`${K.SEC}-301`)]);
  });

  it("an API key limited to the new project finds the moved ticket; one limited to the old project finds nothing", async () => {
    expect(await lookup(apiKey([p.NEW]), `${K.OLD}-1`)).toEqual([id(`${K.NEW}-101`)]);
    expect(await lookup(apiKey([p.OLD]), `${K.OLD}-1`)).toEqual([]);
  });

  it("an archived moved ticket answers as its new id does", async () => {
    expect(await lookup(session("insider"), `${K.OLD}-4`)).toEqual(await lookup(session("insider"), `${K.NEW}-104`));
  });

  it("a normal project's key behaves as before", async () => {
    expect(await lookup(session("insider"), `${K.OTHER}-45`)).toEqual([id(`${K.OTHER}-45`)]);
    expect(await lookup(session("insider"), `${K.NEW}-101`)).toEqual([id(`${K.NEW}-101`)]);
  });

  it("with an unmarked project of the same key in another case, answers as it does without the marker", async () => {
    const withMarker = await lookup(session("insider"), `${K.CASE}-1`);
    expect(withMarker).not.toContain(id(`${K.NEW}-401`));
    const settings = (await prisma.project.findUniqueOrThrow({ where: { id: p.CASE } })).settings as Prisma.InputJsonValue;
    await prisma.project.update({ where: { id: p.CASE }, data: { settings: {} } });
    try {
      if (name === "suggestions" || name === "CQL key =") {
        // Today's suggestions and CQL resolver pick ONE of two readable
        // projects whose keys differ only in case, in no fixed order
        // (suggest.server.ts `projects.find`, resolve.server.ts `projectByKey`),
        // with or without a marker. So the stable part: never the moved
        // ticket, only what the unmarked project holds.
        expect(withMarker.every((x) => x === id(`${K.CASE.toLowerCase()}-1`))).toBe(true);
      } else {
        expect(withMarker).toEqual(await lookup(session("insider"), `${K.CASE}-1`));
      }
    } finally {
      await prisma.project.update({ where: { id: p.CASE }, data: { settings } });
    }
  });
});

// ── CQL beyond `key =` ──────────────────────────────────────────────────────

describe("CQL", () => {
  const ins = () => session("insider");

  it("key in (...) and parent = take old ids; the normalized query shows the new id", async () => {
    const r = await executeCql(ins(), { cql: `key in (${K.OLD}-1, ${K.OLD}-3)` });
    expect(new Set(r.data.map((x) => x.id))).toEqual(new Set([id(`${K.NEW}-101`), id(`${K.NEW}-103`)]));
    expect(r.cql).toContain(`${K.NEW}-101`);
    expect(r.cql).not.toContain(`${K.OLD}-1`);

    const c = await executeCql(ins(), { cql: `parent = ${K.OLD}-1` });
    expect(c.data.map((x) => x.id)).toEqual([id(`${K.NEW}-2`)]);
  });

  it("a saved filter keeps working: the typed text again, and the stored query", async () => {
    const first = await executeCql(ins(), { cql: `key = ${K.OLD}-1` });
    const again = await executeCql(ins(), { cql: `key = ${K.OLD}-1` });
    const stored = await executeCql(ins(), { query: JSON.parse(JSON.stringify(first.query)) });
    expect(again.data.map((x) => x.id)).toEqual([id(`${K.NEW}-101`)]);
    expect(stored.data.map((x) => x.id)).toEqual([id(`${K.NEW}-101`)]);
  });

  it("an out-of-range or unreadable old id is unknown, never the bare number", async () => {
    for (const [ctx, ref] of [[ins(), `${K.OLD}-51`], [session("outsider"), `${K.SOLD}-1`]] as const) {
      const r = await executeCql(ctx, { cql: `key = ${ref}` }, { mode: "warn" });
      expect(r.data).toEqual([]);
    }
  });
});

// ── Suggestions: `ACME-` lists the moved range ─────────────────────────────

describe("suggestions for a bare old key", () => {
  it("`ACME-` lists only moved, active tickets, each answering to its old id", async () => {
    const rows = await suggestValues(session("insider"), { field: "key", prefix: `${K.OLD}-`, limit: 50 });
    const items = rows.filter((s) => s.kind === "item");
    expect(items.map((s) => s.label).sort()).toEqual([`${K.NEW}-101`, `${K.NEW}-102`, `${K.NEW}-103`, `${K.NEW}-150`].sort());
    for (const s of items) {
      const n = Number(s.label.split("-").pop()) - OFF.OLD;
      expect(s.match).toBe(`${K.OLD}-${n}`);
      expect(s.insert).toBe(s.label);
    }
  });

  it("`ACME-4` (archived) and an unreadable target list nothing", async () => {
    expect((await suggestValues(session("insider"), { field: "key", prefix: `${K.OLD}-4`, limit: 20 })).filter((s) => s.kind === "item")).toEqual([]);
    expect((await suggestValues(session("outsider"), { field: "key", prefix: `${K.SOLD}-`, limit: 20 })).filter((s) => s.kind === "item")).toEqual([]);
  });
});

// ── ⌘K (attributes) and @ (names only) ─────────────────────────────────────

describe.each([
  ["⌘K", true],
  ["@ search", false],
] as const)("%s", (_name, attributes) => {
  const search = (ctx: AuthContext, q: string) => searchLookup(ctx, q, attributes);

  it("puts the moved ticket first, past more title matches than the limit", async () => {
    const hits = await search(session("insider"), `${K.OLD}-1`);
    expect(hits[0]).toBe(id(`${K.NEW}-101`));
    expect(hits.filter((x) => x === id(`${K.NEW}-101`))).toHaveLength(1);
    expect(hits).toHaveLength(6);
  });

  it("shows the moved ticket once when its own title holds the old id", async () => {
    const hits = await search(session("insider"), `${K.OLD}-2`);
    expect(hits.filter((x) => x === id(`${K.NEW}-102`))).toHaveLength(1);
    expect(hits[0]).toBe(id(`${K.NEW}-102`));
  });

  it("an old id finds by number only its own ticket, never the bare number elsewhere", async () => {
    const hits = await search(session("insider"), `${K.OLD}-3`);
    expect(hits).toEqual([id(`${K.NEW}-103`)]);
    expect(hits).not.toContain(id(`${K.OTHER}-3`));
  });

  it("lower case and the archived old project", async () => {
    expect(await search(session("insider"), `${K.OLD.toLowerCase()}-3`)).toEqual([id(`${K.NEW}-103`)]);
    expect(await search(session("insider"), `${K.ARC}-1`)).toEqual([id(`${K.NEW}-201`)]);
  });

  it("out of range or unreadable: no match by number at all", async () => {
    expect(await search(session("insider"), `${K.OLD}-51`)).toEqual([]);
    const outsider = await search(session("outsider"), `${K.SOLD}-1`);
    expect(outsider).toEqual([]);
  });

  it("an API key limited to the new project finds it; one limited to the old project does not", async () => {
    expect((await search(apiKey([p.NEW]), `${K.OLD}-3`))).toEqual([id(`${K.NEW}-103`)]);
    expect(await search(apiKey([p.OLD]), `${K.OLD}-3`)).toEqual([]);
  });

  it("an archived moved ticket answers as its new id does", async () => {
    const byOld = await search(session("insider"), `${K.OLD}-4`);
    const byNew = (await search(session("insider"), `${K.NEW}-104`)).filter((x) => x === id(`${K.NEW}-104`));
    expect(byOld).toEqual(byNew);
  });

  it("an unmarked same-key project in another case: as without the marker", async () => {
    const withMarker = await search(session("insider"), `${K.CASE}-1`);
    const settings = (await prisma.project.findUniqueOrThrow({ where: { id: p.CASE } })).settings as Prisma.InputJsonValue;
    await prisma.project.update({ where: { id: p.CASE }, data: { settings: {} } });
    try {
      expect(new Set(withMarker)).toEqual(new Set(await search(session("insider"), `${K.CASE}-1`)));
    } finally {
      await prisma.project.update({ where: { id: p.CASE }, data: { settings } });
    }
    expect(withMarker).not.toContain(id(`${K.NEW}-401`));
  });
});

// ── Batch parent search ─────────────────────────────────────────────────────

describe("batch parent search", () => {
  async function batchIn(projectId: string) {
    const b = await prisma.workItemBatch.create({ data: { orgId, projectId, createdById: u.insider } });
    return { orgId, projectId, batchId: b.id };
  }

  it("an old id of a project that moved into the batch's project finds the moved ticket first", async () => {
    const key = await batchIn(p.NEW);
    const hits = await searchParents(session("insider"), key, `${K.OLD}-1`);
    expect(hits[0]?.id).toBe(id(`${K.NEW}-101`));
    expect(hits.map((x) => x.id)).not.toContain(id(`${K.NEW}-1`));
    expect((await searchParents(session("insider"), key, `${K.OLD.toLowerCase()}-3`))[0]?.id).toBe(id(`${K.NEW}-103`));
    expect((await searchParents(session("insider"), key, `${K.ARC}-1`))[0]?.id).toBe(id(`${K.NEW}-201`));
  });

  it("out of range: no number match, not the bare number", async () => {
    const key = await batchIn(p.NEW);
    const hits = await searchParents(session("insider"), key, `${K.OLD}-51`);
    expect(hits.map((x) => x.id)).not.toContain(id(`${K.NEW}-51`));
    expect(hits.map((x) => x.id)).not.toContain(id(`${K.NEW}-151`));
  });

  it("an old id of a project that moved elsewhere finds nothing by number here", async () => {
    const key = await batchIn(p.OTHER);
    const hits = await searchParents(session("insider"), key, `${K.OLD}-1`);
    expect(hits.map((x) => x.id)).not.toContain(id(`${K.OTHER}-1`));
  });

  it("an upper-case project id in the key still matches the marker", async () => {
    const key = await batchIn(p.NEW);
    const hits = await searchParents(session("insider"), { ...key, projectId: p.NEW.toUpperCase() }, `${K.OLD}-3`);
    expect(hits[0]?.id).toBe(id(`${K.NEW}-103`));
  });
});

// ── Import into the new project ─────────────────────────────────────────────

describe("import parent column", () => {
  let n = 0;
  async function importRows(projectId: string, rows: Record<string, string>[]) {
    const report = await runImport(
      { orgId, projectId, userId: u.insider },
      {
        mode: "commit",
        mapping: { Summary: "title", Parent: "parentKey", Key: "externalKey", Ext: "externalId" },
        valueMaps: {},
        rows: rows.map((r) => ({ Ext: `ext-${stamp}-${++n}`, Key: "", Parent: "", ...r })),
        defaults: { columnKey: "todo", workItemTypeId: typeId, priority: "MEDIUM" },
      },
    );
    expect(report.errors ?? []).toEqual([]);
    return report;
  }
  const parentOf = async (title: string) =>
    (await prisma.workItem.findFirstOrThrow({ where: { orgId, title }, select: { parentId: true } })).parentId;

  it("links an old id to the moved ticket, not to the bare number, also inside text and a pasted link", async () => {
    await importRows(p.NEW, [
      { Summary: `imp plain ${stamp}`, Parent: `${K.OLD}-1` },
      { Summary: `imp epic ${stamp}`, Parent: `Epic ${K.OLD}-1` },
      { Summary: `imp link ${stamp}`, Parent: `https://cosmos.example/acme/work-items?item=${K.OLD}-1` },
      { Summary: `imp lower ${stamp}`, Parent: `${K.OLD.toLowerCase()}-3` },
      { Summary: `imp out of range ${stamp}`, Parent: `${K.OLD}-51` },
    ]);
    expect(await parentOf(`imp plain ${stamp}`)).toBe(id(`${K.NEW}-101`));
    expect(await parentOf(`imp epic ${stamp}`)).toBe(id(`${K.NEW}-101`));
    expect(await parentOf(`imp link ${stamp}`)).toBe(id(`${K.NEW}-101`));
    expect(await parentOf(`imp lower ${stamp}`)).toBe(id(`${K.NEW}-103`));
    expect(await parentOf(`imp out of range ${stamp}`)).toBeNull();
  });

  it("an external key from the file still wins", async () => {
    await importRows(p.NEW, [
      { Summary: `imp ext parent ${stamp}`, Key: `${K.OLD}-2` },
      { Summary: `imp ext child ${stamp}`, Parent: `${K.OLD}-2` },
    ]);
    const parent = await prisma.workItem.findFirstOrThrow({ where: { orgId, title: `imp ext parent ${stamp}` } });
    expect(await parentOf(`imp ext child ${stamp}`)).toBe(parent.id);
  });

  it("into another project, an old id that moved elsewhere links nothing by number", async () => {
    await importRows(p.OTHER, [{ Summary: `imp other ${stamp}`, Parent: `${K.OLD}-1` }]);
    expect(await parentOf(`imp other ${stamp}`)).toBeNull(); // not OTHER-1, not OTHER-101
  });

  it("an upper-case project id still matches the marker", async () => {
    await importRows(p.NEW.toUpperCase(), [{ Summary: `imp upper ${stamp}`, Parent: `${K.OLD}-3` }]);
    expect(await parentOf(`imp upper ${stamp}`)).toBe(id(`${K.NEW}-103`));
  });
});
